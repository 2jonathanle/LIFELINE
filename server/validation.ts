// Pure request-body validators for the scenario/emergency endpoints.
// Exported and unit-tested; the routes stay thin.
import { CATALOG } from '../src/engine/inventory.ts';
import type { ItemId } from '../src/shared/types.ts';

export const ITEM_IDS = Object.keys(CATALOG) as ItemId[];

export interface EmergencyBody {
  hospitalId: string;
  item: ItemId;
  units: number;
  severity: 1 | 2 | 3 | 4 | 5;
  note?: string;
}

/** Validate a /api/scenarios/emergency body. Returns a typed value or an error string. */
export function validateEmergency(body: unknown): { ok: true; value: EmergencyBody } | { ok: false; error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const { hospitalId, item, units, severity } = b;
  if (typeof hospitalId !== 'string' || !hospitalId.trim()) return { ok: false, error: 'hospitalId is required (non-empty string)' };
  if (typeof item !== 'string' || !ITEM_IDS.includes(item as ItemId)) {
    return { ok: false, error: `item must be one of ${ITEM_IDS.join(', ')}` };
  }
  const u = Number(units);
  if (!Number.isFinite(u) || !Number.isInteger(u) || u <= 0 || u > 1000) {
    return { ok: false, error: 'units must be a positive integer (<= 1000)' };
  }
  const s = Number(severity);
  if (!Number.isInteger(s) || s < 1 || s > 5) return { ok: false, error: 'severity must be an integer in 1..5' };
  return {
    ok: true,
    value: { hospitalId: hospitalId.trim(), item: item as ItemId, units: u, severity: s as 1 | 2 | 3 | 4 | 5, note: typeof b.note === 'string' ? b.note : undefined },
  };
}
