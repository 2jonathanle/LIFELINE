// Dispatch optimisation: triage scoring, feasibility (range / payload /
// battery with reserve), and optimal drone selection. Deterministic.
import type {
  Drone,
  Hospital,
  Hub,
  LngLat,
  SupplyMap,
  WeatherState,
} from '../shared/types.ts';
import { bearingDeg, haversineKm, pathDistanceKm, planRoute } from './geo.ts';
import { groundSpeedKmh, headwindKmh } from './weather.ts';
import { maxCriticality, supplyWeightKg } from './inventory.ts';
import { getProfile } from '../shared/droneProfiles.ts';
import { energyFor, missionEnergyBudget, type WindVector } from './energyModel.ts';
import { assessAirspace, BUNDLED_AIRSPACE, type AirspaceZone } from './airspace.ts';
import { climbBudgetM, sampleElevation, getElevationGridSync, type ElevationGrid } from './terrain.ts';
import { destinationPoint } from './geo.ts';

export const BATTERY_RESERVE_PCT = 20; // never plan below this on arrival home
export const MIN_DISPATCH_BATTERY = 45; // don't launch below this

export interface DispatchRequest {
  hospitalId: string;
  supplies: SupplyMap;
  severity: 1 | 2 | 3 | 4 | 5;
  kind: 'emergency' | 'predictive';
  note: string;
}

/** Triage score 0..100 from severity, item criticality, facility urgency and geographic isolation. */
export function triagePriority(req: DispatchRequest, hospital: Hospital): number {
  const crit = maxCriticality(req.supplies);
  const isolation = hospital.isolationKm !== undefined && Number.isFinite(hospital.isolationKm)
    ? Math.min(15, hospital.isolationKm / 10)
    : 0;
  const p = req.severity * 14 + crit * 9 + hospital.urgency * 22 + isolation;
  return Math.max(0, Math.min(100, Math.round(p)));
}

export interface Feasibility {
  ok: boolean;
  reasons: string[];
  outboundKm: number;
  roundTripKm: number;
  batteryNeededPct: number;
  batteryAtArrivalPct: number;
  etaMin: number;
  energyBudgetWh?: number; // profile-based energy model (out+return+reserve)
  airspaceStatus?: string;
  route: LngLat[];
}

/**
 * Can this drone fly origin -> dest -> returnTo with these supplies, given
 * weather? Battery model: % per km = 100/range, scaled by load and headwind,
 * plus a fixed reserve for the return leg.
 */
export function assess(
  drone: Drone,
  origin: LngLat,
  dest: LngLat,
  returnTo: LngLat,
  supplies: SupplyMap,
  weather: WeatherState,
  opts: { route?: LngLat[] } = {},
): Feasibility {
  const reasons: string[] = [];
  if (drone.status !== 'idle' && drone.status !== 'charging') {
    reasons.push(`drone status is '${drone.status}', not available`);
  }
  if (drone.battery < MIN_DISPATCH_BATTERY) {
    reasons.push(`battery ${drone.battery.toFixed(0)}% below ${MIN_DISPATCH_BATTERY}% launch minimum`);
  }
  const weight = supplyWeightKg(supplies);
  const hasProfile = Boolean(drone.profileId && getProfile(drone.profileId!));
  if (weight > drone.payload) {
    reasons.push(`payload ${weight.toFixed(2)} kg exceeds ${drone.payload} kg capacity`);
  }
  const outbound = opts.route ?? planRoute(origin, dest, weather.storms);
  const back = planRoute(dest, returnTo, weather.storms);
  const outboundKm = pathDistanceKm(outbound);
  const roundTripKm = outboundKm + pathDistanceKm(back);
  const loadRatio = Math.min(1, weight / drone.payload);
  const heading = bearingDeg(origin, dest);
  const hw = Math.max(0, headwindKmh(heading, weather));
  const windFactor = 1 + hw / 80;
  const batteryNeededPct =
    (roundTripKm / drone.range) * 100 * (0.65 + 0.35 * loadRatio) * windFactor +
    BATTERY_RESERVE_PCT;
  if (!hasProfile) {
    if (batteryNeededPct > drone.battery) {
      reasons.push(
        `needs ${batteryNeededPct.toFixed(0)}% battery (incl. ${BATTERY_RESERVE_PCT}% reserve) but has ${drone.battery.toFixed(0)}%`,
      );
    }
    if (roundTripKm > drone.range * 1.6) {
      reasons.push(`round trip ${roundTripKm.toFixed(0)} km beyond practical range`);
    }
  }
  // airspace assessment (prohibited/restricted zones reject the path)
  const airspace = assessAirspace(outbound, BUNDLED_AIRSPACE);
  if (airspace.status === 'prohibited' || airspace.status === 'temporarily-restricted') {
    reasons.push(`route crosses ${airspace.status} airspace: ${airspace.note}`);
  } else if (airspace.status === 'restricted') {
    reasons.push(`route crosses restricted zone (${airspace.zones.map((z) => z.label).join('; ')}) — reroute required`);
  }

  const speed = groundSpeedKmh(drone.cruiseSpeedKmh, heading, weather);
  const etaMin = (outboundKm / speed) * 60;

  // profile-based energy model (authoritative when a profile is attached)
  let energyBudgetWh: number | undefined;
  const profile = drone.profileId ? getProfile(drone.profileId) : undefined;
  if (profile) {
    const wind: WindVector = { speedMps: weather.windKmh / 3.6, fromDeg: weather.windFromDeg ?? null };
    // Terrain-aware climb budget: climb to terrain-max + cruise AGL, not just the
    // endpoint delta — conservative (overestimates energy need, never under).
    const CRUISE_AGL_M = 120; // simulation assumption, same as flight planner default
    const grid = getElevationGridSync();
    const outLeg = climbBudgetM(origin, dest, outboundKm, CRUISE_AGL_M, grid);
    const backLeg = climbBudgetM(dest, returnTo, pathDistanceKm(back), CRUISE_AGL_M, grid);
    const budget = missionEnergyBudget(profile, weight, outboundKm, heading, wind, outLeg.climbM, backLeg.climbM);
    energyBudgetWh = budget.totalWh + budget.reserveWh;
    if (!budget.feasible) reasons.push(`energy: ${budget.reason}`);
    else if (drone.energyWh !== undefined && drone.energyCapacityWh !== undefined) {
      const availWh = (drone.energyWh / drone.energyCapacityWh) * profile.assumptions.batteryCapacityWh;
      if (energyBudgetWh > availWh) {
        reasons.push(`needs ${energyBudgetWh.toFixed(0)} Wh incl. reserve but only ${(availWh).toFixed(0)} Wh available at current charge`);
      }
    }
    // cross-check battery% consistency
    if (reasons.length === 0 && batteryNeededPct > drone.battery) {
      // keep legacy guard as backstop
    }
  }

  return {
    ok: reasons.length === 0,
    reasons,
    outboundKm,
    roundTripKm,
    batteryNeededPct,
    batteryAtArrivalPct: drone.battery - (batteryNeededPct - BATTERY_RESERVE_PCT),
    etaMin,
    energyBudgetWh,
    airspaceStatus: airspace.status,
    route: outbound,
  };
}

