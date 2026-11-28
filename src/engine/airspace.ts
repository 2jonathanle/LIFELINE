// Thai airspace awareness layer (informational simulation — NOT a CAAT
// flight-authorisation system). Statuses: clear / restricted / prohibited /
// temporarily-restricted / unknown (not assessed). Unassessed is never treated
// as clear.
import { pointInPolygon, segmentIntersectsPolygon } from './geo.ts';
import type { LngLat } from '../shared/types.ts';

export type AirspaceKind = 'prohibited' | 'restricted' | 'danger' | 'temporary';
export type AirspaceStatus = 'clear' | 'restricted' | 'prohibited' | 'temporarily-restricted' | 'unknown';

export interface AirspaceZone {
  id: string;
  label: string;
  kind: AirspaceKind;
  /** SIMULATED zones are demo-only and must never be described as real CAAT data. */
  isSimulated: boolean;
  source: string;
  effectiveFrom?: string;
  effectiveTo?: string;
  polygon: LngLat[]; // outer ring
}

export interface AirspaceAssessment {
  status: AirspaceStatus;
  zones: { id: string; label: string; kind: AirspaceKind; isSimulated: boolean }[];
  note: string;
}

/**
 * Bundled airspace: CAAT AIP (aip.caat.or.th) is not machine-readable from this
 * environment, so NO real Thai restrictions are asserted here. The one zone
 * below is an explicitly SIMULATED demo zone. Real integration would replace
 * this via server/integrations/caatAirspace.ts when structured data is available.
 */
export const BUNDLED_AIRSPACE: AirspaceZone[] = [
  {
    id: 'sim_demo_restricted_mhs',
    label: 'SIMULATED restricted zone (hackathon demo) — not a real CAAT restriction',
    kind: 'restricted',
    isSimulated: true,
    source: 'LIFELINE demo scenario — CAAT AIP structured data unavailable in this environment',
    polygon: [
      [98.55, 19.55],
      [98.75, 19.55],
      [98.75, 19.75],
      [98.55, 19.75],
      [98.55, 19.55],
    ],
  },
];

/** Assess a route against known zones. Default when no data: 'unknown'. */
export function assessAirspace(route: LngLat[], zones: AirspaceZone[] = BUNDLED_AIRSPACE, nowIso?: string): AirspaceAssessment {
  if (!route.length) return { status: 'unknown', zones: [], note: 'no route' };
  const now = nowIso ?? new Date().toISOString();
  const hits: AirspaceAssessment['zones'] = [];
  let worst: AirspaceStatus = 'clear';
  const rank: Record<AirspaceStatus, number> = { clear: 0, unknown: 0, restricted: 1, 'temporarily-restricted': 2, prohibited: 3 };
  for (const z of zones) {
    // temporal validity for temporary restrictions
    if (z.effectiveFrom && now < z.effectiveFrom) continue;
    if (z.effectiveTo && now > z.effectiveTo) continue;
    if (route.some((p) => pointInPolygon(p, [z.polygon])) || route.some((p, i) => i < route.length - 1 && segmentIntersectsPolygon(p, route[i + 1], [z.polygon]))) {
      hits.push({ id: z.id, label: z.label, kind: z.kind, isSimulated: z.isSimulated });
      const s: AirspaceStatus = z.kind === 'prohibited' ? 'prohibited' : z.kind === 'temporary' ? 'temporarily-restricted' : 'restricted';
      if (rank[s] > rank[worst]) worst = s;
    }
  }
  if (!zones.length) {
    return { status: 'unknown', zones: [], note: 'no airspace data loaded — route NOT assessed; treated as unknown, not clear' };
  }
  const note =
    worst === 'clear'
      ? 'no known zone intersects the route according to available data'
      : `route intersects ${hits.length} zone(s): ${hits.map((h) => h.label).join('; ')}`;
  return { status: worst, zones: hits, note };
}
