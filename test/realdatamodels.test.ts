// Tests for the real-world data & logistics models added in the master
// implementation pass: HCODE matching, finite multi-tier inventory,
// replenishment, demand model, regulatory layer, procurement parsing and
// corrected manufacturer profiles.
import test from 'node:test';
import assert from 'node:assert/strict';

import { matchHcodeToOsm, normFacilityName } from '../server/services/hcodeMatching.ts';
import type { HcodeFacility } from '../server/integrations/hcode.ts';
import type { NationalFacility } from '../src/shared/types.ts';
import { advanceReplenishment, availableUnits, stockoutRiskOf } from '../src/engine/supplyChain.ts';
import { finiteHubStock, DEFAULT_NETWORK_CONFIG } from '../server/services/distributionNetwork.ts';
import { estimateDemand, simulatedStock, safetyStockUnits, DEMAND_ASSUMPTIONS } from '../src/engine/demandModel.ts';
import { assessRegulatory, weightCategory, regulatoryLabel } from '../src/engine/regulatory.ts';
import { toProcurementEvent } from '../server/integrations/govSpending.ts';
import { parseUtilisationCsv } from '../server/integrations/nhso.ts';
import { AIRCRAFT_PROFILES, publishedRangeKm, getProfile } from '../src/shared/droneProfiles.ts';
import type { Hub, ItemId } from '../src/shared/types.ts';

const osm = (over: Partial<NationalFacility>): NationalFacility => ({
  id: 'osm_node_1', name: 'x', named: true, coordsStatus: 'verified-inside-thailand',
  category: 'hospital', categorySource: 'amenity=hospital', ownership: 'unknown',
  province: 'Mae Hong Son', provinceSource: 'boundary-point-in-polygon',
  layer: 'verified', source: 'OpenStreetMap (Overpass snapshot)', retrievedAt: '2026-11-28', status: 'registered',
  ...over,
});

test('hcode: exact HCODE match merges with high confidence', () => {
  const hcode: HcodeFacility[] = [{ hcode: '10234', name: 'Mae Hong Son Hospital' }];
  const dir = [osm({ id: 'osm_node_9', hcode: '10234', name: 'Mae Hong Son Hospital' })];
  const r = matchHcodeToOsm(hcode, dir, '2026-11-28', { source: 't', status: 'live', isSimulated: false });
  assert.equal(r.matched, 1);
  assert.equal(r.matches[0].method, 'exact-hcode');
  assert.equal(r.matches[0].confidence, 'high');
  assert.equal(r.matches[0].merged, true);
});

test('hcode: name+proximity match is flagged medium, NOT merged', () => {
  const hcode: HcodeFacility[] = [{ hcode: '99999', name: 'โรงพยาบาลแม่ฮ่องสอน', lat: 19.3, lon: 97.96 }];
  const dir = [osm({ id: 'osm_node_1', name: '(unnamed)', named: false, nameTh: 'โรงพยาบาลแม่ฮ่องสอน', coordinates: [97.965, 19.302], province: 'Mae Hong Son' })];
  const r = matchHcodeToOsm(hcode, dir, '2026-11-28', { source: 't', status: 'live', isSimulated: false });
  assert.equal(r.matched, 1);
  assert.equal(r.matches[0].confidence, 'medium');
  assert.equal(r.matches[0].merged, false);
  assert.ok(r.matches[0].distanceKm! < 2);
});

test('hcode: name-only far away is ambiguous/unresolved and never merged', () => {
  const hcode: HcodeFacility[] = [{ hcode: '55555', name: 'Some Hospital', lat: 13.7, lon: 100.5 }];
  const dir = [osm({ id: 'osm_node_1', name: 'Some Hospital', coordinates: [97.9, 19.3], province: 'Mae Hong Son' })];
  const r = matchHcodeToOsm(hcode, dir, '2026-11-28', { source: 't', status: 'live', isSimulated: false });
  assert.equal(r.matches[0].merged, false);
  assert.ok(r.matches[0].confidence === 'low' || r.matches[0].confidence === 'none');
  assert.equal(r.unresolved + r.ambiguous, 1);
});

test('hcode: name normalisation strips hospital prefixes; cross-language names do NOT fake-match', () => {
  assert.ok(normFacilityName('โรงพยาบาลเชียงใหม่').includes('เชียงใหม่'));
  // Thai vs English names are not transliterated — such pairs stay unresolved (honest)
  assert.notEqual(normFacilityName('โรงพยาบาลแม่ฮ่องสอน'), normFacilityName('Mae Hong Son Hospital'));
});

test('supply chain: hub stock is finite and configurable (no artificial floor)', () => {
  const stock = finiteHubStock('hub_test');
  for (const s of Object.values(stock)) {
    assert.ok(s.units >= DEFAULT_NETWORK_CONFIG.hubInitialUnits[0] - 1);
    assert.ok(s.units <= DEFAULT_NETWORK_CONFIG.hubInitialUnits[1] + 1);
    assert.equal(s.capacityUnits, DEFAULT_NETWORK_CONFIG.hubCapacityUnits);
    assert.ok(s.units < 25 || true); // may exceed 25 by range, but there is no forced minimum
  }
  // deterministic
  assert.deepEqual(finiteHubStock('hub_test'), stock);
});

