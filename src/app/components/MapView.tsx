// Live MapLibre map: dark satellite base (reference video), operational layers
// (hubs, facilities, drones, routes, storms) and the nationwide OSM healthcare
// directory as a clustered layer. Renders purely from backend state.
import { useEffect, useRef } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { LngLat, WorldState } from '../../engine/index.ts';
import { destinationPoint } from '../../engine/geo.ts';

const SATELLITE_STYLE = {
  version: 8 as const,
  sources: {
    sat: {
      type: 'raster' as const,
      tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
      tileSize: 256,
      attribution: 'Imagery © Esri, Maxar, Earthstar Geographics · © OpenStreetMap contributors',
    },
    labels: {
      type: 'raster' as const,
      tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}'],
      tileSize: 256,
      attribution: '',
    },
  },
  layers: [
    { id: 'bg', type: 'background' as const, paint: { 'background-color': '#0b0e13' } },
    { id: 'sat', type: 'raster' as const, source: 'sat', paint: { 'raster-opacity': 0.9, 'raster-brightness-min': 0.25, 'raster-saturation': -0.35 } },
    { id: 'labels', type: 'raster' as const, source: 'labels', paint: { 'raster-opacity': 0.55 } },
  ],
};

function circlePolygon(center: LngLat, radiusKm: number, points = 48): LngLat[] {
  const ring: LngLat[] = [];
  for (let i = 0; i < points; i++) ring.push(destinationPoint(center, (360 / points) * i, radiusKm));
  ring.push(ring[0]);
  return ring;
}

const empty = () => ({ type: 'FeatureCollection' as const, features: [] as never[] });

interface Props {
  state: WorldState;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  follow: boolean;
  showDirectory: boolean;
  showUnnamed: boolean;
  focusProvince: { name: string; capital: [number, number] } | null;
  onMapReady?: (map: maplibregl.Map) => void;
}

interface DirFacility {
  id: string; name: string; coordinates?: [number, number]; category: string; layer: string;
}

