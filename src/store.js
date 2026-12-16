import { haversineMeters, pointAtDistance, snapToRoute } from './gpx-matcher.js';

const DEFAULT_COLORS = ['#38bdf8', '#f97316', '#22c55e', '#a855f7', '#f43f5e', '#eab308'];
const MAX_EXTRAPOLATION_SECONDS = 600; // Stop extrapolating if no ping for > 10 minutes
const MAX_HISTORY_POINTS = 50;

export class RunnerStore {
  constructor(routeOrManager) {
    if (routeOrManager && typeof routeOrManager.getPrimaryMap === 'function') {
      this.mapManager = routeOrManager;
      this.route = routeOrManager.getPrimaryMap();
    } else {
      this.mapManager = null;
      this.route = routeOrManager;
    }
    this.runners = new Map();
    this.listeners = new Set();
    this.routeSession = {
      started: false,
      startedAt: null,
    };
  }

  getRouteSession(nowMs = Date.now()) {
    return {
      started: this.routeSession.started,
      startedAt: this.routeSession.startedAt,
      elapsedSeconds:
        this.routeSession.started && this.routeSession.startedAt != null
          ? Math.max(0, Math.floor((nowMs - this.routeSession.startedAt) / 1000))
          : 0,
    };
  }

  /**
   * Mark the route as started ("Begin Tracking"). Resets every runner's route
   * distance and Viterbi state to 0m at `startedAt` so overlapping outbound/inbound
   * streets are disambiguated from the start line.
   */
  startRouteTracking(startedAt = Date.now()) {
    this.routeSession = {
      started: true,
      startedAt,
    };
    for (const record of this.runners.values()) {
      record.hasLocation = false;
      record.rawLat = null;
      record.rawLon = null;
      record.snappedLat = null;
      record.snappedLon = null;
      record.distanceMeters = 0;
      record.traveledMeters = 0;
      record.crossTrackMeters = null;
      record.onCourse = false;
      record.speedMps = null;
      record.lastPingAt = null;
      record.history = [];
      record.viterbiStates = [{ distanceMeters: 0, logProb: 0 }];
    }
    this.broadcast('snapshot', this.getSnapshot());
    return this.getRouteSession();
  }

  stopRouteTracking() {
    this.routeSession = {
      started: false,
      startedAt: null,
    };
    this.broadcast('snapshot', this.getSnapshot());
    return this.getRouteSession();
  }

  getRouteForRunner(runnerId) {
    if (this.mapManager) {
      return this.mapManager.getRouteForRunner(runnerId);
    }
    return this.route;
  }

  getPrimaryRoute() {
    if (this.mapManager) {
      return this.mapManager.getPrimaryMap();
    }
    return this.route;
  }

