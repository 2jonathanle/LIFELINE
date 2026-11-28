// Terrain-aware 3D flight planner (simulation — NOT certified flight planning).
// Builds a vertical flight profile over a 2D route: take-off, climb, cruise with
// terrain clearance, descent, landing. Identifies ridges / excessive climbs /
// clearance problems and can generate a deterministic detour around high terrain.
import { haversineKm, bearingDeg, destinationPoint, pathDistanceKm, alongPath } from './geo.ts';
import { sampleElevation, maxTerrainAlong, type ElevationGrid } from './terrain.ts';
import type { FlightPhase, FlightWaypoint, LngLat } from '../shared/types.ts';

export type { FlightPhase, FlightWaypoint };

export interface FlightProfile {
  waypoints: FlightWaypoint[];
  cruiseAglM: number; // configured terrain clearance (simulation assumption)
  maxTerrainM: number | null;
  minClearanceM: number | null;
  totalClimbM: number;
  excessiveClimb: boolean; // climb exceeds aircraft-class threshold
  ridgeDetected: boolean;
  coverageMissing: boolean; // terrain data unavailable for part of the route
  distanceKm: number;
}

export interface PlanOptions {
  cruiseAglM?: number; // default 120 m — SIMULATION ASSUMPTION, not a certified clearance
  maxClimbM?: number; // default 800 m — beyond this the route is flagged
  grid?: ElevationGrid | null;
}

/**
 * Build a vertical profile along a 2D route. Waypoints are placed at phase
 * boundaries and every ~2 km of cruise so the frontend can draw a real profile.
 */
export function buildFlightProfile(route: LngLat[], opts: PlanOptions = {}): FlightProfile {
  const cruiseAglM = opts.cruiseAglM ?? 120;
  const maxClimbM = opts.maxClimbM ?? 800;
  const grid = opts.grid ?? null;
  const distanceKm = pathDistanceKm(route);
  const wp: FlightWaypoint[] = [];
  let coverageMissing = false;

  const push = (coord: LngLat, phase: FlightPhase, altMsl: number | null) => {
    const groundM = sampleElevation(coord[0], coord[1], grid);
    if (groundM === null) coverageMissing = true;
    wp.push({
      coord,
      groundM,
      altMslM: altMsl,
      aglM: altMsl !== null && groundM !== null ? altMsl - groundM : null,
      phase,
    });
  };

  if (route.length < 2) {
    return { waypoints: wp, cruiseAglM, maxTerrainM: null, minClearanceM: null, totalClimbM: 0, excessiveClimb: false, ridgeDetected: false, coverageMissing, distanceKm };
  }

  const startGround = sampleElevation(route[0][0], route[0][1], grid);
  const endGround = sampleElevation(route[route.length - 1][0], route[route.length - 1][1], grid);
  if (startGround === null || endGround === null) coverageMissing = true;

  // terrain max along the whole route
  const { maxM, missing } = maxTerrainAlong(route[0], route[route.length - 1], distanceKm, 0.4, grid);
  if (missing) coverageMissing = true;
  const maxTerrainM = maxM === -Infinity ? null : maxM;

  // phase boundaries as fractions of distance
  const takeoffEnd = Math.min(0.5, distanceKm * 0.03) / distanceKm; // ~3% or 0.5 km
  const climbEnd = Math.min(0.15, takeoffEnd + 0.12);
  const descentStart = Math.max(0.85, 1 - 0.12);

  const cruiseAltStart = (startGround ?? 0) + cruiseAglM;
  const cruiseAltEnd = (endGround ?? 0) + cruiseAglM;
  // cruise must clear the highest terrain on the route
  const requiredCruiseAlt = maxTerrainM !== null ? maxTerrainM + cruiseAglM : null;

  let totalClimbM = 0;
  let prevAlt: number | null = null;

  const altAt = (t: number): number | null => {
    if (requiredCruiseAlt !== null) {
      // climb to the higher of endpoint cruise altitudes and required terrain-clearing altitude
      const target = Math.max(cruiseAltStart, cruiseAltEnd, requiredCruiseAlt);
      if (t <= takeoffEnd) return (startGround ?? 0); // on the ground
      if (t <= climbEnd) return (startGround ?? 0) + (target - (startGround ?? 0)) * ((t - takeoffEnd) / (climbEnd - takeoffEnd));
      if (t >= descentStart) {
        const s = (t - descentStart) / (1 - descentStart);
        return target + ((endGround ?? 0) - target) * s;
      }
      return target;
    }
    // no terrain coverage: simple endpoint interpolation (honest: coverage missing)
    if (t <= takeoffEnd) return startGround;
    if (t <= climbEnd) return (startGround ?? 0) + (cruiseAltEnd - (startGround ?? 0)) * ((t - takeoffEnd) / (climbEnd - takeoffEnd));
    if (t >= descentStart) { const s = (t - descentStart) / (1 - descentStart); return cruiseAltEnd + ((endGround ?? 0) - cruiseAltEnd) * s; }
    return Math.max(cruiseAltStart, cruiseAltEnd);
  };

  const phaseAt = (t: number): FlightPhase =>
    t <= takeoffEnd ? 'takeoff' : t <= climbEnd ? 'climb' : t < descentStart ? 'cruise' : t < 1 ? 'descent' : 'landing';

  const step = 1 / Math.max(8, Math.ceil(distanceKm / 2)); // waypoint every ~2 km
  for (let t = 0; t < 1 - 1e-9; t += step) {
    const { point } = alongPath(route, t * distanceKm);
    const alt = altAt(t);
    if (prevAlt !== null && alt !== null && alt > prevAlt) totalClimbM += alt - prevAlt;
    prevAlt = alt;
    push(point, phaseAt(t), alt);
  }
  push(route[route.length - 1], 'landing', endGround);

  let minClearanceM: number | null = null;
  for (const w of wp) {
    if (w.aglM !== null && (minClearanceM === null || w.aglM < minClearanceM)) minClearanceM = w.aglM;
  }

  const ridgeDetected = maxTerrainM !== null && maxTerrainM > ((startGround ?? 0) + (endGround ?? 0)) / 2 + 200;
  return {
    waypoints: wp,
    cruiseAglM,
    maxTerrainM,
    minClearanceM,
    totalClimbM,
    excessiveClimb: totalClimbM > maxClimbM,
    ridgeDetected,
    coverageMissing,
    distanceKm,
  };
}