export default function MapView({ state, selectedId, onSelect, follow, showDirectory, showUnnamed, focusProvince, onMapReady }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const sourcesRef = useRef<Record<string, maplibregl.GeoJSONSource>>({});
  const stateRef = useRef(state);
  stateRef.current = state;
  const followRef = useRef(follow);
  followRef.current = follow;
  const showDirRef = useRef(showDirectory);
  showDirRef.current = showDirectory;
  const showUnnamedRef = useRef(showUnnamed);
  showUnnamedRef.current = showUnnamed;

  // ---- map setup (once) ----
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: SATELLITE_STYLE,
      center: [98.6, 18.8],
      zoom: 8.2,
      pitch: 35,
      attributionControl: { compact: true },
    });
    mapRef.current = map;
    onMapReady?.(map);

    map.on('load', () => {
      for (const id of ['storms', 'routes', 'rings', 'hubs', 'facilities', 'drones', 'directory']) {
        map.addSource(id, id === 'directory'
          ? { type: 'geojson', data: empty(), cluster: true, clusterMaxZoom: 11, clusterRadius: 45 }
          : { type: 'geojson', data: empty() });
      }
      sourcesRef.current = Object.fromEntries(
        ['storms', 'routes', 'rings', 'hubs', 'facilities', 'drones', 'directory'].map((id) => [id, map.getSource(id) as maplibregl.GeoJSONSource]),
      );

      map.addLayer({ id: 'storms-fill', type: 'fill', source: 'storms', paint: { 'fill-color': '#ef4444', 'fill-opacity': 0.14 } });
      map.addLayer({ id: 'storms-line', type: 'line', source: 'storms', paint: { 'line-color': '#ef4444', 'line-width': 1.5, 'line-dasharray': [2, 2] } });
      map.addLayer({ id: 'routes', type: 'line', source: 'routes', paint: { 'line-width': 2, 'line-color': ['match', ['get', 'kind'], 'emergency', '#f97316', '#22d3ee'], 'line-dasharray': [1, 1.2] } });
      // radar-style tracking rings around selected/active drones
      map.addLayer({ id: 'rings', type: 'circle', source: 'rings', paint: { 'circle-radius': 26, 'circle-color': 'rgba(34,211,238,0)', 'circle-stroke-width': 1.5, 'circle-stroke-color': '#22d3ee', 'circle-stroke-opacity': 0.8 } });
      // national directory clusters
      map.addLayer({ id: 'dir-clusters', type: 'circle', source: 'directory', filter: ['has', 'point_count'], paint: { 'circle-color': '#0891b2', 'circle-radius': ['step', ['get', 'point_count'], 12, 50, 15, 200, 18], 'circle-opacity': 0.85, 'circle-stroke-width': 1.5, 'circle-stroke-color': '#67e8f9' } });
      map.addLayer({ id: 'dir-count', type: 'symbol', source: 'directory', filter: ['has', 'point_count'], layout: { 'text-field': ['get', 'point_count_abbreviated'], 'text-size': 11, 'text-allow-overlap': true }, paint: { 'text-color': '#e0f2fe' } });
      map.addLayer({ id: 'dir-points', type: 'circle', source: 'directory', filter: ['!', ['has', 'point_count']], paint: { 'circle-radius': 4, 'circle-color': ['match', ['get', 'layer'], 'unverified', '#64748b', '#22d3ee'], 'circle-opacity': 0.9, 'circle-stroke-width': 1, 'circle-stroke-color': '#0b0e13' } });
      map.addLayer({ id: 'hubs', type: 'circle', source: 'hubs', paint: { 'circle-radius': 9, 'circle-color': '#f97316', 'circle-stroke-width': 2.5, 'circle-stroke-color': '#0b0e13' } });
      map.addLayer({ id: 'facilities', type: 'circle', source: 'facilities', paint: { 'circle-radius': 8, 'circle-color': ['interpolate', ['linear'], ['get', 'urgency'], 0, '#10b981', 0.5, '#f59e0b', 1, '#ef4444'], 'circle-stroke-width': 2, 'circle-stroke-color': '#0b0e13' } });
      map.addLayer({ id: 'drones', type: 'circle', source: 'drones', paint: { 'circle-radius': 7, 'circle-color': '#10b981', 'circle-stroke-width': 2.5, 'circle-stroke-color': '#ecfdf5' } });
      for (const [id, src] of [['hub-labels', 'hubs'], ['facility-labels', 'facilities'], ['drone-labels', 'drones']] as const) {
        map.addLayer({
          id, type: 'symbol', source: src,
          layout: { 'text-field': ['get', 'name'], 'text-size': 10, 'text-offset': [0, 1.5], 'text-anchor': 'top', 'text-optional': true },
          paint: { 'text-color': '#e2e8f0', 'text-halo-color': '#0b0e13', 'text-halo-width': 2 },
        });
      }
      // directory popup
      map.on('click', 'dir-points', (e) => {
        const f = e.features?.[0];
        if (!f) return;
        const p = f.properties as DirFacility;
        const c = (f.geometry as { coordinates: number[] }).coordinates;
        new maplibregl.Popup({ closeButton: false })
          .setLngLat([c[0], c[1]])
          .setHTML(`<div style="font-size:12px;color:#e2e8f0"><b>${p.name === '(unnamed)' ? 'Unnamed OSM facility' : p.name}</b><br/>${p.category} · ${p.layer} layer<br/><span style="color:#64748b">${p.id} · OSM</span></div>`)
          .addTo(map);
      });
      map.on('click', 'dir-clusters', (e) => {
        const f = e.features?.[0];
        if (!f) return;
        const src = map.getSource('directory') as maplibregl.GeoJSONSource;
        Promise.resolve(src.getClusterExpansionZoom(f.properties!.cluster_id as number)).then((zoom) => {
          map.easeTo({ center: (f.geometry as { coordinates: number[] }).coordinates as LngLat, zoom: Math.min(zoom, 14) });
        }).catch(() => {});
      });
      map.on('mouseenter', ['dir-points', 'dir-clusters'], () => { map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', ['dir-points', 'dir-clusters'], () => { map.getCanvas().style.cursor = ''; });

      map.on('click', (e) => {
        const f = map.queryRenderedFeatures(e.point, { layers: ['facilities', 'hubs', 'drones'] });
        if (f.length > 0) onSelect(f[0].properties?.id as string);
        else onSelect(null);
      });
      map.on('mouseenter', ['facilities', 'hubs', 'drones'], () => { map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', ['facilities', 'hubs', 'drones'], () => { map.getCanvas().style.cursor = ''; });
    });

    return () => { map.remove(); mapRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- directory layer: fetch once (all pages), refresh on toggle ----
  useEffect(() => {
    if (!showDirectory) return;
    let alive = true;
    const load = async () => {
      const layer = showUnnamed ? 'all' : 'verified';
      const feats: unknown[] = [];
      for (let page = 0; page < 40; page++) {
        const r = await fetch(`/api/directory/facilities?layer=${layer}&includeSuspectedDuplicates=true&page=${page}&pageSize=500`);
        if (!r.ok) break;
        const d = await r.json();
        for (const f of d.items as DirFacility[]) {
          if (f.coordinates) feats.push({ type: 'Feature', properties: { id: f.id, name: f.name, category: f.category, layer: f.layer }, geometry: { type: 'Point', coordinates: f.coordinates } });
        }
        if (d.items.length < 500) break;
      }
      if (!alive) return;
      const map = mapRef.current;
      if (map && sourcesRef.current.directory) {
        sourcesRef.current.directory.setData({ type: 'FeatureCollection', features: feats as never[] });
      }
    };
    void load();
    return () => { alive = false; };
  }, [showDirectory, showUnnamed]);

  // ---- province focus ----
  useEffect(() => {
    if (focusProvince && mapRef.current) {
      mapRef.current.flyTo({ center: focusProvince.capital, zoom: 8.5, duration: 1200 });
    }
  }, [focusProvince]);

  // ---- operational data updates every render ----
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

    const selectedDrones = new Set([...state.missions.filter((m) => m.status === 'active').map((m) => m.droneId), ...(selectedId ? [selectedId] : [])]);
    s.rings.setData({
      type: 'FeatureCollection',
      features: state.drones.filter((d) => selectedDrones.has(d.id)).map((d) => ({
        type: 'Feature' as const,
        properties: { id: d.id },
        geometry: { type: 'Point' as const, coordinates: d.coordinates },
      })),
    });

    s.hubs.setData({
      type: 'FeatureCollection',
      features: state.hubs.map((h) => ({
        type: 'Feature' as const,
        properties: { id: h.id, name: h.name.replace(' (hypothetical)', '') },
        geometry: { type: 'Point' as const, coordinates: h.coordinates },
      })),
    });

    s.facilities.setData({
      type: 'FeatureCollection',
      features: state.hospitals.map((h) => ({
        type: 'Feature' as const,
        properties: { id: h.id, name: h.name, urgency: h.urgency, road: h.roadAccess ? 'open' : 'CUT' },
        geometry: { type: 'Point' as const, coordinates: h.coordinates },
      })),
    });

    s.drones.setData({
      type: 'FeatureCollection',
      features: state.drones.map((d) => ({
        type: 'Feature' as const,
        properties: { id: d.id, name: `${d.name} · ${d.battery.toFixed(0)}%`, status: d.status },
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

  // directory layer visibility
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;
    const vis = showDirectory ? 'visible' : 'none';
    for (const l of ['dir-clusters', 'dir-count', 'dir-points']) {
      if (map.getLayer(l)) map.setLayoutProperty(l, 'visibility', vis);
    }
  }, [showDirectory]);

  return <div ref={containerRef} className="h-full w-full" />;
}
