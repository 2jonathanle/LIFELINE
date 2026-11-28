// Live MapLibre map of the simulated network. Renders purely from WorldState.
import { useEffect, useRef } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { LngLat, WorldState } from '../../engine/index.ts';
import { destinationPoint } from '../../engine/geo.ts';

const OSM_STYLE = {
  version: 8 as const,
  sources: {
    osm: {
      type: 'raster' as const,
      tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
      tileSize: 256,
      attribution: '© OpenStreetMap contributors',
    },
  },
  layers: [
    { id: 'background', type: 'background' as const, paint: { 'background-color': '#e9edf1' } },
    { id: 'osm', type: 'raster' as const, source: 'osm', paint: { 'raster-opacity': 0.85 } },
  ],
};

function circlePolygon(center: LngLat, radiusKm: number, points = 48): LngLat[] {
  const ring: LngLat[] = [];
  for (let i = 0; i < points; i++) {
    ring.push(destinationPoint(center, (360 / points) * i, radiusKm));
  }
  ring.push(ring[0]);
  return ring;
}

const empty = (type: string) => ({ type: 'FeatureCollection' as const, features: [] as never[], ...(type ? {} : {}) });

interface Props {
  state: WorldState;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  follow: boolean;
}

export default function MapView({ state, selectedId, onSelect, follow }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const sourcesRef = useRef<Record<string, maplibregl.GeoJSONSource>>({});
  const stateRef = useRef(state);
  stateRef.current = state;
  const followRef = useRef(follow);
  followRef.current = follow;

  // ---- map setup (once) ----
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const lons = [...state.hubs, ...state.hospitals].map((f) => f.coordinates[0]);
    const lats = [...state.hubs, ...state.hospitals].map((f) => f.coordinates[1]);
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: OSM_STYLE,
      center: [(Math.min(...lons) + Math.max(...lons)) / 2, (Math.min(...lats) + Math.max(...lats)) / 2],
      zoom: 8,
      attributionControl: { compact: true },
    });
    mapRef.current = map;

    map.on('load', () => {
      for (const id of ['storms', 'routes', 'hubs', 'facilities', 'drones']) {
        map.addSource(id, { type: 'geojson', data: empty('') });
      }
      sourcesRef.current = {
        storms: map.getSource('storms') as maplibregl.GeoJSONSource,
        routes: map.getSource('routes') as maplibregl.GeoJSONSource,
        hubs: map.getSource('hubs') as maplibregl.GeoJSONSource,
        facilities: map.getSource('facilities') as maplibregl.GeoJSONSource,
        drones: map.getSource('drones') as maplibregl.GeoJSONSource,
      };

      map.addLayer({
        id: 'storms-fill', type: 'fill', source: 'storms',
        paint: { 'fill-color': '#dc2626', 'fill-opacity': 0.15 },
      });
      map.addLayer({
        id: 'storms-line', type: 'line', source: 'storms',
        paint: { 'line-color': '#dc2626', 'line-width': 1.5, 'line-dasharray': [2, 2] },
      });
      map.addLayer({
        id: 'routes', type: 'line', source: 'routes',
        paint: {
          'line-width': 2.5,
          'line-color': ['match', ['get', 'kind'], 'emergency', '#dc2626', '#2563eb'],
          'line-dasharray': [1, 1.5],
        },
      });
      map.addLayer({
        id: 'hubs', type: 'circle', source: 'hubs',
        paint: {
          'circle-radius': 9, 'circle-color': '#0f172a',
          'circle-stroke-width': 2.5, 'circle-stroke-color': '#ffffff',
        },
      });
      map.addLayer({
        id: 'facilities', type: 'circle', source: 'facilities',
        paint: {
          'circle-radius': 8,
          'circle-color': ['interpolate', ['linear'], ['get', 'urgency'], 0, '#16a34a', 0.5, '#eab308', 1, '#dc2626'],
          'circle-stroke-width': 2, 'circle-stroke-color': '#ffffff',
        },
      });
      map.addLayer({
        id: 'drones', type: 'circle', source: 'drones',
        paint: {
          'circle-radius': 7, 'circle-color': '#059669',
          'circle-stroke-width': 2.5, 'circle-stroke-color': '#ffffff',
        },
      });
      for (const [id, src] of [['hub-labels', 'hubs'], ['facility-labels', 'facilities'], ['drone-labels', 'drones']] as const) {
        map.addLayer({
          id, type: 'symbol', source: src,
          layout: {
            'text-field': ['get', 'name'],
            'text-size': id === 'drone-labels' ? 10 : 11,
            'text-offset': [0, 1.4],
            'text-anchor': 'top',
          },
          paint: {
            'text-color': '#0f172a',
            'text-halo-color': '#ffffff',
            'text-halo-width': 1.5,
          },
        });
      }

      map.on('click', (e) => {
        const f = map.queryRenderedFeatures(e.point, { layers: ['facilities', 'hubs'] });
        if (f.length > 0) {
          const id = f[0].properties?.id as string;
          onSelect(id);
        } else {
          onSelect(null);
        }
      });
      map.on('mouseenter', ['facilities', 'hubs'], () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', ['facilities', 'hubs'], () => {
        map.getCanvas().style.cursor = '';
      });
    });

    return () => {
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- data updates every render ----
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;
    const s = sourcesRef.current;
    if (!s.drones) return;

    s.storms.setData({
      type: 'FeatureCollection',
      features: state.weather.storms.filter((x) => x.active).map((x) => ({
        type: 'Feature' as const,
        properties: { label: x.label },
        geometry: { type: 'Polygon' as const, coordinates: [circlePolygon(x.center, x.radiusKm)] },
      })),
    });

    const droneById = new Map(state.drones.map((d) => [d.id, d]));
    s.routes.setData({
      type: 'FeatureCollection',
      features: state.missions.filter((m) => m.status === 'active').map((m) => {
        const d = droneById.get(m.droneId);
        return {
          type: 'Feature' as const,
          properties: { kind: m.kind, id: m.id },
          geometry: { type: 'LineString' as const, coordinates: d ? [d.coordinates, ...m.route] : m.route },
        };
      }),
    });

    s.hubs.setData({
      type: 'FeatureCollection',
      features: state.hubs.map((h) => ({
        type: 'Feature' as const,
        properties: { id: h.id, name: h.name },
        geometry: { type: 'Point' as const, coordinates: h.coordinates },
      })),
    });

    s.facilities.setData({
      type: 'FeatureCollection',
      features: state.hospitals.map((h) => ({
        type: 'Feature' as const,
        properties: { id: h.id, name: h.name, urgency: h.urgency, selected: h.id === selectedId ? 1 : 0, road: h.roadAccess ? 'open' : 'CUT' },
        geometry: { type: 'Point' as const, coordinates: h.coordinates },
      })),
    });

    s.drones.setData({
      type: 'FeatureCollection',
      features: state.drones.map((d) => ({
        type: 'Feature' as const,
        properties: { id: d.id, name: d.name, status: d.status, battery: Math.round(d.battery) },
        geometry: { type: 'Point' as const, coordinates: d.coordinates },
      })),
    });

    if (followRef.current) {
      const active = state.missions.find((m) => m.status === 'active');
      if (active) {
        const d = droneById.get(active.droneId);
        if (d) map.jumpTo({ center: d.coordinates });
      }
    }
  }, [state, selectedId]);

  return <div ref={containerRef} className="h-full w-full" />;
}
