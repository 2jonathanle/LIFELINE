// Blood compatibility (PRBC ABO/RhD matrix) + allocation tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BLOOD_TYPES, donorCompatibleWith, compatibleDonors, allocateCompatibleBlood, compatibleBloodUnitsAtHubs, itemToBloodType,
} from '../src/engine/blood.ts';
import type { Hub, ItemId } from '../src/shared/types.ts';

const MATRIX: Record<string, string[]> = {
  'O-': ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'],
  'O+': ['O+', 'A+', 'B+', 'AB+'],
  'A-': ['A-', 'A+', 'AB-', 'AB+'],
  'A+': ['A+', 'AB+'],
  'B-': ['B-', 'B+', 'AB-', 'AB+'],
  'B+': ['B+', 'AB+'],
  'AB-': ['AB-', 'AB+'],
  'AB+': ['AB+'],
};

test('blood: full 8-type PRBC donor→recipient matrix', () => {
  assert.equal(BLOOD_TYPES.length, 8);
  for (const [donor, recipients] of Object.entries(MATRIX)) {
    for (const r of BLOOD_TYPES) {
      assert.equal(
        donorCompatibleWith(donor as never, r),
        recipients.includes(r),
        `${donor} → ${r}`,
      );
    }
    // recipient-side lookup: donors able to serve r are exactly those whose row contains r
    for (const r of BLOOD_TYPES) {
      const expected = (Object.keys(MATRIX) as (keyof typeof MATRIX)[]).filter((d) => MATRIX[d].includes(r));
      assert.deepEqual([...compatibleDonors(r)].sort(), [...expected].sort(), `donors for ${r}`);
    }
  }
});

test('blood: O+ serves O+, A+, B+, AB+ (not O−/A−/B−/AB−); AB+ only AB+', () => {
  assert.ok(donorCompatibleWith('O+', 'O+'));
  assert.ok(donorCompatibleWith('O+', 'A+'));
  assert.ok(donorCompatibleWith('O+', 'B+'));
  assert.ok(donorCompatibleWith('O+', 'AB+'));
  assert.ok(!donorCompatibleWith('O+', 'O-'));
  assert.ok(!donorCompatibleWith('O+', 'A-'));
  assert.deepEqual(compatibleDonors('O-'), ['O-']); // only O− can serve O−
  assert.equal(compatibleDonors('AB+').length, 8); // AB+ is the universal recipient
  assert.ok(!donorCompatibleWith('AB+', 'O+')); // AB+ donor only serves AB+
  assert.ok(donorCompatibleWith('AB+', 'AB+'));
});

test('blood: product type is explicit — non-PRBC throws instead of silently assuming', () => {
  assert.throws(() => donorCompatibleWith('O-', 'O+', 'plasma' as never));
});

test('blood: item mapping — only O−/O+ stocked items map to types', () => {
  assert.equal(itemToBloodType('blood_o_neg'), 'O-');
  assert.equal(itemToBloodType('blood_o_pos'), 'O+');
  assert.equal(itemToBloodType('insulin'), null);
});

const hubWith = (bneg: number, bpos: number): Pick<Hub, 'inventory'> => ({
  inventory: {
    blood_o_neg: { units: bneg, consumptionPerHour: 0, reorderPoint: 1, reservedUnits: 0 },
    blood_o_pos: { units: bpos, consumptionPerHour: 0, reorderPoint: 1, reservedUnits: 0 },
  } as Record<ItemId, never> as Hub['inventory'],
});

test('blood: allocation prefers least-universal compatible donor and never exceeds stock', () => {
  const hubs = [hubWith(6, 10)];
  // A+ recipient: compatible donors O+, A+ (A+ not stocked) → uses O+ first
  const alloc = allocateCompatibleBlood(hubs, 'A+', 8);
  assert.deepEqual(alloc, { blood_o_pos: 8 });
  // O- recipient: only O- is compatible
  const alloc2 = allocateCompatibleBlood(hubs, 'O-', 4);
  assert.deepEqual(alloc2, { blood_o_neg: 4 });
  // request beyond stock: capped at available, incompatible stock untouched
  const alloc3 = allocateCompatibleBlood(hubs, 'AB+', 100);
  assert.deepEqual(alloc3, { blood_o_pos: 10, blood_o_neg: 6 }); // AB+ can take both; O+ first
  assert.equal(compatibleBloodUnitsAtHubs(hubs, 'O-'), 6);
});

test('blood: reservations are respected — reserved units cannot be allocated twice', () => {
  const hubs = [{
    inventory: {
      blood_o_neg: { units: 5, consumptionPerHour: 0, reorderPoint: 1, reservedUnits: 4 },
    } as Hub['inventory'],
  }];
  const alloc = allocateCompatibleBlood(hubs, 'A-', 5); // only 1 unreserved O−
  assert.deepEqual(alloc, { blood_o_neg: 1 });
});

test('blood: zero compatible stock → empty allocation (shortage, not fabrication)', () => {
  const hubs = [hubWith(0, 0)];
  assert.deepEqual(allocateCompatibleBlood(hubs, 'B+', 3), {});
});
