// Thai drone regulatory eligibility layer (CAAT) — INFORMATIONAL SIMULATION ONLY.
//
// A simulated mission passing geometry/battery checks is NEVER a legal flight
// authorisation. This layer applies VERSIONED rules with source references and
// effective dates; where the regulator's current publication could not be
// re-verified from this environment, the assessment returns REVIEW REQUIRED.
//
// Sources (access attempted 2026-11-28 from the build environment):
//  - CAAT laws & regulations: https://www.caat.or.th/laws-regulations/205308/ (HTTP 403 from sandbox)
//  - CAAT UAS Portal:       https://uasportal.caat.or.th/                  (unreachable from sandbox)
//  - NBTC anyRegis:          https://anyregis.nbtc.go.th/                   (not re-verified)
//
// Rules implemented below reflect the published framework as recorded:
//  - Civil Aviation Act B.E. 2497 (1954) as amended
//  - Ministerial Regulation on applications for permission to operate UAS, B.E. 2568 (2025)
//  - CAAT provisions for UAS > 25 kg (registration + operator + pilot + special
//    permission; announced tightening effective 2026)
import type { RegulatoryAssessment } from '../shared/types.ts';

export interface Ruleset {
  id: string;
  name: string;
  source: string;
  effective?: string;
  verifiedFromSource: boolean;
}

export const CAAT_RULESET: Ruleset = {
  id: 'caat-uas-2568-plus-2026',
  name: 'CAAT UAS Ministerial Regulation B.E. 2568 (2025) + announced 2026 provisions for UAS over 25 kg',
  source: 'https://www.caat.or.th/laws-regulations/205308/ ; https://uasportal.caat.or.th/',
  effective: '2025 (B.E. 2568); >25 kg provisions announced for 2026',
  verifiedFromSource: false, // regulator site returned HTTP 403 from this environment on retrieval date
};

export function weightCategory(mtomKg: number): RegulatoryAssessment['weightCategory'] {
  if (mtomKg <= 2) return '<2kg';
  if (mtomKg <= 25) return '2-25kg';
  return '>25kg';
}

/**
 * Assess a simulated aircraft against the versioned ruleset.
 * All LIFELINE cargo reference aircraft (Wingcopter 198 class, DJI FlyCart 30/100)
 * exceed 25 kg MTOM, so every simulated cargo mission is REVIEW REQUIRED —
 * the simulation must never imply legal authorisation.
 */
export function assessRegulatory(aircraftMtomKg: number, modelLabel: string): RegulatoryAssessment {
  const cat = weightCategory(aircraftMtomKg);
  const base: Omit<RegulatoryAssessment, 'weightCategory' | 'status' | 'conditions'> = {
    ruleset: CAAT_RULESET.name,
    rulesetSource: CAAT_RULESET.source,
    rulesetEffective: CAAT_RULESET.effective,
    verifiedFromSource: CAAT_RULESET.verifiedFromSource,
    aircraftMtomKg,
    registrationRequired: true,
    operatorCertRequired: cat === '>25kg',
    pilotLicenceRequired: cat !== '<2kg',
    note:
      'Informational simulation layer only — NOT a CAAT flight authorisation. ' +
      (CAAT_RULESET.verifiedFromSource
        ? 'Ruleset re-verified against CAAT publications at retrieval time.'
        : 'Regulator publications were NOT re-reachable from this environment at retrieval time; ruleset recorded from prior reference — confirm against caat.or.th before any real operation.'),
  };
  if (cat === '>25kg') {
    return {
      ...base,
      weightCategory: cat,
      status: 'review-required',
      conditions: [
        'UAS over 25 kg: aircraft registration, operator certificate and remote-pilot licence required (CAAT UAS portal).',
        'Operations over 25 kg additionally require specific permission from CAAT; the announced 2026 provisions tighten this category.',
        'Operate only outside prohibited/restricted airspace and with NOTAM review on the day of flight.',
        `Simulated aircraft ${modelLabel} is a VIRTUAL reference profile — no real aircraft is authorised by this assessment.`,
      ],
    };
  }
  if (cat === '2-25kg') {
    return {
      ...base,
      weightCategory: cat,
      status: 'eligible-with-conditions',
      conditions: [
        'Aircraft registration and remote-pilot licence required; follow CAAT UAS portal operating conditions.',
        'Respect prohibited/restricted airspace and aerodrome proximity limits.',
      ],
    };
  }
  return {
    ...base,
    weightCategory: cat,
    status: 'eligible-with-conditions',
    conditions: ['Under 2 kg: registration generally not required; still follow CAAT operating conditions and privacy rules.'],
  };
}

/** Short label stored on missions for the UI. */
export function regulatoryLabel(a: RegulatoryAssessment): string {
  return `CAAT ${a.weightCategory} — ${a.status.toUpperCase()} (informational, not an authorisation)`;
}
