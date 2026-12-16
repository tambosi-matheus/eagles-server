import { BaseViewModel } from './base-viewmodel.js';
import { ApiModel, LocalDeviceStore } from './api-model.js';

const MIN_SEND_INTERVAL_MS = 4000;
const HEARTBEAT_SEND_MS = 15000;
const MIN_MOVE_METERS = 4;

function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function getTodayYmd() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * ViewModel for / (Live Map + Device GPS Sharing + Run Join Banner).
 */
export class LiveViewModel extends BaseViewModel {
  constructor({ api = ApiModel, deviceStore = LocalDeviceStore } = {}) {
    super({
      route: null,
      bannerRun: null,
      hasRaceToday: false,
      runners: [],
      selectedRunnerId: null,
      showRawGps: false,
      connected: false,
      profile: deviceStore.loadProfile(),
      trackingActive: false,
      gpsMessage: '',
      gpsError: false,
      unauthorized: false,
    });
    this.api = api;
    this.deviceStore = deviceStore;
    this._runnersMap = new Map();
    this._lastSentAt = 0;
    this._lastSentCoords = null;
    this._batteryPct = null;
  }

  async init() {
    const [route, runsData] = await Promise.all([
      this.api.getRoute(),
      this.api.getRuns().catch(() => ({ runs: [], bannerRuns: [] })),
    ]);
    const today = getTodayYmd();
    const allRuns = Array.isArray(runsData.runs) ? runsData.runs : [];
    const hasRaceToday = allRuns.some((r) => String(r.date || '').trim() === today);
    const bannerRun = Array.isArray(runsData.bannerRuns) ? runsData.bannerRuns[0] || null : null;
    this.setState({ route, bannerRun, hasRaceToday });
  }

  setConnected(connected) {
    this.setState({ connected });
  }

  setBatteryPct(pct) {
    this._batteryPct = pct;
  }

  applySnapshot(runnersList) {
    this._runnersMap.clear();
    for (const r of runnersList || []) {
      this._runnersMap.set(r.runnerId, r);
    }
    this._emitRunners();
  }

  upsertRunner(runner) {
    this._runnersMap.set(runner.runnerId, runner);
    this._emitRunners();
  }

  _emitRunners() {
    const sorted = Array.from(this._runnersMap.values()).sort((a, b) => {
      const aHas = a.hasLocation !== false && Number.isFinite(a.displayLat);
      const bHas = b.hasLocation !== false && Number.isFinite(b.displayLat);
      if (aHas !== bHas) return aHas ? -1 : 1;
      if (aHas && bHas) return b.distanceKm - a.distanceKm;
      return a.name.localeCompare(b.name);
    });
    this.setState({ runners: sorted });
  }

  selectRunner(runnerId) {
    this.setState({ selectedRunnerId: runnerId });
  }

  toggleRawGps() {
    this.setState({ showRawGps: !this.state.showRawGps });
  }

  saveProfile({ name, bib, color }) {
    const next = {
      ...this.state.profile,
      name: String(name || '').trim(),
      bib: String(bib || '').trim(),
      color: color || '#ff4d00',
    };
    this.deviceStore.saveProfile(next);
    this._lastSentAt = 0;
    this.setState({
      profile: next,
      gpsMessage: this.state.trackingActive ? `Tracking as ${next.name}` : this.state.gpsMessage,
    });
    return next;
  }

  setTrackingState(active, message = '', error = false) {
    if (!active) {
      this._lastSentAt = 0;
      this._lastSentCoords = null;
    }
    this.setState({ trackingActive: active, gpsMessage: message, gpsError: error });
  }

  async handlePosition({ latitude, longitude, accuracy, timestamp }) {
    const now = Date.now();
    if (this._lastSentCoords) {
      const dt = now - this._lastSentAt;
      const moved = haversineMeters(
        this._lastSentCoords.lat,
        this._lastSentCoords.lon,
        latitude,
        longitude
      );
      if (dt < MIN_SEND_INTERVAL_MS) return false;
      if (moved < MIN_MOVE_METERS && dt < HEARTBEAT_SEND_MS) return false;
    }

    this._lastSentAt = now;
    this._lastSentCoords = { lat: latitude, lon: longitude };

    const accText = Number.isFinite(accuracy) ? `±${Math.round(accuracy)}m` : '';
    const profile = this.state.profile;
    this.setState({
      gpsMessage: `Tracking as ${profile.name}${accText ? ` · GPS ${accText}` : ''}`,
      gpsError: false,
      selectedRunnerId: this.state.selectedRunnerId || profile.runnerId,
    });

    try {
      await this.api.sendLocation({
        runnerId: profile.runnerId,
        name: profile.name,
        bib: profile.bib || '',
        color: profile.color || '#ff4d00',
        lat: latitude,
        lon: longitude,
        accuracyMeters: Number.isFinite(accuracy) ? Math.round(accuracy) : null,
        batteryPct: this._batteryPct,
        timestamp: timestamp || now,
        source: 'device-gps',
      });
      return true;
    } catch (err) {
      if (err.status === 401) {
        this.setState({ unauthorized: true, trackingActive: false });
        return false;
      }
      this.setState({
        gpsMessage: 'Network offline — retrying on next GPS fix…',
        gpsError: true,
      });
      return false;
    }
  }

  async logout() {
    await this.api.logout().catch(() => {});
  }
}
