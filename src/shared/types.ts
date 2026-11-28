// ============================================================================
// LIFELINE shared contract.
// Person 1 (visualisation) renders this data. Person 2 (intelligence) generates
// and updates it. Do not change these shapes without telling both sides.
// All data is SIMULATED for the hackathon demo.
// ============================================================================

/** [longitude, latitude] — GeoJSON order. */
export type LngLat = [number, number];

export type ItemId =
  | 'blood_o_neg'
  | 'blood_o_pos'
  | 'antivenom'
  | 'insulin'
  | 'oxytocin'
  | 'iv_fluids'
  | 'tourniquet'
  | 'morphine';

/** item -> units carried on a mission */
export type SupplyMap = Partial<Record<ItemId, number>>;

export interface CatalogItem {
  id: ItemId;
  label: string;
  unitWeightKg: number;
  criticality: 1 | 2 | 3; // 3 = life-threatening without it
}

export interface StockLevel {
  units: number; // on-hand units
  consumptionPerHour: number; // average burn rate at this facility (0 for hubs)
  reorderPoint: number; // predictive dispatch threshold in units
}

export type FacilityKind = 'hospital' | 'clinic';

export interface Hospital {
  id: string;
  name: string;
  coordinates: LngLat;
  kind: FacilityKind;
  inventory: Record<ItemId, StockLevel>;
  /** 0..1, derived every tick from predicted stockouts */
  urgency: number;
  /**
   * false ONLY on confirmed inaccessibility (authoritative closure evidence).
   * A facility merely inside a flood polygon keeps roadAccess=true but is
   * flagged floodExposed, and roads intersecting flood polygons are marked
   * potentially-affected — not closed.
   */
  roadAccess: boolean;
  /** facility point inside a real flood polygon (exposure, not closure) */
  floodExposed?: boolean;
  /** per-hub road impact classification with evidence */
  roadStatusByHub?: Record<string, RoadImpact>;
  province?: string;
  /** distance to nearest other hospital in the directory (km) — isolation signal */
  isolationKm?: number;
  /**
   * Real road minutes from each hub (OSRM routing over the real road network),
   * when available. Falls back to a haversine-based estimate otherwise.
   */
  roadMinutesByHub?: Record<string, number>;
  roadEstimateSource?: 'osrm-live' | 'haversine-estimate';
  /** where this facility record came from (real dataset vs illustrative) */
  provenance?: DataSourceMetadata;
}

/** Drone distribution centre. */
export interface Hub {
  id: string;
  name: string;
  coordinates: LngLat;
  /** stock available for dispatch (not consumed locally) */
  inventory: Record<ItemId, StockLevel>;
  /** true for hypothetical hubs (not a real facility) */
  hypothetical?: boolean;
  provenance?: DataSourceMetadata;
}

export type DroneStatus = 'idle' | 'charging' | 'outbound' | 'returning' | 'held';

/** Vertical flight phase of a simulated drone (visual + energy model). */
export type FlightPhase = 'idle' | 'takeoff' | 'climb' | 'cruise' | 'descent' | 'landing' | 'hover' | 'charging';

/** A route waypoint with optional 3D/terrain fields (2D map uses coord only). */
export interface FlightWaypoint {
  coord: LngLat;
  groundM: number | null; // terrain elevation (null = no coverage)
  altMslM: number | null; // aircraft altitude above sea level
  aglM: number | null; // altitude above ground
  phase: FlightPhase;
}

export interface Drone {
  id: string;
  name: string;
  homeHubId: string;
  coordinates: LngLat;
  battery: number; // 0..100 percent
  payload: number; // max payload in kg
  range: number; // max range in km on a full battery at nominal load
  cruiseSpeedKmh: number;
  status: DroneStatus;
  currentMissionId: string | null;
  // --- aircraft profile / telemetry (virtual aircraft, real-world reference profile) ---
  profileId?: string; // id in AIRCRAFT_PROFILES (src/shared/droneProfiles.ts)
  profileLabel?: string; // e.g. 'DJI FlyCart 30 (reference profile) — virtual aircraft'
  altitudeMslM?: number;
  aglM?: number;
  phase?: FlightPhase;
  energyWh?: number; // remaining battery energy
  energyCapacityWh?: number;
  payloadKg?: number; // current load
  speedKmh?: number;
}

