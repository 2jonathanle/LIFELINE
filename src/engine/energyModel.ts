// Physics-based simulated energy model for the virtual drone fleet.
// Deterministic and unit-testable. NOT certified flight planning.
//
// Model (documented engineering assumptions where manufacturers don't publish
// energy data):
//   cruise power  P = m*g*v / (L/D)  with L/D = 1/(C_d*A) * ... simplified to
//                  P = m * g * v * dragAreaM2 / (propEfficiency * v^2/2 * rho ... )
//   We use the standard fixed-wing-ish form: P_cruise = (m g v) / (eta * (L/D)),
//   with L/D approximated as v^2 * rho / (2 * g^2 * m / (C_d A)) — collapsed to:
//   P_cruise = m * g * sqrt( m * g / (0.5 * rho * CdA) ) * (1/eta) / v ... i.e.
//   P = (m g)^(3/2) / (v^0 ... ) — to keep it simple and explainable we use:
//   P_cruise = m * g * v / (eta * LD),  LD = 8 (assumption, documented)
//   climb adds  m * g * climbRate
//   descent recovers a small fraction (regen = 0, conservative)
//   take-off/landing: hoverTakeoffPowerW * duration
// Wind: ground speed = airspeed - headwind component; energy is computed on
// AIR distance/time at cruise power, but endurance is limited by ground progress.
import type { AircraftProfile } from '../shared/droneProfiles.ts';
import { publishedRangeKm } from '../shared/droneProfiles.ts';

export const RHO = 1.225; // kg/m^3 sea level (assumption, ISA)
export const G = 9.81;
export const ASSUMED_LD = 8; // lift-to-drag ratio, documented simulation assumption

export interface WindVector {
  speedMps: number;
  fromDeg: number | null; // meteorological: direction wind comes FROM
}

/** Headwind component (m/s, positive = opposing) along a bearing (deg, direction of travel). */
export function headwindMps(wind: WindVector, bearingDeg: number): number {
  if (wind.fromDeg === null || wind.fromDeg === undefined || wind.speedMps <= 0) return 0;
  const rad = ((bearingDeg - wind.fromDeg) * Math.PI) / 180;
  return wind.speedMps * Math.cos(rad); // headwind when wind comes from ahead
}

export interface EnergyRequest {
  profile: AircraftProfile;
  payloadKg: number;
  distanceKm: number;
  bearingDeg: number;
  wind: WindVector;
  climbM: number; // total metres climbed
  descentM: number;
  takeoffLandings: number; // 1 = one take-off + landing pair per count
}

export interface EnergyResult {
  takeoffJ: number;
  climbJ: number;
  cruiseJ: number;
  descentJ: number;
  landingJ: number;
  totalJ: number;
  totalWh: number;
  cruiseTimeMin: number;
  groundSpeedMps: number;
  headwindMps: number;
  feasible: boolean;
  reason?: string;
}

const TAKEOFF_LAND_S = 60; // s of hover per take-off/landing event (assumption)

export function energyFor(req: EnergyRequest): EnergyResult {
  const { profile, payloadKg } = req;
  const a = profile.assumptions;
  const massKg = profile.specs.emptyMassKg + (profile.specs.batteryMassKg ?? 0) + payloadKg;
  const m = massKg * G; // weight N
  const v = profile.specs.cruiseSpeedMps;
  const hw = headwindMps(req.wind, req.bearingDeg);
  const groundSpeed = Math.max(1, v - hw); // never below 1 m/s ground progress

  // cruise power (fixed-wing form with assumed L/D)
  const pCruiseW = (m * v) / (a.propEfficiency * ASSUMED_LD);
  // climb power on top of cruise (climbing at cruise speed)
  const pClimbW = pCruiseW + m * a.climbRateMps;
  // descent: cruise power reduced by potential energy loss (no regen, keep some drag)
  const pDescentW = Math.max(0.25 * pCruiseW, pCruiseW - m * a.descentRateMps * 0.5);

  const cruiseTimeMin = (req.distanceKm * 1000) / groundSpeed / 60;
  const climbTimeMin = req.climbM / a.climbRateMps / 60;
  const descentTimeMin = req.descentM / a.descentRateMps / 60;
  const hoverTimeMin = req.takeoffLandings * (2 * TAKEOFF_LAND_S) / 60;

  const cruiseJ = pCruiseW * cruiseTimeMin * 60;
  const climbJ = pClimbW * climbTimeMin * 60;
  const descentJ = pDescentW * descentTimeMin * 60;
  const takeoffJ = a.hoverTakeoffPowerW * (hoverTimeMin * 60) * 0.5;
  const landingJ = takeoffJ;
  const totalJ = cruiseJ + climbJ + descentJ + takeoffJ + landingJ;

  // cross-check against the manufacturer-published payload→range curve:
  // the physics estimate may not exceed what the manufacturer rates.
  const ratedKm = publishedRangeKm(profile, payloadKg);
  let feasible = true;
  let reason: string | undefined;
  if (ratedKm === null) {
    feasible = false;
    reason = `payload ${payloadKg} kg exceeds published max ${profile.specs.maxPayloadKg} kg`;
  } else if (req.distanceKm > ratedKm) {
    feasible = false;
    reason = `distance ${req.distanceKm.toFixed(1)} km exceeds published max range ${ratedKm.toFixed(1)} km at ${payloadKg} kg payload`;
  }

  return {
    takeoffJ, climbJ, cruiseJ, descentJ, landingJ,
    totalJ, totalWh: totalJ / 3600,
    cruiseTimeMin, groundSpeedMps: groundSpeed, headwindMps: hw,
    feasible, reason,
  };
}

/** Can the aircraft fly out AND return with the required reserve? */
export function missionEnergyBudget(
  profile: AircraftProfile,
  payloadKg: number,
  outboundKm: number,
  bearingOutDeg: number,
  wind: WindVector,
  climbOutM: number,
  climbBackM: number,
): { feasible: boolean; outboundWh: number; returnWh: number; totalWh: number; reserveWh: number; reason?: string } {
  const out = energyFor({ profile, payloadKg, distanceKm: outboundKm, bearingDeg: bearingOutDeg, wind, climbM: climbOutM, descentM: climbOutM, takeoffLandings: 1 });
  const back = energyFor({ profile, payloadKg: 0, distanceKm: outboundKm, bearingDeg: (bearingOutDeg + 180) % 360, wind, climbM: climbBackM, descentM: climbBackM, takeoffLandings: 1 });
  const reserveWh = profile.assumptions.reserveFraction * profile.assumptions.batteryCapacityWh;
  const totalWh = out.totalWh + back.totalWh;
  const ok = out.feasible && back.feasible && totalWh + reserveWh <= profile.assumptions.batteryCapacityWh;
  return {
    feasible: ok,
    outboundWh: out.totalWh,
    returnWh: back.totalWh,
    totalWh,
    reserveWh,
    reason: ok ? undefined : !out.feasible ? `outbound: ${out.reason}` : !back.feasible ? `return: ${back.reason}` : `energy ${totalWh.toFixed(0)} Wh + reserve ${reserveWh.toFixed(0)} Wh exceeds battery ${profile.assumptions.batteryCapacityWh} Wh`,
  };
}