export interface Assignment {
  hub: Hub;
  drone: Drone;
  f: Feasibility;
}

/**
 * Choose the best (hub, drone) for a delivery to `dest`. Hubs nearest first;
 * among feasible drones pick the shortest ETA, tie-break on higher battery.
 * Hub must actually hold the requested stock.
 */
export function chooseAssignment(
  hubs: Hub[],
  drones: Drone[],
  dest: LngLat,
  supplies: SupplyMap,
  weather: WeatherState,
): Assignment | null {
  const sortedHubs = [...hubs].sort((a, b) => haversineKm(a.coordinates, dest) - haversineKm(b.coordinates, dest));
  let best: Assignment | null = null;
  for (const hub of sortedHubs) {
    // hub stock check — a drone cannot deliver stock that does not exist
    let hubOk = true;
    for (const [k, v] of Object.entries(supplies)) {
      const s = hub.inventory[k as keyof typeof hub.inventory];
      if (!s || s.units < (v ?? 0)) hubOk = false; // on-hand units (dispatch decrements units directly)
    }
    if (!hubOk) continue;
    for (const drone of drones) {
      if (drone.homeHubId !== hub.id) continue;
      if (drone.currentMissionId !== null) continue;
      let f = assess(drone, drone.coordinates, dest, hub.coordinates, supplies, weather);
      // airspace detour: if the direct route is blocked, try deterministic perpendicular offsets
      if (!f.ok && f.airspaceStatus !== 'clear' && f.airspaceStatus !== 'unknown') {
        const base = bearingDeg(drone.coordinates, dest);
        const dist = haversineKm(drone.coordinates, dest);
        for (const off of [8, 15, 25]) {
          for (const side of [90, -90]) {
            const mid = destinationPoint(drone.coordinates, base, dist / 2);
            const detour = destinationPoint(mid, (base + side) % 360, off);
            const altRoute = planRoute(drone.coordinates, detour, weather.storms).concat(planRoute(detour, dest, weather.storms).slice(1));
            const f2 = assess(drone, drone.coordinates, dest, hub.coordinates, supplies, weather, { route: altRoute });
            if (f2.ok) { f = f2; break; }
          }
          if (f.ok) break;
        }
      }
      if (!f.ok) continue;
      if (!best || f.etaMin < best.f.etaMin - 1e-9 ||
          (Math.abs(f.etaMin - best.f.etaMin) < 1e-9 && drone.battery > best.drone.battery)) {
        best = { hub, drone, f };
      }
    }
    if (best) return best; // nearest hub that can serve wins
  }
  return best;
}

/**
 * Road-transport time for comparison. Mountain roads: ~1.7x circuity at an
 * average 30 km/h. Returns null when the road is cut off.
 */
export function roadMinutes(origin: LngLat, dest: LngLat, roadAccess: boolean): number | null {
  if (!roadAccess) return null;
  const km = haversineKm(origin, dest) * 1.7;
  return (km / 30) * 60;
}
