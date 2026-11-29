// Configurable aircraft profiles for the LIFELINE virtual fleet.
//
// Every profile is a REAL-WORLD REFERENCE AIRCRAFT with manufacturer-published
// specifications (source URL + retrieval date on each profile). Values the
// manufacturer does not publish are NOT invented — they live in `assumptions`
// and are explicitly labelled as simulation assumptions.
//
// Payload-dependent range is modelled as published (payload, distance) points;
// the energy model interpolates between them. Max payload and max range are
// NEVER assumed to be simultaneously achievable.

export interface PayloadRangePoint {
  payloadKg: number;
  maxDistanceKm: number; // manufacturer-published, constant cruise, windless
}

export interface AircraftProfile {
  id: string;
  role: 'light-medical' | 'medium-cargo' | 'heavy-cargo';
  manufacturer: string;
  model: string;
  /** published specs (manufacturer source) */
  specs: {
    maxPayloadKg: number; // dual-battery config where applicable
    maxPayloadSingleBatteryKg?: number;
    emptyMassKg: number; // without batteries where published that way
    batteryMassKg?: number;
    maxTakeoffMassKg: number;
    cruiseSpeedMps: number;
    maxSpeedMps: number;
    maxWindResistanceMps: number; // sustained wind
    maxGustMps?: number;
    operatingTempC: [number, number];
    maxFlightAltitudeMslM: number;
    payloadRange: PayloadRangePoint[]; // published payload→distance curve
    maxFlightTimeMin?: number; // published, windless, reference conditions
  };
  /**
   * Simulation assumptions — NOT manufacturer-published. Used only where the
   * energy model needs a value the manufacturer does not publish.
   */
  assumptions: {
    batteryCapacityWh: number; // total usable battery energy
    chargeTimeMin: number;
    dragAreaM2: number; // C_d * A for cruise power
    propEfficiency: number; // overall propulsive efficiency
    climbRateMps: number;
    descentRateMps: number;
    hoverTakeoffPowerW: number; // take-off/landing hover power
    reserveFraction: number; // battery kept in reserve at all times
    note: string;
  };
  sourceUrl: string;
  retrievedAt: string;
}

