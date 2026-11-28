// Configurable virtual fleet per region. Every aircraft is a VIRTUAL aircraft
// using a real-world reference profile (src/shared/droneProfiles.ts) or an
// explicitly labelled illustrative configuration. All fleets are hypothetical.
import type { Drone } from '../../src/shared/types.ts';
import { getProfile } from '../../src/shared/droneProfiles.ts';

export interface FleetSpec {
  profileId: string;
  count: number;
  homeHubIndex: number; // 0 = provincial hub, 1 = major-city hub
  startBatteryPct: number;
}

/** Default Mae Hong Son pilot fleet: mixed roles (hypothetical). */
export const DEFAULT_FLEET: FleetSpec[] = [
  { profileId: 'wingcopter-198', count: 2, homeHubIndex: 0, startBatteryPct: 100 },
  { profileId: 'flycart-30', count: 1, homeHubIndex: 0, startBatteryPct: 100 },
  { profileId: 'flycart-100', count: 1, homeHubIndex: 1, startBatteryPct: 92 },
];

/** Build the drone objects for a region from a fleet spec. */
export function buildFleet(hubIds: string[], spec: FleetSpec[] = DEFAULT_FLEET): Drone[] {
  const drones: Drone[] = [];
  let n = 0;
  for (const s of spec) {
    const profile = getProfile(s.profileId);
    if (!profile) throw new Error(`unknown aircraft profile: ${s.profileId}`);
    for (let i = 0; i < s.count; i++) {
      n++;
      const homeHubId = hubIds[Math.min(s.homeHubIndex, hubIds.length - 1)];
      drones.push({
        id: `drone_${n}`,
        name: `Lifeline-${n}`,
        homeHubId,
        coordinates: [0, 0], // set by caller once hub coords are known
        battery: s.startBatteryPct,
        payload: profile.specs.maxPayloadKg,
        range: profile.specs.payloadRange[0]?.maxDistanceKm ?? 0,
        cruiseSpeedKmh: profile.specs.cruiseSpeedMps * 3.6,
        status: 'idle',
        currentMissionId: null,
        profileId: profile.id,
        profileLabel: `${profile.manufacturer} ${profile.model} (reference profile) — VIRTUAL aircraft, hypothetical fleet`,
        altitudeMslM: 0,
        aglM: 0,
        phase: 'idle',
        energyCapacityWh: profile.assumptions.batteryCapacityWh,
        energyWh: (s.startBatteryPct / 100) * profile.assumptions.batteryCapacityWh,
        payloadKg: 0,
        speedKmh: 0,
      });
    }
  }
  return drones;
}