export type MissionStatus = 'active' | 'delivered' | 'aborted';

export interface Mission {
  id: string;
  droneId: string;
  hospitalId: string;
  originHubId: string;
  supplies: SupplyMap;
  /** current planned path (re-planned on weather reroute); starts at drone position */
  route: LngLat[];
  routeDistanceKm: number;
  etaMinutes: number; // live estimate from the drone's current position
  status: MissionStatus;
  priority: number; // triage score 0..100
  kind: 'emergency' | 'predictive';
  note: string;
  createdAtMin: number;
  deliveredAtMin: number | null;
  // --- terrain-aware 3D flight profile + energy budget (simulation) ---
  flightProfile?: FlightWaypoint[];
  energyBudgetWh?: number;
  airspaceStatus?: string;
}

export interface StormCell {
  id: string;
  label: string;
  center: LngLat;
  radiusKm: number;
  windKmh: number;
  active: boolean;
}

/** Road impact classification with preserved evidence. */
export interface RoadImpact {
  status: 'clear' | 'potentially-affected' | 'confirmed-closed' | 'unknown';
  /** geographic + provenance evidence for the classification */
  evidence: string[];
  source?: string;
  retrievedAt?: string;
}

/** Official weather warning (e.g. TMD) — can hold missions in the affected province. */
export interface WeatherWarning {
  source: string;
  province: string;
  severity: 'low' | 'medium' | 'high';
  text: string;
  observedAt?: string;
  isSimulated: boolean;
}

export interface WeatherState {
  windKmh: number;
  /** meteorological: direction the wind blows FROM, degrees. null = not measured (never fabricated) */
  windFromDeg: number | null;
  storms: StormCell[];
  warnings: WeatherWarning[];
}

export interface DecisionExplanation {
  id: string;
  atMin: number;
  headline: string;
  bullets: string[];
}

export interface NetworkStats {
  missionsDispatched: number;
  deliveriesCompleted: number;
  predictiveDispatches: number;
  totalTimeSavedMin: number; // vs road transport, where road exists
}

/** Operating mode — same engines, different data inputs. Always Thailand. */
export type OperatingMode = 'demo' | 'real-world';

// ---------------------------------------------------------------------------
// Nationwide healthcare directory (real records, independent of the sim region)
// ---------------------------------------------------------------------------

export type FacilityCategory = 'hospital' | 'clinic' | 'doctors' | 'health-centre' | 'other';

/** How we know a coordinate is inside Thailand (authoritative boundary > bbox). */
export type CoordVerification = 'verified-inside-thailand' | 'suspected-outside-thailand' | 'missing' | 'unverified';

/** How the province assignment was derived — never present estimates as verified. */
export type ProvinceSource = 'osm-addr-tag' | 'boundary-point-in-polygon' | 'nearest-capital-estimated';

/**
 * Public directory layer vs. data-quality layer. Unnamed / unverifiable records
 * are retained in the 'unverified' layer and excluded from the default directory
 * and from headline hospital statistics.
 */
export type DirectoryLayer = 'verified' | 'unverified';

export interface NationalFacility {
  id: string; // preserved source id (e.g. osm_node_123); merged records keep all refs in osmRefs
  osmType?: string;
  osmId?: string;
  osmRefs?: string[]; // all OSM objects merged into this record (when merged by HCODE)
  name: string; // '(unnamed)' when the source has no name
  named: boolean;
  nameTh?: string;
  nameEn?: string;
  coordinates?: LngLat;
  coordsStatus: CoordVerification;
  category: FacilityCategory;
  categorySource: string; // which source tag drove the classification
  ownership: 'public' | 'private' | 'unknown';
  operator?: string;
  province: string;
  provinceSource: ProvinceSource;
  district?: string;
  beds?: number;
  hcode?: string; // official MOPH HCODE when the source provides one
  status: 'registered' | 'unknown';
  suspectedDuplicateOf?: string; // id of the likely primary record (flagged, NOT auto-merged)
  layer: DirectoryLayer;
  source: string;
  retrievedAt: string;
}

