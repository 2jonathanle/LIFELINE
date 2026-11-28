// Build the bundled national healthcare snapshot from a raw Overpass response.
//
// Usage:
//   node scripts/build-national-snapshot.mjs <raw-overpass.json> [out.json]
//
// Default input : the cached raw pull (server/data/cache/th-healthcare-raw.json)
// Default output: server/data/national-healthcare.json
//
// The snapshot preserves original OSM object ids and the source tags needed for
// classification (amenity / healthcare / name / operator / addr:province / beds /
// ref:hcode). The loader (server/services/nationalFacilityService.ts) derives
// category, ownership, province, coordinate verification, layers and duplicate
// flags from these tags — nothing is invented here.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const input = process.argv[2] ?? path.join(root, 'server/data/cache/th-healthcare-raw.json');
const output = process.argv[3] ?? path.join(root, 'server/data/national-healthcare.json');

const raw = JSON.parse(fs.readFileSync(input, 'utf8'));
const TAGS = [
  'amenity', 'healthcare', 'name', 'name:th', 'name:en', 'operator', 'operator:th',
  'addr:province', 'addr:district', 'beds', 'ref:hcode', 'hcode', 'emergency',
  'opening_hours', 'phone', 'website',
];

const facilities = [];
for (const e of raw.elements ?? []) {
  const t = e.tags ?? {};
  const lat = e.lat ?? e.center?.lat;
  const lon = e.lon ?? e.center?.lon;
  const rec = { id: `osm_${e.type}_${e.id}`, osmType: e.type, osmId: `${e.type}/${e.id}` };
  for (const k of TAGS) if (t[k] !== undefined) rec[k.replace(/:/g, '_')] = t[k];
  if (lat !== undefined) rec.lat = lat;
  if (lon !== undefined) rec.lon = lon;
  facilities.push(rec);
}

const snapshot = {
  meta: {
    source: 'OpenStreetMap via Overpass API (overpass.openstreetmap.fr)',
    sourceUrl: 'https://overpass.openstreetmap.fr',
    license: '© OpenStreetMap contributors, ODbL (https://www.openstreetmap.org/copyright)',
    retrievedAt: new Date().toISOString().slice(0, 10),
    osmBaseTimestamp: raw.osm3s?.timestamp_osm_base,
    query:
      'area ISO3166-1=TH; nwr[amenity~"^(hospital|clinic|doctors)$"] + nwr[healthcare]; out center tags; — ONE bulk query, never per-facility',
    count: facilities.length,
    note: 'Raw source tags preserved; classification/layers/dedup are derived at load time by nationalFacilityService.',
  },
  facilities,
};
fs.writeFileSync(output, JSON.stringify(snapshot));
console.log(`wrote ${output}: ${facilities.length} records`);