  /**
   * Re-snap all runners with known raw GPS locations after map changes or device reassignment.
   */
  recomputeAll() {
    this.route = this.getPrimaryRoute();
    for (const record of this.runners.values()) {
      if (record.hasLocation === false || !Number.isFinite(record.rawLat) || !Number.isFinite(record.rawLon)) {
        continue;
      }
      const runnerRoute = this.getRouteForRunner(record.runnerId);
      const snapped = snapToRoute(runnerRoute, record.rawLat, record.rawLon);
      record.snappedLat = snapped.lat;
      record.snappedLon = snapped.lon;
      record.distanceMeters = snapped.distanceMeters;
      record.crossTrackMeters = Math.round(snapped.crossTrackMeters);
      record.onCourse = snapped.onCourse;
    }
    this.broadcast('snapshot', this.getSnapshot());
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  broadcast(event, payload) {
    for (const listener of this.listeners) {
      try {
        listener(event, payload);
      } catch {
        // Ignore broken subscriber connections
      }
    }
  }

  /**
   * Ensure all currently active devices appear in the runner list even before
   * their first location ping arrives, and remove waiting-only entries when deactivated.
   */
  syncActiveDevices(activeDevices = []) {
    const activeIds = new Set();
    let changed = false;

    for (const device of activeDevices) {
      if (!device || !device.runnerId) continue;
      const runnerId = String(device.runnerId).trim();
      if (!runnerId) continue;
      activeIds.add(runnerId);

      const existing = this.runners.get(runnerId);
      if (!existing) {
        const assignedColor =
          device.color || DEFAULT_COLORS[this.runners.size % DEFAULT_COLORS.length];
        this.runners.set(runnerId, {
          runnerId,
          name: device.name || device.deviceName || runnerId,
          bib: device.bib || '',
          color: assignedColor,
          hasLocation: false,
          source: null,
          rawLat: null,
          rawLon: null,
          accuracyMeters: null,
          snappedLat: null,
          snappedLon: null,
          distanceMeters: 0,
          traveledMeters: 0,
          crossTrackMeters: null,
          onCourse: false,
          speedMps: null,
          lastPingAt: null,
          history: [],
          viterbiStates: this.routeSession.started
            ? [{ distanceMeters: 0, logProb: 0 }]
            : null,
        });
        changed = true;
      }
    }

    for (const [runnerId, record] of this.runners.entries()) {
      if (record.hasLocation === false && !activeIds.has(runnerId)) {
        this.runners.delete(runnerId);
        changed = true;
      }
    }

    if (changed) {
      this.broadcast('snapshot', this.getSnapshot());
    }
  }

  renameRunner(runnerId, newName) {
    const id = String(runnerId || '').trim();
    const name = String(newName || '').trim();
    if (!id) throw new Error('Runner ID is required.');
    if (!name || name.length > 60) throw new Error('Name must be between 1 and 60 characters.');
    const record = this.runners.get(id);
    if (!record) throw new Error(`Runner "${id}" not found.`);
    record.name = name;
    const view = this._toPublicView(record, Date.now());
    this.broadcast('runner_update', view);
    this.broadcast('snapshot', this.getSnapshot());
    return view;
  }

  removeRunner(runnerId) {
    const id = String(runnerId || '').trim();
    if (!id) throw new Error('Runner ID is required.');
    const removed = this.runners.delete(id);
    if (removed) {
      this.broadcast('snapshot', this.getSnapshot());
    }
    return removed;
  }

  listKnownDevices() {
    return Array.from(this.runners.values()).map((r) => ({
      runnerId: r.runnerId,
      deviceName: r.source === 'device-gps' ? 'Mobile GPS' : r.source || 'Mobile Device',
      name: r.name,
      bib: r.bib || '',
      color: r.color,
      batteryPct: r.batteryPct ?? null,
      batteryStatus: r.batteryStatus ?? null,
      lastPingAt: r.lastPingAt ?? null,
      hasLocation: r.hasLocation !== false,
    }));
  }

  /**
   * Ingest a location update from the Google Find Hub scraper, Android phone, or simulator.
   */
  ingestPing(ping) {
    const {
      runnerId,
      name,
      bib = '',
      color,
      lat,
      lon,
      accuracyMeters = null,
      batteryPct = null,
      batteryStatus = null,
      timestamp = Date.now(),
      source = 'device-gps',
    } = ping;

    if (!runnerId || !Number.isFinite(lat) || !Number.isFinite(lon)) {
      throw new Error('Invalid ping: runnerId, numeric lat, and numeric lon are required.');
    }

    const ts = typeof timestamp === 'string' ? Date.parse(timestamp) : Number(timestamp);
    const pingMs = Number.isFinite(ts) ? ts : Date.now();

    const existing = this.runners.get(runnerId);
    const assignedColor =
      color || existing?.color || DEFAULT_COLORS[this.runners.size % DEFAULT_COLORS.length];

    const elapsedSec =
      existing && existing.lastPingAt != null && pingMs > existing.lastPingAt
        ? (pingMs - existing.lastPingAt) / 1000
        : null;

    const elapsedSinceRouteStartSeconds =
      this.routeSession.started &&
      this.routeSession.startedAt != null &&
      pingMs >= this.routeSession.startedAt
        ? (pingMs - this.routeSession.startedAt) / 1000
        : null;

    const runnerRoute = this.getRouteForRunner(runnerId);
    const snapped = snapToRoute(runnerRoute, lat, lon, {
      lastDistanceMeters: existing?.onCourse ? existing.distanceMeters : null,
      elapsedSeconds: elapsedSec,
      prevRawLat: existing?.hasLocation ? existing.rawLat : null,
      prevRawLon: existing?.hasLocation ? existing.rawLon : null,
      expectedSpeedMps: existing?.speedMps ?? null,
      elapsedSinceRouteStartSeconds,
      viterbiStates: existing?.viterbiStates ?? null,
    });

    const history = existing ? [...existing.history] : [];
    history.push({
      ts: pingMs,
      lat,
      lon,
      distanceMeters: snapped.distanceMeters,
      onCourse: snapped.onCourse,
    });
    if (history.length > MAX_HISTORY_POINTS) {
      history.shift();
    }

    // Compute rolling speed (m/s) over recent on-course history (~last 3-10 minutes)
    const speedMps = this._computeRollingSpeed(history, existing?.speedMps ?? null);

    // Compute cumulative distance traveled since route started
    let traveledMeters = existing?.traveledMeters || 0;
    if (snapped.onCourse) {
      traveledMeters = Math.max(traveledMeters, snapped.distanceMeters);
    } else if (existing?.hasLocation && Number.isFinite(existing.rawLat) && Number.isFinite(existing.rawLon)) {
      const stepMeters = haversineMeters(existing.rawLat, existing.rawLon, lat, lon);
      const maxStep = elapsedSec != null ? Math.max(100, elapsedSec * 7.5 + 50) : 500;
      if (stepMeters >= 10 && stepMeters <= maxStep) {
        traveledMeters += stepMeters;
      }
    }

    const pct =
      batteryPct !== null && batteryPct !== undefined && Number.isFinite(Number(batteryPct))
        ? Math.max(0, Math.min(100, Math.round(Number(batteryPct))))
        : existing?.batteryPct ?? null;
    const rawBatStatus = typeof batteryStatus === 'string' ? batteryStatus.trim().toLowerCase() : '';
    const resolvedBatStatus = ['ok', 'low', 'critical'].includes(rawBatStatus)
      ? rawBatStatus
      : pct !== null
        ? pct <= 15
          ? 'critical'
          : pct <= 30
            ? 'low'
            : 'ok'
        : existing?.batteryStatus ?? null;

    const record = {
      runnerId,
      name: name || existing?.name || runnerId,
      bib: bib || existing?.bib || '',
      color: assignedColor,
      hasLocation: true,
      source,
      rawLat: lat,
      rawLon: lon,
      accuracyMeters,
      batteryPct: pct,
      batteryStatus: resolvedBatStatus,
      snappedLat: snapped.lat,
      snappedLon: snapped.lon,
      distanceMeters: snapped.distanceMeters,
      traveledMeters,
      crossTrackMeters: Math.round(snapped.crossTrackMeters),
      onCourse: snapped.onCourse,
      speedMps,
      lastPingAt: pingMs,
      history,
      viterbiStates: snapped.viterbiStates,
    };

    this.runners.set(runnerId, record);
    const view = this._toPublicView(record, Date.now());
    this.broadcast('runner_update', view);
    return view;
  }

  _computeRollingSpeed(history, fallbackSpeed) {
    const onCoursePoints = history.filter((p) => p.onCourse);
    if (onCoursePoints.length < 2) return fallbackSpeed;

    const latest = onCoursePoints[onCoursePoints.length - 1];
    // Pick an anchor point at least 20 seconds earlier (up to ~5 minutes back)
    let anchor = onCoursePoints[0];
    for (let i = onCoursePoints.length - 2; i >= 0; i--) {
      const dt = (latest.ts - onCoursePoints[i].ts) / 1000;
      if (dt >= 20) {
        anchor = onCoursePoints[i];
        break;
      }
    }

    const dtSec = (latest.ts - anchor.ts) / 1000;
    const dMeters = latest.distanceMeters - anchor.distanceMeters;
    if (dtSec <= 5 || dMeters <= 0) {
      return fallbackSpeed;
    }

    const rawSpeed = dMeters / dtSec;
    // Clamp to plausible running/walking speeds (0.8 m/s ~ 20 min/km up to 6.2 m/s ~ 2:41 min/km)
    if (rawSpeed < 0.5 || rawSpeed > 6.5) {
      return fallbackSpeed;
    }
    return rawSpeed;
  }

  _toPublicView(record, nowMs) {
    const runnerRoute = this.getRouteForRunner(record.runnerId);
    const mapMeta = {
      mapId: runnerRoute?.id || null,
      mapName: runnerRoute?.name || null,
      mapDistanceLabel: runnerRoute?.distanceLabel || null,
      mapColor: runnerRoute?.color || null,
      mapTotalKm: runnerRoute ? Number((runnerRoute.totalMeters / 1000).toFixed(2)) : null,
    };

    if (record.hasLocation === false) {
      return {
        runnerId: record.runnerId,
        name: record.name,
        bib: record.bib,
        color: record.color,
        ...mapMeta,
        hasLocation: false,
        source: null,
        rawLat: null,
        rawLon: null,
        accuracyMeters: null,
        snappedLat: null,
        snappedLon: null,
        displayLat: null,
        displayLon: null,
        interpolated: false,
        onCourse: false,
        crossTrackMeters: null,
        distanceKm: null,
        traveledKm: 0,
        lastVerifiedKm: null,
        progressPct: 0,
        speedMps: null,
        paceSecPerKm: null,
        etaSeconds: null,
        lastPingAt: null,
        ageSeconds: null,
      };
    }

    const ageSeconds = Math.max(0, (nowMs - record.lastPingAt) / 1000);
    let estimatedDistanceMeters = record.distanceMeters;
    let displayLat = record.onCourse ? record.snappedLat : record.rawLat;
    let displayLon = record.onCourse ? record.snappedLon : record.rawLon;
    let interpolated = false;

    if (
      record.onCourse &&
      record.speedMps &&
      ageSeconds > 1 &&
      ageSeconds <= MAX_EXTRAPOLATION_SECONDS &&
      record.distanceMeters < runnerRoute.totalMeters
    ) {
      estimatedDistanceMeters = Math.min(
        runnerRoute.totalMeters,
        record.distanceMeters + record.speedMps * ageSeconds
      );
      const pt = pointAtDistance(runnerRoute, estimatedDistanceMeters);
      displayLat = pt.lat;
      displayLon = pt.lon;
      interpolated = true;
    }

    const paceSecPerKm = record.speedMps ? Math.round(1000 / record.speedMps) : null;
    const remainingMeters = Math.max(0, runnerRoute.totalMeters - estimatedDistanceMeters);
    const etaSeconds =
      record.speedMps && remainingMeters > 0 ? Math.round(remainingMeters / record.speedMps) : null;

    return {
      runnerId: record.runnerId,
      name: record.name,
      bib: record.bib,
      color: record.color,
      ...mapMeta,
      hasLocation: true,
      source: record.source,
      rawLat: record.rawLat,
      rawLon: record.rawLon,
      accuracyMeters: record.accuracyMeters,
      batteryPct: record.batteryPct ?? null,
      batteryStatus: record.batteryStatus ?? null,
      snappedLat: record.snappedLat,
      snappedLon: record.snappedLon,
      displayLat,
      displayLon,
      interpolated,
      onCourse: record.onCourse,
      crossTrackMeters: record.crossTrackMeters,
      distanceKm: Number((estimatedDistanceMeters / 1000).toFixed(2)),
      traveledKm: Number((Math.max(record.traveledMeters || 0, estimatedDistanceMeters) / 1000).toFixed(2)),
      lastVerifiedKm: Number((record.distanceMeters / 1000).toFixed(2)),
      progressPct: Number(
        Math.min(100, (estimatedDistanceMeters / runnerRoute.totalMeters) * 100).toFixed(1)
      ),
      speedMps: record.speedMps ? Number(record.speedMps.toFixed(2)) : null,
      paceSecPerKm,
      etaSeconds,
      lastPingAt: record.lastPingAt,
      ageSeconds: Math.round(ageSeconds),
    };
  }

  getSnapshot(nowMs = Date.now()) {
    const primaryRoute = this.getPrimaryRoute();
    const runners = [];
    for (const record of this.runners.values()) {
      runners.push(this._toPublicView(record, nowMs));
    }
    runners.sort((a, b) => {
      const aHas = a.hasLocation !== false;
      const bHas = b.hasLocation !== false;
      if (aHas !== bHas) return aHas ? -1 : 1;
      if (aHas && bHas) return b.distanceKm - a.distanceKm;
      return a.name.localeCompare(b.name);
    });
    return {
      serverTime: nowMs,
      routeSession: this.getRouteSession(nowMs),
      route: {
        id: primaryRoute.id || null,
        name: primaryRoute.name,
        distanceLabel: primaryRoute.distanceLabel || null,
        city: primaryRoute.city,
        totalKm: Number((primaryRoute.totalMeters / 1000).toFixed(2)),
      },
      openMaps: this.mapManager
        ? this.mapManager.getOpenMaps().map((m) => ({
            id: m.id,
            name: m.name,
            distanceLabel: m.distanceLabel,
            color: m.color,
            totalKm: Number((m.totalMeters / 1000).toFixed(2)),
            isPrimary: m.id === this.mapManager.primaryMapId,
          }))
        : undefined,
      runners,
    };
  }
}
