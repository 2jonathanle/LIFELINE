// HCODE ↔ OSM facility matching.
//
// Rules (per project data-integrity requirements):
//  - exact HCODE match (same official identifier) → merge, confidence high
//  - name (Thai/English, normalised) + province + within 2 km → match, medium
//  - name + province only → ambiguous, confidence low, NOT merged
//  - otherwise → unresolved, kept in the report
// Never merge on name alone. Original OSM ids and HCODEs are both preserved.
import type { HcodeMatch, MatchReport, NationalFacility } from '../../src/shared/types.ts';
import type { HcodeFacility } from '../integrations/hcode.ts';
import { haversineKm } from '../../src/engine/geo.ts';
import { normalizeProvince } from './nationalFacilityService.ts';

/** Normalise a Thai/English facility name for comparison. */
export function normFacilityName(n: string): string {
  return n
    .toLowerCase()
    .replace(/โรงพยาบาล|รพ\.?|hospital|clinic|ศูนย์|center|centre/gi, ' ')
    .replace(/[\s\-.,()/]+/g, ' ')
    .trim();
}

const PROXIMITY_MATCH_KM = 2;
const AMBIGUOUS_KM = 10;

export function matchHcodeToOsm(
  hcodeRecords: HcodeFacility[],
  osmDirectory: NationalFacility[],
  retrievedAt: string,
  sourceMeta: MatchReport['source'],
): MatchReport {
  const matches: HcodeMatch[] = [];
  const usedOsm = new Set<string>();
  let matched = 0, unresolved = 0, ambiguous = 0;

  for (const h of hcodeRecords) {
    const hcode = h.hcode.trim();
    if (!hcode) continue;
    // 1) exact HCODE already present on an OSM record
    const exact = osmDirectory.find((f) => f.hcode === hcode);
    if (exact) {
      usedOsm.add(exact.id);
      matched++;
      matches.push({
        hcode, hcodeName: h.nameTh ?? h.name ?? hcode, osmId: exact.id, osmName: exact.name,
        province: exact.province, method: 'exact-hcode', confidence: 'high', merged: true,
        note: 'Same official HCODE on the OSM record — merged, all ids preserved.',
      });
      continue;
    }
    // 2) name + geography
    const hName = normFacilityName(h.nameTh ?? h.name ?? '');
    const hProv = h.province ? normalizeProvince(h.province) : undefined;
    const candidates: { f: NationalFacility; dKm: number; sameProv: boolean }[] = [];
    for (const f of osmDirectory) {
      if (usedOsm.has(f.id) || !f.coordinates) continue;
      const sameName = hName.length > 3 && (normFacilityName(f.name) === hName || normFacilityName(f.nameTh ?? '') === hName || normFacilityName(f.nameEn ?? '') === hName);
      if (!sameName) continue;
      const sameProv = hProv ? f.province === hProv : true;
      const dKm = h.lat !== undefined && h.lon !== undefined ? haversineKm([h.lon, h.lat], f.coordinates) : Infinity;
      candidates.push({ f, dKm, sameProv });
    }
    const close = candidates.filter((c) => c.sameProv && c.dKm <= PROXIMITY_MATCH_KM);
    if (close.length === 1) {
      const c = close[0];
      usedOsm.add(c.f.id);
      matched++;
      matches.push({
        hcode, hcodeName: h.nameTh ?? h.name ?? hcode, osmId: c.f.id, osmName: c.f.name,
        province: c.f.province, distanceKm: c.dKm, method: 'name-proximity', confidence: 'medium', merged: false,
        note: `Name + province match within ${c.dKm.toFixed(2)} km — flagged, NOT auto-merged (review required).`,
      });
      continue;
    }
    const near = candidates.filter((c) => c.sameProv && c.dKm <= AMBIGUOUS_KM);
    if (candidates.length > 0 && (close.length > 1 || near.length > 0 || candidates.some((c) => c.sameProv))) {
      ambiguous++;
      matches.push({
        hcode, hcodeName: h.nameTh ?? h.name ?? hcode, province: hProv,
        method: candidates.length > 1 ? 'name-only' : 'name-proximity', confidence: 'low', merged: false,
        note: `${candidates.length} OSM candidate(s) by name${hProv ? ` in ${hProv}` : ''} — ambiguous, NOT merged.`,
      });
      continue;
    }
    unresolved++;
    matches.push({ hcode, hcodeName: h.nameTh ?? h.name ?? hcode, province: hProv, method: 'unresolved', confidence: 'none', merged: false });
  }

  return {
    generatedAt: retrievedAt,
    hcodeRecords: hcodeRecords.length,
    matched, unresolved, ambiguous,
    matches,
    source: sourceMeta,
  };
}
