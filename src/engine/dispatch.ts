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
): Feasibility {
  const reasons: string[] = [];
  if (drone.status !== 'idle' && drone.status !== 'charging') {
    reasons.push(`drone status is '${drone.status}', not available`);
  }
  if (drone.battery < MIN_DISPATCH_BATTERY) {
    reasons.push(`battery ${drone.battery.toFixed(0)}% below ${MIN_DISPATCH_BATTERY}% launch minimum`);
  }
  const weight = supplyWeightKg(supplies);
  if (weight > drone.payload) {
    reasons.push(`payload ${weight.toFixed(2)} kg exceeds ${drone.payload} kg capacity`);
  }
  const outbound = planRoute(origin, dest, weather.storms);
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
  if (batteryNeededPct > drone.battery) {
    reasons.push(
      `needs ${batteryNeededPct.toFixed(0)}% battery (incl. ${BATTERY_RESERVE_PCT}% reserve) but has ${drone.battery.toFixed(0)}%`,
    );
  }
  if (roundTripKm > drone.range * 1.6) {
    reasons.push(`round trip ${roundTripKm.toFixed(0)} km beyond practical range`);
  }
  const speed = groundSpeedKmh(drone.cruiseSpeedKmh, heading, weather);
  const etaMin = (outboundKm / speed) * 60;
  return {
    ok: reasons.length === 0,
    reasons,
    outboundKm,
    roundTripKm,
    batteryNeededPct,
    batteryAtArrivalPct: drone.battery - (batteryNeededPct - BATTERY_RESERVE_PCT),
    etaMin,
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
    // hub stock check
    let hubOk = true;
    for (const [k, v] of Object.entries(supplies)) {
      const s = hub.inventory[k as keyof typeof hub.inventory];
      if (!s || s.units < (v ?? 0)) hubOk = false;
    }
    if (!hubOk) continue;
    for (const drone of drones) {
      if (drone.homeHubId !== hub.id) continue;
      if (drone.currentMissionId !== null) continue;
      const f = assess(drone, drone.coordinates, dest, hub.coordinates, supplies, weather);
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
