// Weather constraints: wind affects ground speed and battery drain; active
// storm cells are no-fly zones that routes must avoid.
import type { LngLat, StormCell, WeatherState } from '../shared/types.ts';
import { haversineKm } from './geo.ts';

const toRad = (d: number): number => (d * Math.PI) / 180;

/** Headwind component (km/h) for a given travel heading. Positive = headwind. */
export function headwindKmh(headingDeg: number, w: WeatherState): number {
  if (w.windFromDeg === null) return 0; // direction unknown -> no fabricated wind effect
  const diff = ((headingDeg - w.windFromDeg + 540) % 360) - 180;
  return w.windKmh * Math.cos(toRad(diff));
}

/** Ground speed after wind; clamped to a plausible band for the airframe. */
export function groundSpeedKmh(cruiseKmh: number, headingDeg: number, w: WeatherState): number {
  const hw = headwindKmh(headingDeg, w);
  const eff = cruiseKmh - hw * 0.85;
  return Math.max(35, Math.min(cruiseKmh + 20, eff));
}

export function stormAt(p: LngLat, w: WeatherState): StormCell | null {
  for (const s of w.storms) {
    if (s.active && haversineKm(p, s.center) <= s.radiusKm) return s;
  }
  return null;
}
