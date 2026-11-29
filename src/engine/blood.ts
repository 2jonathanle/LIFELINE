// Blood compatibility model — PACKED RED BLOOD CELLS (PRBC), ABO/RhD only.
//
// QUALIFICATIONS (must stay attached to any use of this model):
//  - Simplified ABO/RhD red-cell compatibility only. NOT a clinical transfusion
//    recommendation: no antibody screening, crossmatching or protocol logic.
//  - Does NOT apply to plasma, platelets or whole blood (those follow different
//    rules — plasma is essentially the reverse). Product type must be explicit.
//  - If the product type is unknown, do NOT silently assume red-cell rules.
//
// LIFELINE stocks two donor items in the sim catalog: blood_o_neg (donor O−)
// and blood_o_pos (donor O+). Requests specify a RECIPIENT ABO/RhD type.
import type { ItemId, SupplyMap, Hub } from '../shared/types.ts';

export type BloodType = 'O-' | 'O+' | 'A-' | 'A+' | 'B-' | 'B+' | 'AB-' | 'AB+';
export const BLOOD_TYPES: BloodType[] = ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'];

export type BloodProduct = 'PRBC'; // packed red blood cells — the only modelled product

/** Donor → compatible PRBC recipient types (standard ABO/RhD matrix). */
const PRBC_MATRIX: Record<BloodType, BloodType[]> = {
  'O-': ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'],
  'O+': ['O+', 'A+', 'B+', 'AB+'],
  'A-': ['A-', 'A+', 'AB-', 'AB+'],
  'A+': ['A+', 'AB+'],
  'B-': ['B-', 'B+', 'AB-', 'AB+'],
  'B+': ['B+', 'AB+'],
  'AB-': ['AB-', 'AB+'],
  'AB+': ['AB+'],
};

export function isBloodType(s: string): s is BloodType {
  return (BLOOD_TYPES as string[]).includes(s);
}

/** Can donor red cells go to this recipient? (PRBC only.) */
export function donorCompatibleWith(donor: BloodType, recipient: BloodType, product: BloodProduct = 'PRBC'): boolean {
  if (product !== 'PRBC') throw new Error(`compatibility model only defined for PRBC, got ${product}`);
  return PRBC_MATRIX[donor].includes(recipient);
}

/** All donor types whose PRBC can serve this recipient. */
export function compatibleDonors(recipient: BloodType, product: BloodProduct = 'PRBC'): BloodType[] {
  if (product !== 'PRBC') throw new Error(`compatibility model only defined for PRBC, got ${product}`);
  return BLOOD_TYPES.filter((d) => PRBC_MATRIX[d].includes(recipient));
}

/** Recipient types a donor's PRBC can serve (row of the matrix). */
export function donorRecipients(donor: BloodType, product: BloodProduct = 'PRBC'): BloodType[] {
  if (product !== 'PRBC') throw new Error(`compatibility model only defined for PRBC, got ${product}`);
  return PRBC_MATRIX[donor];
}

/** Map a stocked donor ItemId to its blood type. */
export function itemToBloodType(item: ItemId): BloodType | null {
  if (item === 'blood_o_neg') return 'O-';
  if (item === 'blood_o_pos') return 'O+';
  return null;
}

/** Compatible on-hand PRBC units across hubs for a recipient type. */
export function compatibleBloodUnitsAtHubs(hubs: Pick<Hub, 'inventory'>[], recipient: BloodType): number {
  let total = 0;
  for (const donor of compatibleDonors(recipient)) {
    const item = donor === 'O-' ? 'blood_o_neg' : donor === 'O+' ? 'blood_o_pos' : null;
    if (!item) continue; // A/B/AB donor types are not stocked in the sim catalog
    for (const hub of hubs) total += Math.max(0, hub.inventory[item]?.units ?? 0);
  }
  return total;
}

/**
 * Allocate up to `units` of PRBC for a recipient from actual hub stock.
 * Prefers the LEAST universal compatible donor first (conserve O−).
 * Returns a SupplyMap over stocked items; never allocates incompatible or
 * non-existent stock; reservations are respected via available units.
 */
export function allocateCompatibleBlood(
  hubs: Pick<Hub, 'inventory'>[],
  recipient: BloodType,
  units: number,
): SupplyMap {
  const donors = compatibleDonors(recipient)
    .filter((d) => d === 'O-' || d === 'O+') // only stocked types exist in the catalog
    .sort((a, b) => donorRecipients(a).length - donorRecipients(b).length); // least universal donor first (conserve O−)
  const out: SupplyMap = {};
  let remaining = units;
  for (const donor of donors) {
    if (remaining <= 0) break;
    const item: ItemId = donor === 'O-' ? 'blood_o_neg' : 'blood_o_pos';
    const available = hubs.reduce((a, h) => a + Math.max(0, (h.inventory[item]?.units ?? 0) - (h.inventory[item]?.reservedUnits ?? 0)), 0);
    const take = Math.min(remaining, available);
    if (take > 0) {
      out[item] = (out[item] ?? 0) + take;
      remaining -= take;
    }
  }
  return out;
}
