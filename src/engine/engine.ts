// ============================================================================
// LogisticsEngine — Person 2's deliverable.
// Owns the WorldState and advances the simulation. Person 1's UI calls
// getState() every frame and subscribes to events; the demo drives it via
// tick() + triggerEmergency()/triggerFlood()/activateStorm().
// ============================================================================
import type {
  DecisionExplanation,
  Drone,
  EngineEvent,
  Hospital,
  Hub,
  ItemId,
  LngLat,
  Mission,
  SupplyMap,
  WorldState,
} from '../shared/types.ts';
import { createInitialWorld } from '../shared/region.ts';
import { alongPath, haversineKm, pathDistanceKm, planRoute, pathHitsStorm, bearingDeg } from './geo.ts';
import { buildFlightProfile } from './flightPlanner.ts';
import { sampleElevation, getElevationGridSync } from './terrain.ts';
import { energyFor, type WindVector } from './energyModel.ts';
import { getProfile } from '../shared/droneProfiles.ts';
import { groundSpeedKmh, headwindKmh } from './weather.ts';
import { CATALOG, PREDICT_HORIZON_H, shortageRisks, supplyWeightKg, urgencyOf } from './inventory.ts';
import { assessRegulatory, regulatoryLabel } from './regulatory.ts';
import { advanceReplenishment } from './supplyChain.ts';
import type { InitialConditions, ScenarioMetadata, ScenarioSpec, ScheduledScenarioEvent } from '../shared/types.ts';
import {
  assess,
  chooseAssignment,
  roadMinutes,
  triagePriority,
  BATTERY_RESERVE_PCT,
  type DispatchRequest,
} from './dispatch.ts';
import * as analyst from './analyst.ts';
import { resetAnalystCounter } from './analyst.ts';

interface Nav {
  path: LngLat[];
  distKm: number;
  dest: LngLat;
  delivering: boolean;
  loadKg: number;
  /** payload carried back to the hub after an aborted/diverted mission */
  returnSupplies: SupplyMap | null;
  /** storms already replanned around on this leg — avoids reroute spam */
  handledStorms: Set<string>;
}

export interface Prediction {
  hospitalId: string;
  hospitalName: string;
  item: ItemId;
  label: string;
  currentStock: number;
  consumptionPerHour: number;
  hoursUntilStockout: number;
  horizonH: number;
  riskLevel: 'critical' | 'high' | 'medium';
  recommendedQty: number;
  explanation: string;
}

const CHARGE_PCT_PER_MIN = 6;
const LOW_BATTERY_PCT = 5;

export class LogisticsEngine {
  readonly state: WorldState;
  private listeners = new Set<(e: EngineEvent) => void>();
  private eventLog: EngineEvent[] = [];
  private nav = new Map<string, Nav>();
  private pending: DispatchRequest[] = [];
  private heldNotified = new Set<DispatchRequest>();
  private diversionAttempted = new Set<DispatchRequest>();
  private missionCounter = 1;
  private lastPredictiveMin = -10;
  private predictedRecently = new Map<string, number>();

  constructor(world: WorldState = createInitialWorld()) {
    this.state = world;
    resetAnalystCounter(); // explanation ids restart per engine → reproducible replays
  }

