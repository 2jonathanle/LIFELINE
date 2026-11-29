// "AI analyst": turns every engine decision into a human-readable explanation.
// Deterministic by default (works offline, demo-safe). polishWithLLM() can
// optionally rephrase a headline through the Anthropic API if a key is set;
// without a key it returns the text unchanged.
import type {
  DecisionExplanation,
  Drone,
  Hospital,
  Hub,
  Mission,
  StormCell,
} from '../shared/types.ts';
import { CATALOG, hoursUntilStockout } from './inventory.ts';
import type { Feasibility } from './dispatch.ts';

let counter = 0;
/** Reset the explanation-id counter. The engine calls this on construction so
 *  explanation ids are reproducible per engine instance (seeded replays match). */
export function resetAnalystCounter(n = 0): void {
  counter = n;
}
function expl(atMin: number, headline: string, bullets: string[]): DecisionExplanation {
  counter += 1;
  return { id: `X${counter}`, atMin, headline, bullets };
}

const fmtMin = (m: number): string => `${Math.floor(m / 60)}h ${Math.round(m % 60)}m`;

export function explainDispatch(
  atMin: number,
  mission: Mission,
  drone: Drone,
  hub: Hub,
  hospital: Hospital,
  f: Feasibility,
  windKmh: number,
  activeStormCount: number,
  alternativesConsidered: number,
  firstRejection: string | null,
): DecisionExplanation {
  const itemDesc = Object.entries(mission.supplies)
    .map(([k, v]) => `${v} x ${CATALOG[k as keyof typeof CATALOG].label}`)
    .join(', ');
  const bullets = [
    `Request: ${itemDesc} for ${hospital.name} (${mission.kind}, severity-driven priority ${mission.priority}/100).`,
    `${drone.name} selected from ${hub.name}: ETA ${f.etaMin.toFixed(0)} min over ${f.outboundKm.toFixed(0)} km.`,
    `Feasibility: payload OK, round trip ${f.roundTripKm.toFixed(0)} km vs ${drone.range} km range, battery needed ${f.batteryNeededPct.toFixed(0)}% (incl. 20% reserve) vs ${drone.battery.toFixed(0)}% available.`,
    `Weather: wind ${windKmh} km/h factored into ground speed and battery drain; planned route avoids ${activeStormCount} active storm cell(s).`,
  ];
  if (alternativesConsidered > 0) {
    bullets.push(
      alternativesConsidered === 1
        ? `1 alternative drone/hub was evaluated and rejected${firstRejection ? `: ${firstRejection}` : ''}.`
        : `${alternativesConsidered} alternative drones/hubs were evaluated; fastest feasible option chosen${firstRejection ? ` (e.g. rejected: ${firstRejection})` : ''}.`,
    );
  }
  return expl(
    atMin,
    `Dispatch ${drone.name} from ${hub.name} to ${hospital.name} — ETA ${f.etaMin.toFixed(0)} min`,
    bullets,
  );
}

export function explainShortage(
  atMin: number,
  hospital: Hospital,
  itemLabel: string,
  hoursLeft: number,
  horizonH: number,
): DecisionExplanation {
  return expl(
    atMin,
    `Predicted shortage: ${itemLabel} at ${hospital.name} in ${hoursLeft.toFixed(1)}h`,
    [
      `Consumption model projects stockout in ${hoursLeft.toFixed(1)}h, inside the ${horizonH}h planning horizon.`,
      `Proactively reserving a resupply mission before the facility runs out — no emergency call needed.`,
    ],
  );
}

export function explainReroute(
  atMin: number,
  mission: Mission,
  storm: StormCell,
  newEtaMin: number,
): DecisionExplanation {
  return expl(
    atMin,
    `Rerouting ${mission.id} around ${storm.label}`,
    [
      `Flight path intersects active storm cell (radius ${storm.radiusKm} km, wind ${storm.windKmh} km/h) — no-fly.`,
      `Route re-planned around the cell; new ETA ${newEtaMin.toFixed(0)} min. Battery and reserve re-validated.`,
    ],
  );
}

export function explainDelivered(
  atMin: number,
  mission: Mission,
  hospital: Hospital,
  roadMin: number | null,
  timeSavedMin: number | null,
  flightMin: number,
): DecisionExplanation {
  const bullets = [
    `Delivered to ${hospital.name} after ${fmtMin(flightMin)} of flight (mission ${mission.id}).`,
    roadMin === null
      ? `Road access is cut off — the drone was the only viable route.`
      : `Road transport would have taken ${fmtMin(roadMin)}; drone saved ${timeSavedMin !== null ? fmtMin(timeSavedMin) : 'n/a'}.`,
  ];
  return expl(atMin, `Delivered to ${hospital.name}${timeSavedMin !== null ? ` — ${fmtMin(timeSavedMin)} saved vs road` : ' — road unavailable'}`, bullets);
}

export function explainDiversion(
  atMin: number,
  aborted: Mission,
  drone: Drone,
  reason: string,
): DecisionExplanation {
  return expl(
    atMin,
    `Diverting ${drone.name}: mission ${aborted.id} preempted`,
    [
      reason,
      `Mission ${aborted.id} (priority ${aborted.priority}) aborted; ${drone.name} returns to base and is re-tasked to the higher-priority emergency.`,
      `Undelivered payload is returned to the origin hub inventory on landing.`,
    ],
  );
}

export function explainEmergency(
  atMin: number,
  hospital: Hospital,
  itemLabel: string,
  units: number,
  severity: number,
  note: string,
  currentStock: { units: number; consumptionPerHour: number } | null,
): DecisionExplanation {
  const hoursLeft = currentStock ? hoursUntilStockout(currentStock.units, currentStock.consumptionPerHour) : Infinity;
  return expl(
    atMin,
    `EMERGENCY at ${hospital.name}: ${units} x ${itemLabel} (severity ${severity}/5)`,
    [
      note,
      currentStock
        ? `Current stock ${currentStock.units.toFixed(1)} units, burn ${currentStock.consumptionPerHour}/h -> ${hoursLeft === Infinity ? 'no projected stockout' : `${hoursLeft.toFixed(1)}h until stockout`}.`
        : 'Item not tracked at this facility.',
      `Triage engine is re-prioritising the whole network to serve this first.`,
    ],
  );
}

/**
 * Optional LLM polish. Uses ANTHROPIC_API_KEY if present; otherwise (and on
 * any error) returns the deterministic text unchanged. Never blocks the sim.
 */
export async function polishWithLLM(text: string): Promise<string> {
  try {
    const key =
      typeof process !== 'undefined' && process.env ? process.env.ANTHROPIC_API_KEY : undefined;
    if (!key) return text;
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-5',
        max_tokens: 120,
        messages: [
          {
            role: 'user',
            content: `Rewrite this logistics decision headline in one punchy operator-facing sentence (max 20 words): ${text}`,
          },
        ],
      }),
    });
    if (!res.ok) return text;
    const data = (await res.json()) as { content?: { text?: string }[] };
    return data.content?.[0]?.text ?? text;
  } catch {
    return text;
  }
}
