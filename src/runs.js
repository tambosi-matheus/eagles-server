import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function makeInviteCode(name = 'RUN') {
  const prefix = String(name)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '')
    .slice(0, 6) || 'EAGLES';
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${prefix}-${rand}`;
}

/**
 * Manages Runs created by ADM, their associated track/map ID, QR invite codes,
 * in-app banner visibility, and user subscriptions (which devices + shown name).
 */
export class RunManager {
  constructor({ storeFile, mapManager }) {
    this.storeFile = storeFile;
    this.mapManager = mapManager;
    this.runs = new Map(); // runId -> run
    this.activeRunId = null;
    this._load();
    this._ensureDefaultRun();
  }

  _load() {
    if (!this.storeFile || !fs.existsSync(this.storeFile)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.storeFile, 'utf8'));
      const list = Array.isArray(raw.runs) ? raw.runs : [];
      for (const r of list) {
        if (r && r.id) {
          this.runs.set(r.id, {
            ...r,
            subscriptions: r.subscriptions && typeof r.subscriptions === 'object' ? r.subscriptions : {},
          });
        }
      }
      if (raw.activeRunId && this.runs.has(raw.activeRunId)) {
        this.activeRunId = raw.activeRunId;
      }
    } catch {
      // Start fresh if corrupt
    }
  }

  _save() {
    if (!this.storeFile) return;
    fs.mkdirSync(path.dirname(this.storeFile), { recursive: true });
    fs.writeFileSync(
      this.storeFile,
      JSON.stringify(
        {
          activeRunId: this.activeRunId,
          runs: Array.from(this.runs.values()),
        },
        null,
        2
      ),
      'utf8'
    );
  }

  _ensureDefaultRun() {
    if (this.runs.size > 0) {
      if (!this.activeRunId) {
        this.activeRunId = this.runs.keys().next().value;
      }
      return;
    }
    const primary = this.mapManager?.getPrimaryMap();
    if (!primary) return;

    const id = 'run-default';
    this.runs.set(id, {
      id,
      name: primary.name || 'Eagles Run',
      date: '',
      city: primary.city || 'Curitiba',
      distanceLabel: primary.distanceLabel || `${(primary.totalMeters / 1000).toFixed(0)}k`,
      mapId: primary.id,
      inviteCode: makeInviteCode(primary.distanceLabel || 'EAGLES'),
      bannerActive: true,
      status: 'live',
      createdAt: Date.now(),
      subscriptions: {},
    });
    this.activeRunId = id;
    this._save();
  }

  _formatRun(run, currentUserId = null) {
    const map = this.mapManager?.maps?.get(run.mapId) || this.mapManager?.getPrimaryMap();
    const subs = Object.values(run.subscriptions || {});
    const mySub = currentUserId ? run.subscriptions?.[currentUserId] || null : null;
    return {
      id: run.id,
      name: run.name,
      date: run.date || '',
      city: run.city || map?.city || '',
      distanceLabel: run.distanceLabel || map?.distanceLabel || '',
      totalKm: map ? Number((map.totalMeters / 1000).toFixed(2)) : 0,
      color: map?.color || '#ff4d00',
      mapId: run.mapId,
      inviteCode: run.inviteCode,
      bannerActive: Boolean(run.bannerActive),
      status: run.status || 'upcoming',
      isActiveRun: run.id === this.activeRunId,
      subscriberCount: subs.length,
      subscribed: Boolean(mySub),
      mySubscription: mySub ? { ...mySub } : null,
      createdAt: run.createdAt,
    };
  }

  listRuns(currentUserId = null) {
    return Array.from(this.runs.values())
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((r) => this._formatRun(r, currentUserId));
  }

  getRun(runId, currentUserId = null) {
    const r = this.runs.get(runId);
    return r ? this._formatRun(r, currentUserId) : null;
  }

  findByInviteCode(code, currentUserId = null) {
    const needle = String(code || '').trim().toUpperCase();
    if (!needle) return null;
    for (const r of this.runs.values()) {
      if (r.inviteCode.toUpperCase() === needle || r.id === code) {
        return this._formatRun(r, currentUserId);
      }
    }
    return null;
  }

  createRun({ name, date = '', city = '', distanceLabel = '', mapId, bannerActive = true }) {
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('Run name is required.');
    const resolvedMapId = mapId || this.mapManager?.primaryMapId;
    if (!resolvedMapId || !this.mapManager?.maps?.has(resolvedMapId)) {
      throw new Error('A valid track/map is required.');
    }

    const map = this.mapManager.maps.get(resolvedMapId);
    const id = `run-${crypto.randomBytes(5).toString('hex')}`;
    const run = {
      id,
      name: cleanName.slice(0, 80),
      date: String(date || '').trim().slice(0, 40),
      city: String(city || map.city || '').trim().slice(0, 60),
      distanceLabel: String(distanceLabel || map.distanceLabel || '').trim().slice(0, 24),
      mapId: resolvedMapId,
      inviteCode: makeInviteCode(cleanName),
      bannerActive: Boolean(bannerActive),
      status: 'live',
      createdAt: Date.now(),
      subscriptions: {},
    };
    this.runs.set(id, run);
    this.activeRunId = id;
    this.mapManager.setPrimaryMap(resolvedMapId);
    this._save();
    return this._formatRun(run);
  }

  setActiveRun(runId) {
    const run = this.runs.get(runId);
    if (!run) throw new Error('Run not found.');
    this.activeRunId = runId;
    if (run.mapId && this.mapManager?.maps?.has(run.mapId)) {
      this.mapManager.setPrimaryMap(run.mapId);
    }
    this._save();
    return this._formatRun(run);
  }

  toggleBanner(runId, bannerActive) {
    const run = this.runs.get(runId);
    if (!run) throw new Error('Run not found.');
    run.bannerActive = Boolean(bannerActive);
    this._save();
    return this._formatRun(run);
  }

  deleteRun(runId) {
    if (!this.runs.has(runId)) throw new Error('Run not found.');
    if (this.runs.size <= 1) throw new Error('Cannot delete the only remaining run.');
    this.runs.delete(runId);
    if (this.activeRunId === runId) {
      this.activeRunId = this.runs.keys().next().value;
    }
    this._save();
    return true;
  }

  /**
   * Subscribe (or update subscription) for a user on a specific run.
   * Users choose their shown name, optional bib/color, and which of their devices to track.
   */
  subscribeUser(runId, userId, { shownName, bib = '', color = '#ff4d00', deviceIds = [] } = {}) {
    const run = this.runs.get(runId);
    if (!run) throw new Error('Run not found.');
    const cleanName = String(shownName || '').trim();
    if (!cleanName) throw new Error('Shown name is required.');
    const cleanDevices = Array.isArray(deviceIds)
      ? Array.from(new Set(deviceIds.map((d) => String(d || '').trim()).filter(Boolean)))
      : [];

    run.subscriptions[userId] = {
      userId,
      shownName: cleanName.slice(0, 60),
      bib: String(bib || '').trim().slice(0, 16),
      color: typeof color === 'string' && color.trim() ? color.trim() : '#ff4d00',
      deviceIds: cleanDevices,
      subscribedAt: run.subscriptions[userId]?.subscribedAt || Date.now(),
      updatedAt: Date.now(),
    };

    // Assign each selected device to this run's map so snapping uses the run's track
    if (this.mapManager && run.mapId) {
      for (const devId of cleanDevices) {
        try {
          this.mapManager.assignDevice(devId, run.mapId);
        } catch {
          // Ignore if map not open
        }
      }
    }

    this._save();
    return this._formatRun(run, userId);
  }

  unsubscribeUser(runId, userId) {
    const run = this.runs.get(runId);
    if (!run) throw new Error('Run not found.');
    delete run.subscriptions[userId];
    this._save();
    return this._formatRun(run, userId);
  }

  /**
   * Find the active subscription metadata for a deviceId (used when ingesting GPS pings).
   */
  findSubscriptionForDevice(deviceId) {
    // Prefer the active run first
    const ordered = [];
    if (this.activeRunId && this.runs.has(this.activeRunId)) {
      ordered.push(this.runs.get(this.activeRunId));
    }
    for (const r of this.runs.values()) {
      if (r.id !== this.activeRunId) ordered.push(r);
    }

    for (const run of ordered) {
      for (const sub of Object.values(run.subscriptions || {})) {
        if (Array.isArray(sub.deviceIds) && sub.deviceIds.includes(deviceId)) {
          return { run, subscription: sub };
        }
      }
    }
    return null;
  }
}
