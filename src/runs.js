import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function makeRunCode(existingRuns) {
  for (let i = 0; i < 20; i++) {
    const candidate = `RUN-${crypto.randomInt(10000, 100000)}`;
    let taken = false;
    if (existingRuns) {
      for (const r of existingRuns.values()) {
        if (r.inviteCode === candidate) {
          taken = true;
          break;
        }
      }
    }
    if (!taken) return candidate;
  }
  return `RUN-${crypto.randomInt(10000, 100000)}`;
}

function todayLocalIso() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: process.env.RUN_TIMEZONE || 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function normalizeStages(stages, fallbackDate = '', fallbackDist = '', fallbackMapId = '') {
  if (Array.isArray(stages) && stages.length > 0) {
    return stages
      .map((s, idx) => ({
        id: String(s?.id || `stage-${idx + 1}`),
        date: String(s?.date || '').trim().slice(0, 20),
        distanceLabel: String(s?.distanceLabel || '').trim().slice(0, 24),
        mapId: String(s?.mapId || '').trim(),
      }))
      .filter((s) => s.mapId);
  }
  if (fallbackMapId) {
    return [
      {
        id: 'stage-1',
        date: String(fallbackDate || '').trim().slice(0, 20),
        distanceLabel: String(fallbackDist || '').trim().slice(0, 24),
        mapId: String(fallbackMapId).trim(),
      },
    ];
  }
  return [];
}

/**
 * Manages Runs created by ADM, their multi-date/multi-distance stages & maps,
 * QR invite codes, in-app banner visibility, and user subscriptions.
 */
export class RunManager {
  constructor({ storeFile, mapManager, userManager = null, db = null }) {
    this.storeFile = storeFile;
    this.mapManager = mapManager;
    this.userManager = userManager;
    this.db = db;
    this.runs = new Map(); // runId -> run
    this.activeRunId = null;
    if (!this.db?.enabled) {
      this._load();
      this._ensureDefaultRun();
    }
  }

  async init() {
    if (!this.db?.enabled) return;
    const { rows: runRows } = await this.db.query(
      'SELECT id, name, date, city, distance_label, map_id, invite_code, banner_active, status, is_active, stages, created_at FROM runs ORDER BY created_at ASC'
    );
    const { rows: subRows } = await this.db.query(
      'SELECT run_id, user_id, shown_name, bib, color, device_ids, stage_ids, subscribed_at, updated_at FROM run_subscriptions'
    );
    this.runs.clear();
    this.activeRunId = null;
    for (const r of runRows) {
      const stages = normalizeStages(r.stages, r.date, r.distance_label, r.map_id);
      const needsCodeMigration = !/^RUN-\d{5}$/.test(String(r.invite_code || ''));
      const inviteCode = needsCodeMigration ? makeRunCode(this.runs) : r.invite_code;
      const runObj = {
        id: r.id,
        name: r.name,
        date: r.date || '',
        city: r.city || '',
        distanceLabel: r.distance_label || '',
        mapId: r.map_id,
        stages,
        inviteCode,
        bannerActive: Boolean(r.banner_active),
        status: r.status || 'live',
        createdAt: Number(r.created_at),
        subscriptions: {},
      };
      this.runs.set(r.id, runObj);
      if (needsCodeMigration) {
        this.db.persist('runs.migrateCode', 'UPDATE runs SET invite_code = $1 WHERE id = $2', [
          inviteCode,
          r.id,
        ]);
      }
      if (r.is_active) this.activeRunId = r.id;
    }
    for (const s of subRows) {
      const run = this.runs.get(s.run_id);
      if (run) {
        run.subscriptions[s.user_id] = {
          userId: s.user_id,
          shownName: s.shown_name,
          bib: s.bib || '',
          color: s.color || '#ff4d00',
          deviceIds: Array.isArray(s.device_ids) ? s.device_ids : [],
          stageIds: Array.isArray(s.stage_ids) ? s.stage_ids : [],
          subscribedAt: Number(s.subscribed_at),
          updatedAt: Number(s.updated_at),
        };
      }
    }
    this._ensureDefaultRun();
    this.syncActiveByDate();
  }

