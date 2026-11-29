# LIFELINE — Data Sources & Credibility Register

Retrieval/verification date for all access checks below: **2026-11-28** (from the build sandbox).
Statuses are honest: nothing unavailable is presented as live, and no value is fabricated.

Classification vocabulary: `real` (verified live source) · `historical` (real but dated) ·
`estimated` (labelled estimate) · `simulated` (hackathon simulation) · `unavailable`.

## Facility location & registry

| Source | URL | Access from build env | Status | Integration |
|---|---|---|---|---|
| OpenStreetMap via Overpass (bulk TH query) | overpass.openstreetmap.fr | 200 OK (live) | **real, cached snapshot bundled** (`server/data/national-healthcare.json`, 5,844 raw records, ODbL) | `server/services/nationalFacilityService.ts`; live refresh in real-world mode |
| GADM province boundaries | gadm.org | bundled GeoJSON | **real, cached** | `server/services/geoBoundaries.ts` (province PIP, inside-Thailand verification) |
| MOPH HCODE registry | https://hcode.moph.go.th/api_documentation/ | **connection failed (000)** | unavailable without key | adapter `server/integrations/hcode.ts` (env `HCODE_API_KEY`/`MOPH_API_KEY`), pagination+retry+cache, drop-in `server/data/cache/hcode-manual.json`; matching `server/services/hcodeMatching.ts`; report at `GET /api/directory/matches` |
| MOPH Open Data | https://opendata.moph.go.th/ | **HTTP 403** (bot protection) | unavailable without key | `server/integrations/moph.ts` (env `MOPH_API_KEY`) |
| data.go.th (CKAN) — incl. `hospital` (bed capacity) and `drug-uc` (NHSO utilisation) | https://data.go.th/ | **HTTP 403** to sandbox | unavailable from sandbox; CSV drop-in supported | `server/integrations/nhso.ts` (`server/data/cache/drug-uc.csv`); bed-capacity dataset documented as historical when acquired |

## Medicine demand & procurement

| Source | URL | Access | Status | Integration |
|---|---|---|---|---|
| NHSO medicine utilisation (`drug-uc`) | data.go.th/en/dataset/drug-uc | 403 from sandbox | unavailable here; **national aggregate only — never applied to a single hospital's inventory** | `server/integrations/nhso.ts` parses CSV → `consumption` SupplyEvents, classification `historical` |
| DGA Government Spending EGP API (EGP-CONTRACT, EGP-CONTRACT-SUBMIT, EGP-DEPT, EGP-SUBDEPT, EGP-SUMMARYCONTRACT, EGP-WINNER) | https://govspendingdelta.data.go.th/doc-api → api-govspending.data.go.th; register at opend.data.go.th/register_api | doc portal 200; API 404 unauthenticated; registration page blocked to sandbox | unavailable without key | `server/integrations/govSpending.ts` (env `GOVSPEND_API_KEY`); contracts ingested as `procurement` events — **a contract is not a delivery or inventory**; quantities only when published |
| DMSIC / PHDB hospital inventory (INVC/INVS via HOSxP) | https://phdb.moph.go.th/ | **unreachable (000)**; requires institutional permission | unavailable; no endpoint invented | `server/integrations/dmsic.ts` adapter interface; registration via PHDB portal as a hospital/organisation (env `DMSIC_API_USER`/`DMSIC_API_PASS` placeholders only) |

## Environment, terrain, routing, airspace

| Source | URL | Access | Status | Integration |
|---|---|---|---|---|
| TMD weather | data.tmd.go.th | key-gated (`TMD_CLIENT_ID/SECRET`) | unavailable without credentials | `server/integrations/tmd.ts` |
| GISTDA flood | gistda.or.th API | key-gated (`GISTDA_API_KEY`) | unavailable without key | `server/integrations/gistda.ts` |
| Copernicus DEM (bundled extract) | dataspace.copernicus.eu | bundled Mae Hong Son grid | **real, cached** (112 KB) | `src/engine/terrain.ts`, `server/data/elevation-mae-hong-son.json` |
| OSRM public demo router | router.project-osrm.org | 200 OK (live) | **real, live**, budgeted (12 req, 9 s, 1 req/s) | `server/services/roadRouting.ts`; fallback haversine×1.7 labelled `haversine-estimate` |
| CAAT regulations / UAS portal | caat.or.th/laws-regulations/205308, uasportal.caat.or.th, anyregis.nbtc.go.th | **403/unreachable from sandbox** | recorded ruleset, `verifiedFromSource=false`, >25 kg → REVIEW REQUIRED | `src/engine/regulatory.ts` — informational only, never an authorisation |

## Aircraft manufacturer specifications (re-verified live 2026-11-28)

| Aircraft | Source | Verified live? | Notes |
|---|---|---|---|
| DJI FlyCart 30 | dji.com/flycart-30/specs | **yes (200)** | 30/40 kg payload, MTOM 95 kg, 16 km @30 kg, 8 km @40 kg, 28 km empty dual-battery, 12 m/s wind, battery 2× DB2000 = 3968.8 Wh published |
| DJI FlyCart 100 | dji.com/flycart-100/specs | **yes (200)** | corrected: 80/100 kg payload, MTOM 170 kg (150 kg in some jurisdictions), empty 55.2 kg, 12 km dual / 6 km single at 149.9 kg take-off, battery 2× DB2212 52 V 41 Ah; unloaded distance NOT published — not extrapolated |
| Wingcopter 198 | wingcopter.com/wingcopter-198 | **no (unreachable)** | values remain as recorded from the published spec sheet; flagged for re-verification |

## Simulation assumptions (explicitly NOT real data)

- All per-facility inventory, consumption, hub stock, replenishment lead times, and all
  tier-1/2/3 hub locations are **simulated** (`src/engine/demandModel.ts`,
  `server/services/distributionNetwork.ts`). GPO is a real organisation; its warehouse
  coordinates are unverified and marked hypothetical.
- Demand ranges, demand CV 0.4, lead time 6 h, safety z 1.65 are labelled assumptions.
- Drone energy model parameters not published by manufacturers (drag area, efficiency,
  charge time) are labelled assumptions in each profile.
- All aircraft in LIFELINE are **virtual**; no real aircraft is authorised or operated.
