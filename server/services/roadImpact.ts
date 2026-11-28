// Road-impact classification: distinguishes
//   1. facility exposed to flooding (point in flood polygon)
//   2. roads POTENTIALLY affected (road geometry intersects a flood polygon)
//   3. CONFIRMED closure (authoritative closure evidence only)
// Road geometries come from real OSM routing (OSRM route geometry).
import type { Hospital, Hub, LngLat, RoadImpact } from '../../src/shared/types.ts';
import {
  haversineKm,
  pathDistanceKm,
  pointInPolygon,
  polylineIntersectionKm,
  segmentIntersectsPolygon,
} from '../../src/engine/geo.ts';
import type { FloodArea } from './floodAreas.ts';

const OSRM = 'https://router.project-osrm.org/route/v1/driving';
const geomCache = new Map<string, LngLat[] | null>();

/** Decode an OSRM polyline (precision 5) into [lng,lat][]. */
export function decodePolyline(encoded: string): LngLat[] {
  const coords: LngLat[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let byte: number;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;
    shift = 0;
    result = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lng += result & 1 ? ~(result >> 1) : result >> 1;
    coords.push([lng / 1e5, lat / 1e5]);
  }
  return coords;
}

/** Real OSM road geometry for hub->facility via OSRM (full overview). */
export async function fetchRouteGeometry(from: LngLat, to: LngLat, timeoutMs: number): Promise<LngLat[] | null> {
  const key = `${from[0].toFixed(4)},${from[1].toFixed(4)}>${to[0].toFixed(4)},${to[1].toFixed(4)}`;
  if (geomCache.has(key)) return geomCache.get(key)!;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(
      `${OSRM}/${from[0]},${from[1]};${to[0]},${to[1]}?overview=full&geometries=polyline`,
      { headers: { 'user-agent': 'LIFELINE-hackathon-demo/1.0' }, signal: ctrl.signal },
    );
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const d = (await r.json()) as { code: string; routes?: { geometry?: string }[] };
    if (d.code !== 'Ok' || !d.routes?.[0]?.geometry) throw new Error(d.code);
    const coords = decodePolyline(d.routes[0].geometry!);
    geomCache.set(key, coords);
    return coords;
  } catch {
    geomCache.set(key, null);
    return null;
  } finally {
    clearTimeout(t);
  }
}

/**
 * Pure classification of one road (hub->facility geometry) against flood
 * polygons and authoritative closure areas.
 */
export function classifyRoute(
  routeCoords: LngLat[] | null,
  floodAreas: FloodArea[],
  closureAreas: FloodArea[],
  opts: { source?: string; retrievedAt?: string } = {},
): RoadImpact {
  const evidence: string[] = [];
  if (opts.source) evidence.push(`source: ${opts.source}${opts.retrievedAt ? ` (retrieved ${opts.retrievedAt})` : ''}`);
  if (!routeCoords || routeCoords.length < 2) {
    return { status: 'unknown', evidence: [...evidence, 'road geometry unavailable (router unreachable)'] };
  }
  evidence.push(`road geometry: ${routeCoords.length} OSM waypoints, ${pathDistanceKm(routeCoords).toFixed(1)} km`);
  // 3. confirmed closure — authoritative closure areas only
  for (const c of closureAreas) {
    const hit =
      (c.polygon && routeCoords.some((p, i) => i < routeCoords.length - 1 && segmentIntersectsPolygon(p, routeCoords[i + 1], c.polygon!))) ||
      (c.point && c.radiusKm && routeCoords.some((p) => haversineKm(p, c.point!) <= c.radiusKm!));
    if (hit) {
      evidence.push(`intersects authoritative closure area "${c.label}"`);
      return { status: 'confirmed-closed', evidence, source: opts.source, retrievedAt: opts.retrievedAt };
    }
  }
  // 2. potentially affected — flood polygon without closure confirmation
  for (const f of floodAreas) {
    if (!f.polygon) continue;
    const km = polylineIntersectionKm(routeCoords, f.polygon);
    if (km > 0) {
      evidence.push(`${km.toFixed(1)} km of road inside flood area "${f.label}" — NOT a confirmed closure`);
      return { status: 'potentially-affected', evidence, source: opts.source, retrievedAt: opts.retrievedAt };
    }
  }
  return { status: 'clear', evidence: [...evidence, 'no intersection with flood or closure areas'], source: opts.source, retrievedAt: opts.retrievedAt };
}

/** Is the facility itself inside a flood polygon? (exposure only) */
export function facilityFloodExposed(point: LngLat, floodAreas: FloodArea[]): boolean {
  return floodAreas.some((a) => a.polygon && pointInPolygon(point, a.polygon));
}

/**
 * Full per-facility analysis: exposure + per-hub road classification.
 * roadAccess is set false ONLY on confirmed closure evidence.
 */
export async function analyzeFacility(
  facility: Hospital,
  hubs: Hub[],
  floodAreas: FloodArea[],
  closureAreas: FloodArea[],
  opts: { source?: string; retrievedAt?: string; fetchTimeoutMs?: number } = {},
): Promise<void> {
  facility.floodExposed = facilityFloodExposed(facility.coordinates, floodAreas);
  facility.roadStatusByHub = {};
  let confirmed = false;
  for (const hub of hubs) {
    const geom = await fetchRouteGeometry(hub.coordinates, facility.coordinates, opts.fetchTimeoutMs ?? 8000);
    const impact = classifyRoute(geom, floodAreas, closureAreas, opts);
    facility.roadStatusByHub[hub.id] = impact;
    if (impact.status === 'confirmed-closed') confirmed = true;
  }
  // confirmed closure on the facility's own access (closure area contains the facility)
  const closureAtFacility = closureAreas.some(
    (c) => c.polygon && pointInPolygon(facility.coordinates, c.polygon),
  );
  if (confirmed || closureAtFacility) facility.roadAccess = false;
}