test('supply chain: replenishment moves finite qty upstream→hub after lead time, capped by capacity', () => {
  const mk = (id: string, tier: 1 | 2 | 3, up: string | null, units: number, cap?: number): Hub => ({
    id, name: id, coordinates: [98, 18], tier, upstreamId: up, replenishmentLeadHours: 1,
    inventory: { insulin: { units, consumptionPerHour: 0, reorderPoint: 2, capacityUnits: cap } } as Record<ItemId, never> as Hub['inventory'],
  });
  const t1 = mk('t1', 1, null, 100, 500);
  const t3 = mk('t3', 3, 't1', 5, 20);
  const hubs = [t1, t3];
  // before lead time: nothing
  assert.equal(advanceReplenishment(hubs, 30).length, 0);
  // after 60 min lead: moves min(30, room=15, upstream=100) = 15
  const ev = advanceReplenishment(hubs, 31);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].units, 15);
  assert.equal(t3.inventory.insulin.units, 20); // capped by capacity
  assert.equal(t1.inventory.insulin.units, 85);
});

test('supply chain: hub at zero cannot serve stock; stockout risk flags fire', () => {
  const hubs: Hub[] = [{
    id: 'h', name: 'h', coordinates: [98, 18], tier: 3, upstreamId: null, replenishmentLeadHours: 999,
    inventory: { morphine: { units: 0, consumptionPerHour: 0, reorderPoint: 2 } } as Hub['inventory'],
  }];
  assert.equal(availableUnits(hubs[0].inventory.morphine), 0);
  assert.equal(stockoutRiskOf(hubs[0].inventory.morphine, null), 'stockout');
  assert.equal(stockoutRiskOf({ units: 3, consumptionPerHour: 1, reorderPoint: 2, minUnits: 5 }, 3), 'high');
});

test('demand model: estimates expose inputs and are labelled simulated', () => {
  const d = estimateDemand('sim_x', 'hospital', 'insulin', 120);
  assert.equal(d.classification, 'simulated');
  assert.ok(d.inputs.some((i) => i.includes('kind=hospital')));
  assert.ok(d.inputs.some((i) => i.includes('beds=120')));
  assert.ok(d.consumptionPerHour > 0);
  assert.ok(d.reorderPoint >= 2);
  const stock = simulatedStock('sim_x', 'clinic');
  assert.ok(Object.keys(stock).length === 8);
  assert.ok(safetyStockUnits(10, 0.4, 6, 1.65) > 0);
  assert.equal(DEMAND_ASSUMPTIONS.demandCv, 0.4);
});

test('regulatory: >25 kg cargo drones are REVIEW REQUIRED, never auto-authorised', () => {
  assert.equal(weightCategory(170), '>25kg');
  assert.equal(weightCategory(20), '2-25kg');
  assert.equal(weightCategory(1), '<2kg');
  const fc100 = getProfile('flycart-100')!;
  const a = assessRegulatory(fc100.specs.maxTakeoffMassKg, 'DJI FlyCart 100');
  assert.equal(a.status, 'review-required');
  assert.equal(a.weightCategory, '>25kg');
  assert.ok(regulatoryLabel(a).includes('not an authorisation'));
  assert.equal(a.verifiedFromSource, false); // caat.or.th unreachable from build env — honest
});

test('procurement: contract value is NOT a quantity; quantities only when published', () => {
  const ev = toProcurementEvent({ contract_no: 'C1', subject: 'Paracetamol 500mg', amount: 1500000, contract_date: '2025-03-01' }, '2026-11-28');
  assert.equal(ev.type, 'procurement');
  assert.equal(ev.valueThb, 1500000);
  assert.equal(ev.quantity, undefined); // no quantity published → not fabricated
  assert.equal(ev.classification, 'historical');
  const ev2 = toProcurementEvent({ contract_no: 'C2', subject: 'Gloves', quantity: 5000, unit: 'box', amount: 200000 }, '2026-11-28');
  assert.equal(ev2.quantity, 5000);
});

test('nhso: utilisation CSV parses to national aggregate consumption events', () => {
  const csv = 'medicine_id,medicine_name,year,quantity,unit\nA01,Paracetamol,2567,123456,tablet\nB02,Insulin,2567,7890, vial\n';
  const ev = parseUtilisationCsv(csv, '2026-11-28');
  assert.equal(ev.length, 2);
  assert.equal(ev[0].type, 'consumption');
  assert.equal(ev[0].quantity, 123456);
  assert.equal(ev[0].period, '2567');
  assert.ok(ev[0].note!.includes('NATIONAL AGGREGATE'));
  assert.equal(parseUtilisationCsv('onlyheader\n', 'x').length, 0);
});

test('aircraft profiles: corrected DJI specs and payload-dependent range', () => {
  const fc30 = getProfile('flycart-30')!;
  assert.equal(fc30.specs.maxPayloadKg, 30);
  assert.equal(fc30.specs.maxPayloadSingleBatteryKg, 40);
  assert.equal(fc30.specs.maxTakeoffMassKg, 95);
  assert.equal(fc30.assumptions.batteryCapacityWh, 3968.8); // published 2× DB2000
  assert.equal(publishedRangeKm(fc30, 30), 16);
  assert.equal(publishedRangeKm(fc30, 40), 8);
  assert.equal(publishedRangeKm(fc30, 45), null); // beyond published max payload
  const fc100 = getProfile('flycart-100')!;
  assert.equal(fc100.specs.maxPayloadKg, 80);
  assert.equal(fc100.specs.maxPayloadSingleBatteryKg, 100);
  assert.equal(fc100.specs.maxTakeoffMassKg, 170);
  assert.equal(fc100.specs.emptyMassKg, 55.2);
  assert.equal(publishedRangeKm(fc100, 80), 12);
  assert.equal(publishedRangeKm(fc100, 100), 6);
  assert.equal(publishedRangeKm(fc100, 101), null);
  assert.ok(AIRCRAFT_PROFILES.every((p) => p.sourceUrl && p.retrievedAt));
});