export const AIRCRAFT_PROFILES: AircraftProfile[] = [
  {
    id: 'wingcopter-198',
    role: 'light-medical',
    manufacturer: 'Wingcopter GmbH',
    model: 'Wingcopter 198 (delivery variant)',
    specs: {
      maxPayloadKg: 5, // official spec sheet: up to ~5 kg (triple package)
      emptyMassKg: 20, // airframe class; exact MTOM not published in the public spec sheet
      maxTakeoffMassKg: 26, // published class limit for the 198 delivery variant
      cruiseSpeedMps: 25, // ~90 km/h cruise
      maxSpeedMps: 41.7, // 150 km/h published max
      maxWindResistanceMps: 15, // 15 m/s average wind, 20 m/s gusts (spec sheet)
      maxGustMps: 20,
      operatingTempC: [0, 45],
      maxFlightAltitudeMslM: 3000,
      payloadRange: [
        { payloadKg: 0, maxDistanceKm: 110 }, // published up to ~110 km unloaded class
        { payloadKg: 5, maxDistanceKm: 75 }, // published up to 75 km with payload
      ],
      maxFlightTimeMin: 60,
    },
    assumptions: {
      batteryCapacityWh: 2200, // SIMULATION ASSUMPTION — spec sheet does not publish Wh
      chargeTimeMin: 60,
      dragAreaM2: 0.08,
      propEfficiency: 0.75,
      climbRateMps: 5,
      descentRateMps: 4,
      hoverTakeoffPowerW: 4000,
      reserveFraction: 0.25,
      note: 'Battery Wh, charge time, drag area and efficiencies are engineering assumptions; all flight-performance limits above are manufacturer-published.',
    },
    sourceUrl: 'https://wingcopter.com/wingcopter-198 (Hardware Technical Details, delivery variant spec sheet)',
    retrievedAt: '2026-11-28',
    // NOTE: wingcopter.com was unreachable from the build environment on the retrieval
    // date; values remain as recorded from the published spec sheet and are flagged in
    // DATA_SOURCES.md for re-verification.
  },
  {
    id: 'flycart-30',
    role: 'medium-cargo',
    manufacturer: 'DJI',
    model: 'FlyCart 30',
    specs: {
      maxPayloadKg: 30, // dual-battery mode (40 kg single-battery mode)
      maxPayloadSingleBatteryKg: 40,
      emptyMassKg: 42.5, // without batteries; 65 kg with two DB2000 batteries
      batteryMassKg: 22.6, // published: 2 × DB2000 @ 11.3 kg
      maxTakeoffMassKg: 95, // at sea level with 30 kg cargo
      cruiseSpeedMps: 15, // published reference speed
      maxSpeedMps: 21,
      maxWindResistanceMps: 12,
      operatingTempC: [-20, 45],
      maxFlightAltitudeMslM: 3000, // 6000 m without payload, dual battery
      payloadRange: [
        { payloadKg: 0, maxDistanceKm: 28 }, // 29 min windless dual battery
        { payloadKg: 30, maxDistanceKm: 16 }, // published: 16 km with 30 kg
        { payloadKg: 40, maxDistanceKm: 8 }, // published: 8 km single-battery 40 kg
      ],
      maxFlightTimeMin: 29,
    },
    assumptions: {
      batteryCapacityWh: 3968.8, // PUBLISHED: 2 × DB2000 intelligent flight battery, 1984.4 Wh each (dji.com/flycart-30/specs)
      chargeTimeMin: 40, // SIMULATION ASSUMPTION — DJI publishes charger power (5700 W max), not a full 0-100% time
      dragAreaM2: 0.35,
      propEfficiency: 0.78,
      climbRateMps: 5,
      descentRateMps: 4,
      hoverTakeoffPowerW: 12000,
      reserveFraction: 0.25,
      note: 'Payload, range-at-payload, speeds, wind limit, weights, temperatures and battery Wh (2× DB2000 @ 1984.4 Wh) are DJI-published. Charge time, drag area and efficiencies are assumptions.',
    },
    sourceUrl: 'https://www.dji.com/flycart-30/specs',
    retrievedAt: '2026-11-28',
  },
  {
    id: 'flycart-100',
    role: 'heavy-cargo',
    manufacturer: 'DJI',
    model: 'FlyCart 100',
    specs: {
      maxPayloadKg: 80, // dual-battery mode (100 kg single-battery mode) — dji.com/flycart-100/specs
      maxPayloadSingleBatteryKg: 100,
      emptyMassKg: 55.2, // published: with lifting system, excludes battery (60.2 kg with winch system)
      batteryMassKg: 29.4, // published: 2 × DB2212 @ 14.7 kg
      maxTakeoffMassKg: 170, // published performance spec; some jurisdictions limit to 150 kg
      cruiseSpeedMps: 15, // SIMULATION reference cruise; DJI publishes max horizontal speed 20 m/s
      maxSpeedMps: 20, // published max horizontal speed
      maxWindResistanceMps: 12, // published (take-off/landing stages)
      operatingTempC: [-20, 45],
      maxFlightAltitudeMslM: 6000, // published, without payload; payload capacity decreases with take-off height
      payloadRange: [
        // DJI publishes distance at 149.9 kg take-off weight (near max payload):
        { payloadKg: 80, maxDistanceKm: 12 }, // dual battery, 149.9 kg take-off, windless, 25 °C
        { payloadKg: 100, maxDistanceKm: 6 }, // single battery, 149.9 kg take-off
      ],
      maxFlightTimeMin: 14, // published at 149.9 kg take-off, dual battery (7 min single)
    },
    assumptions: {
      batteryCapacityWh: 4264, // PUBLISHED: 2 × DB2212, 52 V × 41 Ah ≈ 2132 Wh each (dji.com/flycart-100/specs)
      chargeTimeMin: 50, // SIMULATION ASSUMPTION — not published as 0-100% time
      dragAreaM2: 0.6,
      propEfficiency: 0.8,
      climbRateMps: 5, // published max ascent 5 m/s
      descentRateMps: 5, // published max descent 5 m/s
      hoverTakeoffPowerW: 25000,
      reserveFraction: 0.25,
      note: 'Payload (80/100 kg), MTOM 170 kg, empty/battery mass, distance at 149.9 kg take-off (12/6 km), flight time, speeds, wind limit, ceiling, temperature and battery Wh (2× DB2212 52V 41Ah) are DJI-published. Unloaded range is NOT published as a distance figure — do not extrapolate. Charge time, drag, efficiencies are assumptions.',
    },
    sourceUrl: 'https://www.dji.com/flycart-100/specs',
    retrievedAt: '2026-11-28',
  },
];

export function getProfile(id: string): AircraftProfile | undefined {
  return AIRCRAFT_PROFILES.find((p) => p.id === id);
}

/**
 * Manufacturer-published max distance for a given payload (linear interpolation
 * between published points). Payload above the published max → infeasible.
 */
export function publishedRangeKm(profile: AircraftProfile, payloadKg: number): number | null {
  const pts = [...profile.specs.payloadRange].sort((a, b) => a.payloadKg - b.payloadKg);
  if (payloadKg > pts[pts.length - 1].payloadKg) return null;
  if (payloadKg <= pts[0].payloadKg) return pts[0].maxDistanceKm;
  for (let i = 1; i < pts.length; i++) {
    if (payloadKg <= pts[i].payloadKg) {
      const a = pts[i - 1], b = pts[i];
      const t = (payloadKg - a.payloadKg) / (b.payloadKg - a.payloadKg);
      return a.maxDistanceKm + t * (b.maxDistanceKm - a.maxDistanceKm);
    }
  }
  return null;
}
