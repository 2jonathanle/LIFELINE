// DMSIC / PHDB hospital inventory adapter — INTERFACE ONLY.
//
// DMSIC (Drug and Medical Supply Information Center, MOPH) collects hospital
// inventory through INVC / INVS / BMS modules fed by HOSxP hospital systems.
// Portal: https://phdb.moph.go.th/ — access requires INSTITUTIONAL PERMISSION
// (hospital/organisation credentials); there is NO public open endpoint.
//
// Access status from this build environment (2026-11-28): phdb.moph.go.th is
// UNREACHABLE (connection failed). No endpoint is invented here and no access is
// claimed. When an authorised account exists, implement `fetchDmsicInventory`
// against the documented INVC/INVS services and set DMSIC credentials via env.
//
// Registration/contact process (as verifiable publicly): request access through
// the PHDB portal (phdb.moph.go.th) as a registered hospital/organisation, or
// contact DMSIC, Bureau of Drug and Medical Supply / MOPH. Exact API keys are
// issued per institution via DMSIC_API_USER / DMSIC_API_PASS (never committed).
import type { DataSourceMetadata, SupplyEvent } from '../../src/shared/types.ts';

export interface DmsicAdapter {
  fetchInventory(hcode: string): Promise<{ events: SupplyEvent[]; meta: DataSourceMetadata }>;
}

const UNAVAILABLE_META: DataSourceMetadata = {
  source: 'DMSIC / PHDB hospital inventory (INVC/INVS via HOSxP)',
  sourceUrl: 'https://phdb.moph.go.th/',
  status: 'unavailable',
  classification: 'unavailable',
  isSimulated: false,
  note:
    'Requires institutional permission (hospital credentials via the PHDB portal). No public endpoint exists; none is invented. ' +
    'Until authorised access is granted, all per-facility inventory in LIFELINE remains explicitly SIMULATED.',
};

/** Ready-to-implement adapter: returns the honest unavailable status until
 *  DMSIC credentials are configured and the real INVC/INVS integration is
 *  verified by the data owner. */
export const dmsicAdapter: DmsicAdapter = {
  async fetchInventory(_hcode: string) {
    if (!process.env.DMSIC_API_USER || !process.env.DMSIC_API_PASS) {
      return { events: [], meta: UNAVAILABLE_META };
    }
    // Credentials present but the endpoint is not publicly documented —
    // refuse to guess. Status stays 'unavailable' until the integration is
    // implemented against DMSIC-issued documentation.
    return {
      events: [],
      meta: { ...UNAVAILABLE_META, note: 'DMSIC credentials configured, but the INVC/INVS endpoint is not publicly documented — integration pending DMSIC-issued API documentation. No endpoint is guessed.' },
    };
  },
};