/**
 * Deterministic alternative route: detour around the highest terrain point by
 * offsetting the midpoint perpendicular to the direct line. Returns null if the
 * direct line is already fine or the detour doesn't reduce max terrain.
 */
export function terrainDetour(from: LngLat, to: LngLat, grid: ElevationGrid | null, offsetKm = 6): LngLat[] | null {
  if (!grid) return null;
  const direct = maxTerrainAlong(from, to, haversineKm(from, to), 0.4, grid);
  if (direct.maxM === -Infinity) return null;
  const mid = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2] as LngLat;
  const perp = (bearingDeg(from, to) + 90) % 360;
  const detourMid = destinationPoint(mid, perp, offsetKm);
  const alt1 = maxTerrainAlong(from, detourMid, haversineKm(from, detourMid), 0.4, grid);
  const alt2 = maxTerrainAlong(detourMid, to, haversineKm(detourMid, to), 0.4, grid);
  const detourMax = Math.max(alt1.maxM, alt2.maxM);
  if (detourMax < direct.maxM - 50) return [from, detourMid, to];
  // try the other side
  const detourMid2 = destinationPoint(mid, (perp + 180) % 360, offsetKm);
  const alt3 = maxTerrainAlong(from, detourMid2, haversineKm(from, detourMid2), 0.4, grid);
  const alt4 = maxTerrainAlong(detourMid2, to, haversineKm(detourMid2, to), 0.4, grid);
  const detourMax2 = Math.max(alt3.maxM, alt4.maxM);
  if (detourMax2 < direct.maxM - 50) return [from, detourMid2, to];
  return null;
}
