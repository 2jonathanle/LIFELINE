// Single source of truth for external-feed timeouts.
// server/index.ts sets process.env.FETCH_TIMEOUT_MS ??= '6000' at boot; every
// integration reads through this helper so the default lives in exactly one place.
export const DEFAULT_FETCH_TIMEOUT_MS = 6000;

export function fetchTimeoutMs(): number {
  const v = Number(process.env.FETCH_TIMEOUT_MS);
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_FETCH_TIMEOUT_MS;
}