export interface DirectoryStats {
  totalMappedRecords: number; // every mapped OSM record, incl. unverified layer
  directoryRecords: number; // default public-facing directory (named, verified in-country)
  unverifiedRecords: number; // data-quality layer: unnamed and/or suspected-outside
  hospitals: number;
  clinics: number;
  doctors: number;
  healthCentres: number;
  otherFacilities: number;
  hcodeIdentified: number; // records carrying an official HCODE
  namedFacilities: number;
  unnamedFacilities: number;
  publicFacilities: number;
  privateFacilities: number;
  unknownOwnership: number;
  verifiedCoordinates: number;
  suspectedOutsideCoordinates: number;
  missingCoordinates: number;
  suspectedDuplicates: number; // flagged for review, kept in the data
  duplicatesRemoved: number; // actually merged (same official HCODE)
  byProvince: Record<string, number>;
  provincesCovered: number;
  sources: DataSourceMetadata[];
  coverageNote: string; // honest statement that OSM is not a national census
  benchmarkNote: string; // MOPH 2024 benchmark, not a live count
}

/** Provenance/freshness for every dataset layer. */
export interface DataSourceMetadata {
  source: string;
  sourceUrl?: string;
  retrievedAt?: string;
  observedAt?: string;
  status: 'live' | 'cached' | 'stale' | 'simulated' | 'unavailable';
  isSimulated: boolean;
  note?: string;
}

export interface WorldState {
  timeMin: number; // simulated minutes since network start
  mode: OperatingMode;
  /** selected operational pilot region (province) — directory stays nationwide */
  region: string;
  dataSources: DataSourceMetadata[];
  hospitals: Hospital[];
  hubs: Hub[];
  drones: Drone[];
  missions: Mission[];
  weather: WeatherState;
  explanations: DecisionExplanation[]; // ring buffer of AI-analyst decisions
  stats: NetworkStats;
}

// ---------------------------------------------------------------------------
// Events emitted by the engine every tick / on scenario triggers. Person 1
// subscribes to these for notification panels and the live log.
// ---------------------------------------------------------------------------

export type EngineEvent =
  | {
      type: 'emergency_declared';
      atMin: number;
      hospitalId: string;
      item: ItemId;
      units: number;
      severity: 1 | 2 | 3 | 4 | 5;
      note: string;
    }
  | { type: 'road_closed'; atMin: number; hospitalId: string; cause: string }
  | { type: 'storm_activated'; atMin: number; stormId: string }
  | {
      type: 'shortage_predicted';
      atMin: number;
      hospitalId: string;
      item: ItemId;
      hoursLeft: number;
      horizonH: number;
    }
  | {
      type: 'mission_dispatched';
      atMin: number;
      mission: Mission;
      explanation: DecisionExplanation;
    }
  | {
      type: 'reroute';
      atMin: number;
      missionId: string;
      stormId: string;
      explanation: DecisionExplanation;
    }
  | {
      type: 'mission_diverted';
      atMin: number;
      abortedMissionId: string;
      reason: string;
      explanation: DecisionExplanation;
    }
  | { type: 'mission_aborted'; atMin: number; missionId: string; reason: string }
  | { type: 'mission_held'; atMin: number; hospitalId: string; reason: string; severity: string }
  | {
      type: 'delivered';
      atMin: number;
      mission: Mission;
      roadMinutes: number | null;
      timeSavedMin: number | null;
      explanation: DecisionExplanation;
    }
  | { type: 'drone_returned'; atMin: number; droneId: string };