  // ------------------------------------------------------------- interface
  subscribe(fn: (e: EngineEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  getState(): WorldState {
    return this.state;
  }

  /** Advance the simulation by dtMin simulated minutes. */
  private hubStockoutNotified = new Set<string>();
  private blockedNotified = new Set<string>();
  /** seeded scenario events scheduled to fire at absolute sim times */
  private scheduled: { atMin: number; ev: ScheduledScenarioEvent }[] = [];

  /** Apply seed-dependent SIMULATED starting conditions to the live world.
   *  Stock is clamped to [0, capacity] (never negative, never over capacity);
   *  drones only get idle/charging with bounded battery; weather override is the
   *  caller's responsibility to only supply when the real source is simulated. */
  applyInitialConditions(ic: InitialConditions): void {
    for (const adj of ic.stockAdjustments) {
      const hub = this.state.hubs.find((h) => h.id === adj.nodeId);
      const hosp = this.state.hospitals.find((h) => h.id === adj.nodeId);
      const inv = hub?.inventory ?? hosp?.inventory;
      const s = inv?.[adj.item];
      if (!s) continue;
      const cap = s.capacityUnits ?? Infinity;
      s.units = Math.max(0, Math.min(cap, adj.units));
    }
    for (const d of ic.drones) {
      const drone = this.state.drones.find((x) => x.id === d.droneId);
      if (!drone) continue;
      drone.status = d.status;
      drone.battery = Math.max(5, Math.min(100, d.battery));
      if (d.status === 'charging') drone.currentMissionId = null;
    }
    if (ic.weather) {
      this.state.weather.windKmh = ic.weather.windKmh;
      this.state.weather.windFromDeg = ic.weather.windFromDeg;
      const storm = this.state.weather.storms[0];
      if (storm) storm.active = ic.weather.stormActive;
    }
  }

  /** Attach a seeded scenario: records metadata and schedules its events.
   *  The events drive THIS engine (real dispatch/inventory/weather paths). */
  applyScenario(spec: ScenarioSpec): ScenarioMetadata {
    const bloodUnits = this.state.hubs.reduce(
      (a, h) => a + (h.inventory.blood_o_neg?.units ?? 0) + (h.inventory.blood_o_pos?.units ?? 0), 0,
    );
    const meta: ScenarioMetadata = {
      id: spec.id, seed: spec.seed, preset: spec.preset, requestedPreset: spec.requestedPreset,
      generatedAt: spec.generatedAt, label: spec.label, eventCount: spec.events.length,
      initial: {
        facilitiesActive: this.state.hospitals.length,
        dronesAvailable: this.state.drones.filter((d) => d.status === 'idle').length,
        dronesTotal: this.state.drones.length,
        weatherLabel: spec.initialConditions.weather?.label ?? 'live/simulated baseline',
        bloodUnitsAtHubs: Math.round(bloodUnits),
        stockAdjustments: spec.initialConditions.stockAdjustments.length,
      },
    };
    this.state.scenario = meta;
    this.scheduled = spec.events.map((ev) => ({ atMin: ev.atMin, ev }));
    return meta;
  }

  private fireScheduled(ev: ScheduledScenarioEvent): void {
    if (ev.type === 'emergency' && ev.hospitalId && ev.item && ev.units) {
      this.triggerEmergency({
        hospitalId: ev.hospitalId, item: ev.item, units: ev.units,
        severity: ev.severity ?? 3, note: ev.note,
      });
    } else if (ev.type === 'storm') {
      const storm = this.state.weather.storms[0];
      if (storm) this.activateStorm(storm.id);
    } else if (ev.type === 'flood' && ev.hospitalId && ev.cause) {
      this.triggerFlood({ hospitalId: ev.hospitalId, cause: ev.cause });
    }
  }

  tick(dtMin = 1): void {
    this.state.timeMin += dtMin;
    // fire due seeded-scenario events (they enter the real dispatch pipeline)
    if (this.scheduled.length) {
      const due = this.scheduled.filter((s) => s.atMin <= this.state.timeMin);
      this.scheduled = this.scheduled.filter((s) => s.atMin > this.state.timeMin);
      for (const s of due) this.fireScheduled(s.ev);
    }
    this.moveDrones(dtMin);
    this.consume(dtMin);
    this.refreshUrgency();
    // multi-tier network: upstream replenishment with simulated lead time
    for (const ev of advanceReplenishment(this.state.hubs, dtMin)) {
      this.emit({ type: 'replenishment_arrived', atMin: this.state.timeMin, hubId: ev.hubId, item: ev.item, units: ev.units, fromTier: ev.fromTier });
    }
    // hub stockout watch: a hub at zero cannot serve any request for the item
    for (const hub of this.state.hubs) {
      for (const [k, st] of Object.entries(hub.inventory)) {
        const key = `${hub.id}:${k}`;
        if (st.units <= 0 && !this.hubStockoutNotified.has(key)) {
          this.hubStockoutNotified.add(key);
          this.emit({
            type: 'hub_stockout', atMin: this.state.timeMin, hubId: hub.id, item: k as ItemId,
            note: `${hub.name} is OUT OF STOCK of ${CATALOG[k as ItemId].label} — no drone can deliver it until upstream replenishment arrives (simulated lead time).`,
          });
        } else if (st.units > 0) {
          this.hubStockoutNotified.delete(key);
        }
      }
    }
    this.processPending();
    if (this.state.timeMin - this.lastPredictiveMin >= 5) {
      this.lastPredictiveMin = this.state.timeMin;
      this.predictiveSweep();
    }
  }

  runFor(minutes: number, dtMin = 1): void {
    for (let t = 0; t < minutes; t += dtMin) this.tick(dtMin);
  }

  // ------------------------------------------------------- scenario API
  /** Declare an emergency: the engine triages and dispatches autonomously. */
  triggerEmergency(input: {
    hospitalId: string;
    item: ItemId;
    units: number;
    severity: 1 | 2 | 3 | 4 | 5;
    note?: string;
  }): void {
    const h = this.hospital(input.hospitalId);
    if (!h) throw new Error(`unknown hospital ${input.hospitalId}`);
    const label = CATALOG[input.item].label;
    const note = input.note ?? `${label} emergency at ${h.name}`;
    this.emit({
      type: 'emergency_declared',
      atMin: this.state.timeMin,
      hospitalId: h.id,
      item: input.item,
      units: input.units,
      severity: input.severity,
      note,
    });
    this.addExplanation(
      analyst.explainEmergency(
        this.state.timeMin, h, label, input.units, input.severity, note, h.inventory[input.item],
      ),
    );
    this.pending.push({
      hospitalId: h.id,
      supplies: { [input.item]: input.units },
      severity: input.severity,
      kind: 'emergency',
      note,
    });
  }

  /** Cut off road access to a facility (flood / landslide). */
  triggerFlood(input: { hospitalId: string; cause: string }): void {
    const h = this.hospital(input.hospitalId);
    if (!h) throw new Error(`unknown hospital ${input.hospitalId}`);
    h.roadAccess = false;
    this.emit({ type: 'road_closed', atMin: this.state.timeMin, hospitalId: h.id, cause: input.cause });
  }

  /** Activate a storm cell (weather disruption). */
  activateStorm(stormId: string): void {
    const s = this.state.weather.storms.find((x) => x.id === stormId);
    if (!s) throw new Error(`unknown storm ${stormId}`);
    s.active = true;
    this.emit({ type: 'storm_activated', atMin: this.state.timeMin, stormId });
  }

  // ------------------------------------------------------------- internals
  private emit(e: EngineEvent): void {
    // snapshot: events must not mutate when the mission they reference advances
    this.eventLog.push(structuredClone(e));
    if (this.eventLog.length > 200) this.eventLog.shift();
    for (const fn of this.listeners) fn(e);
  }

  /** Recent events, oldest first — exposed via GET /api/events. */
  getEventLog(): EngineEvent[] {
    return [...this.eventLog];
  }

  /** Current predictive shortage analysis for every facility. */
  getPredictions(): Prediction[] {
    const out: Prediction[] = [];
    for (const h of this.state.hospitals) {
      for (const r of shortageRisks(h)) {
        const s = h.inventory[r.item];
        const recommendedQty = Math.max(1, Math.min(12, Math.ceil(s.consumptionPerHour * PREDICT_HORIZON_H * 1.5 - s.units)));
        out.push({
          hospitalId: h.id,
          hospitalName: h.name,
          item: r.item,
          label: r.label,
          currentStock: r.units,
          consumptionPerHour: s.consumptionPerHour,
          hoursUntilStockout: r.hoursLeft,
          horizonH: PREDICT_HORIZON_H,
          riskLevel: r.hoursLeft < 2 ? 'critical' : r.hoursLeft < 5 ? 'high' : 'medium',
          recommendedQty,
          explanation: `${r.label} at ${h.name}: ${r.units.toFixed(1)} units left at ${s.consumptionPerHour}/h burn -> stockout in ${r.hoursLeft.toFixed(1)}h (inside ${PREDICT_HORIZON_H}h horizon). Recommend dispatching ${recommendedQty} units.`,
        });
      }
    }
    return out.sort((a, b) => a.hoursUntilStockout - b.hoursUntilStockout);
  }

  private addExplanation(x: DecisionExplanation): void {
    this.state.explanations.push(x);
    if (this.state.explanations.length > 200) this.state.explanations.shift();
  }

  private hospital(id: string): Hospital | undefined {
    return this.state.hospitals.find((h) => h.id === id);
  }
  private hub(id: string): Hub | undefined {
    return this.state.hubs.find((h) => h.id === id);
  }
  private drone(id: string): Drone | undefined {
    return this.state.drones.find((d) => d.id === id);
  }

  private consume(dtMin: number): void {
    const dtH = dtMin / 60;
    for (const h of this.state.hospitals) {
      for (const s of Object.values(h.inventory)) {
        if (s.consumptionPerHour > 0) {
          s.units = Math.max(0, s.units - s.consumptionPerHour * dtH);
        }
      }
    }
  }

  private refreshUrgency(): void {
    for (const h of this.state.hospitals) h.urgency = urgencyOf(h);
  }

  private moveDrones(dtMin: number): void {
    for (const drone of this.state.drones) {
      if (drone.status === 'charging') {
        drone.battery = Math.min(100, drone.battery + CHARGE_PCT_PER_MIN * dtMin);
        if (drone.battery >= 100) drone.status = 'idle';
        continue;
      }
      const nav = this.nav.get(drone.id);
      if (!nav) continue;

      const here = alongPath(nav.path, nav.distKm);
      drone.coordinates = here.point;

      // weather reroute: if the remaining path enters an active storm, re-plan
      const remaining: LngLat[] = [here.point, ...nav.path.slice(here.legIndex + 1)];
      const storm = this.state.weather.storms.find(
        (s) =>
          s.active &&
          !nav.handledStorms.has(s.id) &&
          (pathHitsStorm(remaining, s) || haversineKm(here.point, s.center) <= s.radiusKm),
      );
      if (storm) {
        nav.handledStorms.add(storm.id);
        nav.path = planRoute(here.point, nav.dest, this.state.weather.storms);
        nav.distKm = 0;
        const mission = this.state.missions.find((m) => m.id === drone.currentMissionId);
        if (mission) {
          mission.route = nav.path;
          mission.routeDistanceKm = pathDistanceKm(nav.path);
          mission.etaMinutes = this.etaOf(nav.path, drone);
          const x = analyst.explainReroute(this.state.timeMin, mission, storm, mission.etaMinutes);
          this.addExplanation(x);
          this.emit({ type: 'reroute', atMin: this.state.timeMin, missionId: mission.id, stormId: storm.id, explanation: x });
        }
      }

      const pos = alongPath(nav.path, nav.distKm);
      const speed = groundSpeedKmh(drone.cruiseSpeedKmh, pos.headingDeg, this.state.weather);
      const stepKm = (speed * dtMin) / 60;
      const hw = Math.max(0, headwindKmh(pos.headingDeg, this.state.weather));
      const loadRatio = Math.min(1, nav.loadKg / drone.payload);
      const drainPerKm =
        (100 / drone.range) * (0.65 + 0.35 * loadRatio) * (1 + hw / 80);
      nav.distKm += stepKm;
      drone.battery = Math.max(0, drone.battery - drainPerKm * stepKm);
      drone.speedKmh = speed;
      const after = alongPath(nav.path, nav.distKm);
      drone.coordinates = after.point;

      // profile-based energy + altitude/phase from the mission flight profile
      const profile = drone.profileId ? getProfile(drone.profileId) : undefined;
      const missionForProfile = this.state.missions.find((m) => m.id === drone.currentMissionId);
      if (profile && drone.energyWh !== undefined && drone.energyCapacityWh !== undefined) {
        const wind: WindVector = { speedMps: this.state.weather.windKmh / 3.6, fromDeg: this.state.weather.windFromDeg ?? null };
        const grid = getElevationGridSync();
        const groundHere = sampleElevation(after.point[0], after.point[1], grid);
        const wp = missionForProfile?.flightProfile;
        if (wp && wp.length > 1) {
          // interpolate altitude/phase at current distance along the route
          const total = pathDistanceKm(nav.path);
          const t = total > 0 ? Math.min(1, nav.distKm / total) : 0;
          const idx = t * (wp.length - 1);
          const i0 = Math.floor(idx), i1 = Math.min(wp.length - 1, i0 + 1);
          const fr = idx - i0;
          const alt = (wp[i0].altMslM ?? 0) + ((wp[i1].altMslM ?? 0) - (wp[i0].altMslM ?? 0)) * fr;
          drone.altitudeMslM = alt;
          drone.aglM = groundHere !== null ? alt - groundHere : undefined;
          drone.phase = wp[i0].phase === 'landing' ? 'landing' : wp[i0].phase;
        } else if (groundHere !== null) {
          drone.altitudeMslM = groundHere + (profile ? 120 : 0);
          drone.aglM = 120;
          drone.phase = nav.delivering ? 'cruise' : 'cruise';
        }
        // energy drain from physics model at current phase
        const phase = drone.phase ?? 'cruise';
        const massKg = profile.specs.emptyMassKg + (profile.specs.batteryMassKg ?? 0) + nav.loadKg;
        const w = massKg * 9.81;
        const v = profile.specs.cruiseSpeedMps;
        const eta = profile.assumptions.propEfficiency;
        const pCruise = (w * v) / (eta * 8);
        let powerW = pCruise;
        if (phase === 'climb' || phase === 'takeoff') powerW = pCruise + w * profile.assumptions.climbRateMps;
        if (phase === 'descent' || phase === 'landing') powerW = Math.max(0.25 * pCruise, pCruise - w * profile.assumptions.descentRateMps * 0.5);
        const whUsed = (powerW * ((stepKm * 1000) / Math.max(1, speed / 3.6))) / 3600;
        drone.energyWh = Math.max(0, drone.energyWh - whUsed);
        drone.battery = Math.max(0, (drone.energyWh / drone.energyCapacityWh) * 100);
      }

      const mission = this.state.missions.find((m) => m.id === drone.currentMissionId);
      if (mission && nav.delivering) {
        mission.etaMinutes = Math.max(0, after.remainingKm / speed) * 60;
      }

      if (drone.battery <= LOW_BATTERY_PCT && mission && mission.status === 'active') {
        mission.status = 'aborted';
        this.emit({
          type: 'mission_aborted',
          atMin: this.state.timeMin,
          missionId: mission.id,
          reason: 'battery critically low — returning to base',
        });
        nav.delivering = false;
        nav.dest = this.hub(drone.homeHubId)?.coordinates ?? nav.dest;
        nav.path = planRoute(drone.coordinates, nav.dest, this.state.weather.storms);
        nav.distKm = 0;
        nav.returnSupplies = mission.supplies;
        drone.status = 'returning';
        continue;
      }

      if (after.done) {
        if (nav.delivering) this.deliver(drone, nav, mission);
        else this.arriveHome(drone, nav);
      }
    }
  }

  private etaOf(path: LngLat[], drone: Drone): number {
    const pos = alongPath(path, 0);
    const speed = groundSpeedKmh(drone.cruiseSpeedKmh, pos.headingDeg, this.state.weather);
    return (pathDistanceKm(path) / speed) * 60;
  }

  private deliver(drone: Drone, nav: Nav, mission: Mission | undefined): void {
    const h = this.hospital(mission?.hospitalId ?? '');
    const hub = this.hub(drone.homeHubId);
    if (mission && h && hub) {
      for (const [k, v] of Object.entries(mission.supplies)) {
        const item = k as ItemId;
        const cap = h.inventory[item].capacityUnits;
        const add = cap !== undefined ? Math.min(v ?? 0, Math.max(0, cap - h.inventory[item].units)) : v ?? 0;
        h.inventory[item].units += add;
        const st = hub.inventory[item];
        st.reservedUnits = Math.max(0, (st.reservedUnits ?? 0) - (v ?? 0));
      }
      mission.status = 'delivered';
      mission.deliveredAtMin = this.state.timeMin;
      const road = !h.roadAccess
        ? null
        : (h.roadMinutesByHub?.[hub.id] ?? roadMinutes(hub.coordinates, h.coordinates, true));
      const flightMin = this.state.timeMin - mission.createdAtMin;
      const saved = road !== null ? road - flightMin : null;
      this.state.stats.deliveriesCompleted += 1;
      if (saved !== null && saved > 0) this.state.stats.totalTimeSavedMin += saved;
      const x = analyst.explainDelivered(this.state.timeMin, mission, h, road, saved, flightMin);
      this.addExplanation(x);
      this.emit({
        type: 'delivered',
        atMin: this.state.timeMin,
        mission,
        roadMinutes: road,
        timeSavedMin: saved,
        explanation: x,
      });
    }
    // head back home
    const home = hub?.coordinates ?? nav.dest;
    drone.status = 'returning';
    nav.delivering = false;
    nav.dest = home;
    nav.path = planRoute(drone.coordinates, home, this.state.weather.storms);
    nav.distKm = 0;
    nav.returnSupplies = null;
  }

  private arriveHome(drone: Drone, nav: Nav): void {
    const hub = this.hub(drone.homeHubId);
    if (hub) {
      drone.coordinates = hub.coordinates;
      if (nav.returnSupplies) {
        for (const [k, v] of Object.entries(nav.returnSupplies)) {
          hub.inventory[k as ItemId].units += v ?? 0;
          const st = hub.inventory[k as ItemId];
          st.reservedUnits = Math.max(0, (st.reservedUnits ?? 0) - (v ?? 0));
        }
      }
    }
    drone.currentMissionId = null;
    drone.status = drone.battery < 30 ? 'charging' : 'idle';
    this.nav.delete(drone.id);
    this.emit({ type: 'drone_returned', atMin: this.state.timeMin, droneId: drone.id });
  }

  // --------------------------------------------------------- dispatch
  private processPending(): void {
    if (this.pending.length === 0) return;
    this.pending.sort(
      (a, b) =>
        triagePriority(b, this.hospital(b.hospitalId) ?? ({ urgency: 0 } as Hospital)) -
        triagePriority(a, this.hospital(a.hospitalId) ?? ({ urgency: 0 } as Hospital)),
    );
    const stillPending: DispatchRequest[] = [];
    for (const req of this.pending) {
      const m = this.tryDispatch(req);
      if (!m) stillPending.push(req);
    }
    this.pending = stillPending;
    // visible consequence: an emergency no hub can serve is reported, not silent
    for (const req of stillPending) {
      const key = `${req.hospitalId}:${Object.keys(req.supplies).join('+')}`;
      const servable = this.state.hubs.some((hub) =>
        Object.entries(req.supplies).every(([k, v]) => (hub.inventory[k as ItemId]?.units ?? 0) >= (v ?? 0)),
      );
      if (!servable && !this.blockedNotified.has(key)) {
        this.blockedNotified.add(key);
        const item = Object.keys(req.supplies)[0] as ItemId;
        this.emit({
          type: 'request_blocked', atMin: this.state.timeMin, hospitalId: req.hospitalId,
          item, units: req.supplies[item] ?? 0,
          reason: `No hub holds enough ${CATALOG[item].label} to serve this request (finite stock). Held until replenishment.`,
        });
      } else if (servable) {
        this.blockedNotified.delete(key);
      }
    }
    // if an emergency is still unserved, preempt the lowest-priority active mission
    const emergency = this.pending.find((r) => r.kind === 'emergency');
    if (emergency) this.tryDiversion(emergency);
  }

  private tryDispatch(req: DispatchRequest): Mission | null {
    const hospital = this.hospital(req.hospitalId);
    if (!hospital) return null;
    // official weather warning over the facility's province -> hold the mission
    const warning = this.state.weather.warnings.find(
      (w) => w.severity === 'high' && hospital.province === w.province,
    );
    if (warning && !this.heldNotified.has(req)) {
      this.heldNotified.add(req);
      this.emit({
        type: 'mission_held',
        atMin: this.state.timeMin,
        hospitalId: hospital.id,
        reason: `${warning.source} warning (${warning.severity}) over ${warning.province}: "${warning.text}" — holding dispatch to ${hospital.name}`,
        severity: warning.severity,
      });
    }
    if (warning) return null; // stay pending; retried on later ticks
    const assignment = chooseAssignment(
      this.state.hubs,
      this.state.drones,
      hospital.coordinates,
      req.supplies,
      this.state.weather,
    );
    if (!assignment) return null;
    const { hub, drone, f } = assignment;
    // ATOMIC RESERVATION: re-verify stock immediately before deducting — the
    // check-and-deduct pair is synchronous, so a same-tick competing request can
    // never oversell the last units. If stock vanished, stay pending (the
    // request_blocked event reports it) instead of dispatching phantom stock.
    for (const [k, v] of Object.entries(req.supplies)) {
      const st = hub.inventory[k as ItemId];
      if (!st || st.units < (v ?? 0)) return null;
    }
    for (const [k, v] of Object.entries(req.supplies)) {
      const st = hub.inventory[k as ItemId];
      st.units -= v ?? 0;
      st.reservedUnits = (st.reservedUnits ?? 0) + (v ?? 0);
    }
    const route = planRoute(drone.coordinates, hospital.coordinates, this.state.weather.storms);
    const mission: Mission = {
      id: `M${this.missionCounter++}`,
      droneId: drone.id,
      hospitalId: hospital.id,
      originHubId: hub.id,
      supplies: { ...req.supplies },
      route,
      routeDistanceKm: pathDistanceKm(route),
      etaMinutes: f.etaMin,
      status: 'active',
      priority: triagePriority(req, hospital),
      kind: req.kind,
      note: req.note,
      createdAtMin: this.state.timeMin,
      regulatoryStatus: (() => {
        const prof = drone.profileId ? getProfile(drone.profileId) : undefined;
        return regulatoryLabel(assessRegulatory(prof?.specs.maxTakeoffMassKg ?? drone.payload + 25, drone.profileLabel ?? drone.name));
      })(),
      deliveredAtMin: null,
    };
    // terrain-aware 3D flight profile + energy budget (simulation)
    const grid = getElevationGridSync();
    mission.flightProfile = buildFlightProfile(route, { grid: grid ?? undefined }).waypoints;
    const profile = drone.profileId ? getProfile(drone.profileId) : undefined;
    if (profile) {
      const wind: WindVector = { speedMps: this.state.weather.windKmh / 3.6, fromDeg: this.state.weather.windFromDeg ?? null };
      const g = (c: LngLat) => sampleElevation(c[0], c[1], grid) ?? 0;
      const e = energyFor({
        profile,
        payloadKg: supplyWeightKg(req.supplies),
        distanceKm: pathDistanceKm(route),
        bearingDeg: bearingDeg(drone.coordinates, hospital.coordinates),
        wind,
        climbM: Math.max(0, g(hospital.coordinates) - g(drone.coordinates)),
        descentM: Math.max(0, g(hospital.coordinates) - g(drone.coordinates)),
        takeoffLandings: 1,
      });
      mission.energyBudgetWh = e.totalWh;
      mission.airspaceStatus = 'assessed';
      drone.energyWh = (drone.battery / 100) * profile.assumptions.batteryCapacityWh;
      drone.energyCapacityWh = profile.assumptions.batteryCapacityWh;
      drone.payloadKg = supplyWeightKg(req.supplies);
      drone.altitudeMslM = g(drone.coordinates);
      drone.aglM = 0;
      drone.phase = 'takeoff';
    }
    drone.status = 'outbound';
    drone.currentMissionId = mission.id;
    this.nav.set(drone.id, {
      path: route,
      distKm: 0,
      dest: hospital.coordinates,
      delivering: true,
      loadKg: supplyWeightKg(req.supplies),
      returnSupplies: null,
      handledStorms: new Set(),
    });
    this.state.missions.push(mission);
    this.state.stats.missionsDispatched += 1;
    if (req.kind === 'predictive') this.state.stats.predictiveDispatches += 1;

    // count rejected alternatives for the explanation
    let alternatives = 0;
    let firstRejection: string | null = null;
    for (const d of this.state.drones) {
      if (d.id === drone.id || d.currentMissionId !== null) continue;
      const h2 = this.hub(d.homeHubId);
      if (!h2) continue;
      const a = assess(d, d.coordinates, hospital.coordinates, h2.coordinates, req.supplies, this.state.weather);
      if (!a.ok) {
        alternatives++;
        if (!firstRejection) firstRejection = `${d.name}: ${a.reasons[0]}`;
      } else {
        alternatives++;
      }
    }
    const activeStorms = this.state.weather.storms.filter((s) => s.active).length;
    const x = analyst.explainDispatch(
      this.state.timeMin, mission, drone, hub, hospital, f,
      this.state.weather.windKmh, activeStorms, alternatives, firstRejection,
    );
    this.addExplanation(x);
    this.emit({ type: 'mission_dispatched', atMin: this.state.timeMin, mission, explanation: x });
    return mission;
  }

  /** Preempt the lowest-priority active mission so its drone can serve the emergency. */
  private tryDiversion(emergency: DispatchRequest): void {
    const emergencyPriority = triagePriority(emergency, this.hospital(emergency.hospitalId) ?? ({ urgency: 1 } as Hospital));
    const candidates = this.state.missions
      .filter((m) => m.status === 'active' && m.priority < emergencyPriority)
      .sort((a, b) => a.priority - b.priority);
    const victim = candidates[0];
    if (!victim) return;
    if (this.diversionAttempted.has(emergency)) return; // don't abort every mission for one unservable emergency
    const drone = this.drone(victim.droneId);
    if (!drone) return;
    victim.status = 'aborted';
    // free the drone and send it straight to the emergency instead of home
    drone.currentMissionId = null;
    drone.status = 'idle';
    this.nav.delete(drone.id);
    this.diversionAttempted.add(emergency);
    const x = analyst.explainDiversion(
      this.state.timeMin,
      victim,
      drone,
      `Emergency priority ${emergencyPriority} exceeds mission ${victim.id} priority ${victim.priority}.`,
    );
    this.addExplanation(x);
    this.emit({
      type: 'mission_diverted',
      atMin: this.state.timeMin,
      abortedMissionId: victim.id,
      reason: x.headline,
      explanation: x,
    });
    // the freed drone is now eligible: dispatch the emergency immediately
    this.tryDispatch(emergency);
  }

  // ------------------------------------------------- predictive layer
  /** Run the predictive shortage sweep immediately (POST /api/predictions/run). */
  runPredictions(): void {
    this.predictiveSweep();
  }

  private predictiveSweep(): void {
    for (const h of this.state.hospitals) {
      const risks = shortageRisks(h);
      for (const risk of risks) {
        const key = `${h.id}:${risk.item}`;
        const last = this.predictedRecently.get(key) ?? -Infinity;
        if (this.state.timeMin - last < 120) continue;
        // skip if an active mission already carries this item to this hospital
        const covered = this.state.missions.some(
          (m) =>
            m.status === 'active' &&
            m.hospitalId === h.id &&
            (m.supplies[risk.item] ?? 0) > 0,
        );
        if (covered) continue;
        const s = h.inventory[risk.item];
        const needed = Math.max(1, Math.min(12, Math.ceil(s.consumptionPerHour * PREDICT_HORIZON_H * 1.5 - s.units)));
        // only if some hub actually holds the stock
        const hubWithStock = this.state.hubs.find((hub) => hub.inventory[risk.item].units >= needed);
        if (!hubWithStock) continue;
        this.predictedRecently.set(key, this.state.timeMin);
        const x = analyst.explainShortage(this.state.timeMin, h, risk.label, risk.hoursLeft, PREDICT_HORIZON_H);
        this.addExplanation(x);
        this.emit({
          type: 'shortage_predicted',
          atMin: this.state.timeMin,
          hospitalId: h.id,
          item: risk.item,
          hoursLeft: risk.hoursLeft,
          horizonH: PREDICT_HORIZON_H,
        });
        this.pending.push({
          hospitalId: h.id,
          supplies: { [risk.item]: needed },
          severity: risk.hoursLeft < 2 ? 4 : 2,
          kind: 'predictive',
          note: `Predictive resupply: ${risk.label} projected stockout in ${risk.hoursLeft.toFixed(1)}h at ${h.name}`,
        });
      }
    }
  }
}

export { haversineKm, BATTERY_RESERVE_PCT };