  _persistRun(run) {
    if (this.db?.enabled) {
      this.db.persist(
        'runs.upsert',
        `INSERT INTO runs (id, name, date, city, distance_label, map_id, invite_code, banner_active, status, is_active, stages, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12)
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           date = EXCLUDED.date,
           city = EXCLUDED.city,
           distance_label = EXCLUDED.distance_label,
           map_id = EXCLUDED.map_id,
           banner_active = EXCLUDED.banner_active,
           status = EXCLUDED.status,
           is_active = EXCLUDED.is_active,
           stages = EXCLUDED.stages`,
        [
          run.id,
          run.name,
          run.date || '',
          run.city || '',
          run.distanceLabel || '',
          run.mapId,
          run.inviteCode,
          Boolean(run.bannerActive),
          run.status || 'live',
          run.id === this.activeRunId,
          JSON.stringify(run.stages || []),
          run.createdAt,
        ]
      );
    } else {
      this._save();
    }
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
      inviteCode: makeRunCode(this.runs),
      bannerActive: true,
      status: 'live',
      createdAt: Date.now(),
      subscriptions: {},
    });
    this.activeRunId = id;
    this._persistRun(this.runs.get(id));
  }

  syncActiveByDate() {
    const today = todayLocalIso();
    let matchedRun = null;
    let matchedStages = [];

    for (const run of this.runs.values()) {
      const stages = normalizeStages(run.stages, run.date, run.distanceLabel, run.mapId);
      const todayStages = stages.filter((s) => s.date === today);
      if (todayStages.length > 0) {
        matchedRun = run;
        matchedStages = todayStages;
        break;
      }
    }

    if (matchedRun) {
      const changed = this.activeRunId !== matchedRun.id;
      this.activeRunId = matchedRun.id;
      const validMapIds = matchedStages
        .map((s) => s.mapId)
        .filter((id) => this.mapManager?.maps?.has(id));
      if (validMapIds.length > 0) {
        if (this.mapManager.primaryMapId !== validMapIds[0]) {
          this.mapManager.setPrimaryMap(validMapIds[0]);
        }
        const openSet = new Set(validMapIds);
        for (const [mId, m] of this.mapManager.maps.entries()) {
          const shouldOpen = openSet.has(mId);
          if (Boolean(m.open) !== shouldOpen) {
            this.mapManager.setMapOpen(mId, shouldOpen);
          }
        }
      }
      if (changed && this.db?.enabled) {
        this.db.persist('runs.setActive', 'UPDATE runs SET is_active = (id = $1)', [matchedRun.id]);
      }
      return matchedRun.id;
    }

    if (this.activeRunId !== null) {
      this.activeRunId = null;
      if (this.db?.enabled) {
        this.db.persist('runs.clearActive', 'UPDATE runs SET is_active = FALSE');
      }
    }
    return null;
  }

  _formatRun(run, currentUserId = null) {
    const today = todayLocalIso();
    const stages = normalizeStages(run.stages, run.date, run.distanceLabel, run.mapId).map((s) => {
      const m = this.mapManager?.maps?.get(s.mapId);
      return {
        ...s,
        mapName: m?.name || '',
        totalKm: m ? Number((m.totalMeters / 1000).toFixed(2)) : 0,
        color: m?.color || '#ff4d00',
      };
    });
    const todayStages = stages.filter((s) => s.date === today);
    const primaryStage = todayStages[0] || stages[0];
    const map =
      (primaryStage?.mapId && this.mapManager?.maps?.get(primaryStage.mapId)) ||
      this.mapManager?.maps?.get(run.mapId) ||
      this.mapManager?.getPrimaryMap();
    const subs = Object.values(run.subscriptions || {});
    const mySub = currentUserId ? run.subscriptions?.[currentUserId] || null : null;
    const isLiveToday = todayStages.length > 0;
    const uniqueDates = Array.from(new Set(stages.map((s) => s.date).filter(Boolean)));
    const uniqueDists = Array.from(new Set(stages.map((s) => s.distanceLabel).filter(Boolean)));

    return {
      id: run.id,
      name: run.name,
      date: run.date || uniqueDates.join(' · ') || '',
      city: run.city || map?.city || '',
      distanceLabel: run.distanceLabel || uniqueDists.join(' · ') || map?.distanceLabel || '',
      totalKm: map ? Number((map.totalMeters / 1000).toFixed(2)) : 0,
      color: map?.color || '#ff4d00',
      mapId: primaryStage?.mapId || run.mapId,
      stages,
      inviteCode: run.inviteCode,
      bannerActive: Boolean(run.bannerActive),
      status: isLiveToday ? 'live' : run.status || 'upcoming',
      isActiveRun: isLiveToday || run.id === this.activeRunId,
      subscriberCount: subs.length,
      subscribers: subs.map((s) => ({
        userId: s.userId,
        shownName: s.shownName,
        bib: s.bib || '',
        color: s.color || '#ff4d00',
        photoUrl: this.userManager?.users?.get(s.userId)?.photoUrl || '',
        stageIds: Array.isArray(s.stageIds) ? s.stageIds : [],
      })),
      subscribed: Boolean(mySub),
      mySubscription: mySub ? { ...mySub } : null,
      createdAt: run.createdAt,
    };
  }

  listRuns(currentUserId = null) {
    this.syncActiveByDate();
    return Array.from(this.runs.values())
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((r) => this._formatRun(r, currentUserId));
  }

  getRun(runId, currentUserId = null) {
    this.syncActiveByDate();
    const r = this.runs.get(runId);
    return r ? this._formatRun(r, currentUserId) : null;
  }

  findByInviteCode(code, currentUserId = null) {
    const raw = String(code || '').trim().toUpperCase();
    if (!raw) return null;
    const normalized = /^RUN-/.test(raw) ? raw : `RUN-${raw}`;
    for (const r of this.runs.values()) {
      const codeUpper = String(r.inviteCode || '').toUpperCase();
      if (codeUpper === raw || codeUpper === normalized || r.id === code) {
        return this._formatRun(r, currentUserId);
      }
    }
    return null;
  }

  async _generateUniqueRunCode(maxAttempts = 5) {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const candidate = `RUN-${crypto.randomInt(10000, 100000)}`;
      let taken = false;
      for (const r of this.runs.values()) {
        if (r.inviteCode === candidate) {
          taken = true;
          break;
        }
      }
      if (taken) continue;
      if (this.db?.enabled) {
        const { rows } = await this.db.query(
          'SELECT 1 FROM runs WHERE invite_code = $1 LIMIT 1',
          [candidate]
        );
        if (rows.length > 0) continue;
      }
      return candidate;
    }
    throw new Error('Could not generate a unique run code. Please try again.');
  }

  async createRun({ name, date = '', city = '', distanceLabel = '', mapId, stages = [], bannerActive = true }) {
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('Run name is required.');

    const normalizedStages = normalizeStages(stages, date, distanceLabel, mapId || this.mapManager?.primaryMapId)
      .filter((s) => this.mapManager?.maps?.has(s.mapId));

    if (normalizedStages.length === 0) {
      throw new Error('At least one valid date/distance track is required.');
    }

    const firstStage = normalizedStages[0];
    const map = this.mapManager.maps.get(firstStage.mapId);
    const uniqueDates = Array.from(new Set(normalizedStages.map((s) => s.date).filter(Boolean)));
    const uniqueDists = Array.from(new Set(normalizedStages.map((s) => s.distanceLabel).filter(Boolean)));
    const id = `run-${crypto.randomBytes(5).toString('hex')}`;
    const inviteCode = await this._generateUniqueRunCode(5);
    const run = {
      id,
      name: cleanName.slice(0, 80),
      date: String(date || uniqueDates.join(' · ')).trim().slice(0, 60),
      city: String(city || map.city || '').trim().slice(0, 60),
      distanceLabel: String(distanceLabel || uniqueDists.join(' · ') || map.distanceLabel || '').trim().slice(0, 48),
      mapId: firstStage.mapId,
      stages: normalizedStages,
      inviteCode,
      bannerActive: Boolean(bannerActive),
      status: 'upcoming',
      createdAt: Date.now(),
      subscriptions: {},
    };
    this.runs.set(id, run);
    this._persistRun(run);
    this.syncActiveByDate();
    return this._formatRun(run);
  }

  updateRun(runId, { name, date, city, distanceLabel, mapId, stages, bannerActive }) {
    const run = this.runs.get(runId);
    if (!run) throw new Error('Run not found.');

    if (typeof name === 'string' && name.trim()) {
      run.name = name.trim().slice(0, 80);
    }

    const nextStages = Array.isArray(stages)
      ? normalizeStages(stages, date || run.date, distanceLabel || run.distanceLabel, mapId || run.mapId)
          .filter((s) => this.mapManager?.maps?.has(s.mapId))
      : run.stages;

    if (Array.isArray(nextStages) && nextStages.length > 0) {
      run.stages = nextStages;
      run.mapId = nextStages[0].mapId;
      const uniqueDates = Array.from(new Set(nextStages.map((s) => s.date).filter(Boolean)));
      const uniqueDists = Array.from(new Set(nextStages.map((s) => s.distanceLabel).filter(Boolean)));
      run.date = String(date ?? uniqueDates.join(' · ')).trim().slice(0, 60);
      run.distanceLabel = String(distanceLabel ?? uniqueDists.join(' · ')).trim().slice(0, 48);
    } else {
      if (typeof date === 'string') run.date = date.trim().slice(0, 60);
      if (typeof distanceLabel === 'string') run.distanceLabel = distanceLabel.trim().slice(0, 48);
      if (mapId && this.mapManager?.maps?.has(mapId)) run.mapId = mapId;
    }

    if (typeof city === 'string') run.city = city.trim().slice(0, 60);
    if (typeof bannerActive === 'boolean') run.bannerActive = bannerActive;

    this._persistRun(run);
    this.syncActiveByDate();
    return this._formatRun(run);
  }

  setActiveRun(runId) {
    const run = this.runs.get(runId);
    if (!run) throw new Error('Run not found.');
    this.activeRunId = runId;
    if (run.mapId && this.mapManager?.maps?.has(run.mapId)) {
      this.mapManager.setPrimaryMap(run.mapId);
    }
    if (this.db?.enabled) {
      this.db.persist('runs.setActive', 'UPDATE runs SET is_active = (id = $1)', [runId]);
    } else {
      this._save();
    }
    return this._formatRun(run);
  }

  toggleBanner(runId, bannerActive) {
    const run = this.runs.get(runId);
    if (!run) throw new Error('Run not found.');
    run.bannerActive = Boolean(bannerActive);
    this._persistRun(run);
    return this._formatRun(run);
  }

  deleteRun(runId) {
    if (!this.runs.has(runId)) throw new Error('Run not found.');
    if (this.runs.size <= 1) throw new Error('Cannot delete the only remaining run.');
    this.runs.delete(runId);
    if (this.activeRunId === runId) {
      this.activeRunId = this.runs.keys().next().value;
    }
    if (this.db?.enabled) {
      this.db.persist('runs.delete', 'DELETE FROM runs WHERE id = $1', [runId]);
      if (this.activeRunId) {
        this.db.persist('runs.setActive', 'UPDATE runs SET is_active = (id = $1)', [this.activeRunId]);
      }
    } else {
      this._save();
    }
    return true;
  }

  /**
   * Subscribe (or update subscription) for a user on a specific run.
   * Users choose their shown name, optional bib/color, and which of their devices to track.
   */
  subscribeUser(
    runId,
    userId,
    { shownName, bib = '', color = '#ff4d00', deviceIds = [], stageIds = [] } = {}
  ) {
    const run = this.runs.get(runId);
    if (!run) throw new Error('Run not found.');
    const cleanName = String(shownName || '').trim();
    if (!cleanName) throw new Error('Shown name is required.');
    const cleanDevices = Array.isArray(deviceIds)
      ? Array.from(new Set(deviceIds.map((d) => String(d || '').trim()).filter(Boolean)))
      : [];
    const cleanStages = Array.isArray(stageIds)
      ? Array.from(new Set(stageIds.map((s) => String(s || '').trim()).filter(Boolean)))
      : [];

    run.subscriptions[userId] = {
      userId,
      shownName: cleanName.slice(0, 60),
      bib: String(bib || '').trim().slice(0, 16),
      color: typeof color === 'string' && color.trim() ? color.trim() : '#ff4d00',
      deviceIds: cleanDevices,
      stageIds: cleanStages,
      subscribedAt: run.subscriptions[userId]?.subscribedAt || Date.now(),
      updatedAt: Date.now(),
    };

    const runStages = normalizeStages(run.stages, run.date, run.distanceLabel, run.mapId);
    const chosenStage =
      runStages.find((s) => cleanStages.includes(s.id) && s.date === todayLocalIso()) ||
      runStages.find((s) => cleanStages.includes(s.id)) ||
      runStages[0];
    const targetMapId = chosenStage?.mapId || run.mapId;

    // Assign each selected device to the chosen distance's map so snapping uses that track
    if (this.mapManager && targetMapId) {
      for (const devId of cleanDevices) {
        try {
          this.mapManager.assignDevice(devId, targetMapId);
        } catch {
          // Ignore if map not open
        }
      }
    }

    const sub = run.subscriptions[userId];
    if (this.db?.enabled) {
      this.db.persist(
        'run_subscriptions.upsert',
        `INSERT INTO run_subscriptions (run_id, user_id, shown_name, bib, color, device_ids, stage_ids, subscribed_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9)
         ON CONFLICT (run_id, user_id) DO UPDATE SET
           shown_name = EXCLUDED.shown_name,
           bib = EXCLUDED.bib,
           color = EXCLUDED.color,
           device_ids = EXCLUDED.device_ids,
           stage_ids = EXCLUDED.stage_ids,
           updated_at = EXCLUDED.updated_at`,
        [
          runId,
          userId,
          sub.shownName,
          sub.bib,
          sub.color,
          JSON.stringify(sub.deviceIds),
          JSON.stringify(sub.stageIds),
          sub.subscribedAt,
          sub.updatedAt,
        ]
      );
    } else {
      this._save();
    }
    return this._formatRun(run, userId);
  }

  unsubscribeUser(runId, userId) {
    const run = this.runs.get(runId);
    if (!run) throw new Error('Run not found.');
    delete run.subscriptions[userId];
    if (this.db?.enabled) {
      this.db.persist(
        'run_subscriptions.delete',
        'DELETE FROM run_subscriptions WHERE run_id = $1 AND user_id = $2',
        [runId, userId]
      );
    } else {
      this._save();
    }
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
