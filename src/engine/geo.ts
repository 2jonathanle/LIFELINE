// Geographic primitives (great-circle math). Dependency-free replacement for
// the Turf.js calls we need (distance / bearing / along); API-compatible enough
// that swapping in Turf later is trivial.
import type { LngLat, StormCell } from '../shared/types.ts';

const EARTH_R_KM = 6371.0;
const toRad = (d: number): number => (d * Math.PI) / 180;
const toDeg = (r: number): number => (r * 180) / Math.PI;

export function haversineKm(a: LngLat, b: LngLat): number {
  const dLat = toRad(b[1] - a[1]);
  const dLng = toRad(b[0] - a[0]);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_R_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bearingDeg(a: LngLat, b: LngLat): number {
  const dLng = toRad(b[0] - a[0]);
  const y = Math.sin(dLng) * Math.cos(toRad(b[1]));
  const x =
    Math.cos(toRad(a[1])) * Math.sin(toRad(b[1])) -
    Math.sin(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.cos(dLng);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

export function destinationPoint(from: LngLat, bearing: number, distKm: number): LngLat {
  const d = distKm / EARTH_R_KM;
  const brng = toRad(bearing);
  const lat1 = toRad(from[1]);
  const lng1 = toRad(from[0]);
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brng),
  );
  const lng2 =
    lng1 +
    Math.atan2(
      Math.sin(brng) * Math.sin(d) * Math.cos(lat1),
      Math.cos(d) - Math.sin(lat1) * Math.sin(lat2),
    );
  return [((toDeg(lng2) + 540) % 360) - 180, toDeg(lat2)];
}

export function pathDistanceKm(path: LngLat[]): number {
  let s = 0;
  for (let i = 0; i < path.length - 1; i++) s += haversineKm(path[i], path[i + 1]);
  return s;
}

export interface AlongPath {
  point: LngLat;
  headingDeg: number;
  legIndex: number;
  remainingKm: number;
  done: boolean;
}

/** Interpolate a position `distKm` along a polyline (linear within each leg). */
export function alongPath(path: LngLat[], distKm: number): AlongPath {
  const total = pathDistanceKm(path);
  let remaining = distKm;
  for (let i = 0; i < path.length - 1; i++) {
    const leg = haversineKm(path[i], path[i + 1]);
    if (remaining <= leg || i === path.length - 2) {
      const f = leg === 0 ? 0 : Math.min(1, remaining / leg);
      const point: LngLat = [
        path[i][0] + (path[i + 1][0] - path[i][0]) * f,
        path[i][1] + (path[i + 1][1] - path[i][1]) * f,
      ];
      return {
        point,
        headingDeg: bearingDeg(path[i], path[i + 1]),
        legIndex: i,
        remainingKm: Math.max(0, total - distKm),
        done: distKm >= total - 1e-9,
      };
    }
    remaining -= leg;
  }
  const last = path[path.length - 1];
  return {
    point: last,
    headingDeg: 0,
    legIndex: Math.max(0, path.length - 2),
    remainingKm: 0,
    done: true,
  };
}

/** Local equirectangular projection (km) around an origin — fine at this scale. */
function toLocalKm(origin: LngLat, p: LngLat): [number, number] {
  return [
    (p[0] - origin[0]) * 111.32 * Math.cos(toRad(origin[1])),
    (p[1] - origin[1]) * 110.574,
  ];
}

export function segmentIntersectsCircle(
  a: LngLat,
  b: LngLat,
  center: LngLat,
  radiusKm: number,
): boolean {
  const [bx, by] = toLocalKm(a, b);
  const [cx, cy] = toLocalKm(a, center);
  const dx = bx;
  const dy = by;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : (cx * dx + cy * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(t * dx - cx, t * dy - cy) <= radiusKm;
}

export function pathHitsStorm(path: LngLat[], storm: StormCell): boolean {
  if (!storm.active) return false;
  for (let i = 0; i < path.length - 1; i++) {
    // a segment starting inside the cell is an exit leg, not an intrusion
    if (haversineKm(path[i], storm.center) <= storm.radiusKm) continue;
    if (segmentIntersectsCircle(path[i], path[i + 1], storm.center, storm.radiusKm)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Point-in-polygon (for real flood polygons from GISTDA etc.)
// ---------------------------------------------------------------------------

/** Ray-casting point-in-ring. ring: [[lng,lat],...]; point: [lng,lat]. */
export function pointInRing(point: LngLat, ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > point[1] !== yj > point[1] &&
        point[0] < ((xj - xi) * (point[1] - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

export function pointInPolygon(point: LngLat, polygon: [number, number][][]): boolean {
  if (polygon.length === 0) return false;
  if (!pointInRing(point, polygon[0])) return false;
  for (let i = 1; i < polygon.length; i++) if (pointInRing(point, polygon[i])) return false; // hole
  return true;
}

/** Segment-segment intersection (2D cross products). */
export function segmentsIntersect(
  p1: LngLat, p2: LngLat, p3: LngLat, p4: LngLat,
): boolean {
  const d = (a: LngLat, b: LngLat, c: LngLat) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const d1 = d(p3, p4, p1);
  const d2 = d(p3, p4, p2);
  const d3 = d(p1, p2, p3);
  const d4 = d(p1, p2, p4);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** Does segment a->b cross the polygon boundary or lie inside it? */
export function segmentIntersectsPolygon(a: LngLat, b: LngLat, polygon: [number, number][][]): boolean {
  const outer = polygon[0];
  if (!outer) return false;
  if (pointInRing(a, outer) || pointInRing(b, outer)) return true;
  for (let i = 0; i < outer.length - 1; i++) {
    if (segmentsIntersect(a, b, outer[i], outer[i + 1])) return true;
  }
  return false;
}

/** Length (km) of the parts of a polyline inside any of the given polygons. */
export function polylineIntersectionKm(
  path: LngLat[],
  polygon: [number, number][][],
): number {
  let km = 0;
  for (let i = 0; i < path.length - 1; i++) {
    if (segmentIntersectsPolygon(path[i], path[i + 1], polygon)) {
      km += haversineKm(path[i], path[i + 1]);
    }
  }
  return km;
}

/**
 * Plan a route from -> to that avoids every active storm (with margin).
 * Greedy perpendicular detour around the blocking cell, re-checked each pass.
 */
export function planRoute(from: LngLat, to: LngLat, storms: StormCell[], marginKm = 4): LngLat[] {
  const active = storms.filter((s) => s.active);
  const path: LngLat[] = [from, to];
  // if we start inside a storm, first exit it along the radial direction
  for (const st of active) {
    if (haversineKm(from, st.center) < st.radiusKm + marginKm) {
      path.splice(1, 0, destinationPoint(st.center, bearingDeg(st.center, from), st.radiusKm + marginKm));
      break;
    }
  }
  for (let iter = 0; iter < 8; iter++) {
    let blocker: StormCell | null = null;
    let segIndex = -1;
    for (const st of active) {
      for (let i = 0; i < path.length - 1; i++) {
        // a segment that starts inside the cell is the exit leg — not a blocker
        if (haversineKm(path[i], st.center) <= st.radiusKm) continue;
        if (segmentIntersectsCircle(path[i], path[i + 1], st.center, st.radiusKm + marginKm)) {
          blocker = st;
          segIndex = i;
          break;
        }
      }
      if (blocker) break;
    }
    if (!blocker || segIndex < 0) return path;
    const a = path[segIndex];
    const b = path[segIndex + 1];
    const base = bearingDeg(a, b);
    let best: LngLat | null = null;
    let bestLen = Infinity;
    for (const side of [1, -1]) {
      const wp = destinationPoint(blocker.center, base + 90 * side, blocker.radiusKm + marginKm);
      const len = haversineKm(a, wp) + haversineKm(wp, b);
      if (len < bestLen) {
        bestLen = len;
        best = wp;
      }
    }
    path.splice(segIndex + 1, 0, best as LngLat);
  }
  return path;
}
