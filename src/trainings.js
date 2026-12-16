import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const WORKOUT_TYPES = [
  'easy',
  'tempo',
  'intervals',
  'long',
  'recovery',
  'race',
  'rest',
];

function sanitizeType(type) {
  const clean = String(type || 'easy').trim().toLowerCase();
  return WORKOUT_TYPES.includes(clean) ? clean : 'easy';
}

function getMondayIso(dateStr) {
  const d = dateStr ? new Date(`${dateStr}T12:00:00Z`) : new Date();
  if (Number.isNaN(d.getTime())) {
    const now = new Date();
    const day = now.getUTCDay();
    const diff = day === 0 ? -6 : 1 - day;
    now.setUTCDate(now.getUTCDate() + diff);
    return now.toISOString().slice(0, 10);
  }
  const day = d.getUTCDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setUTCDate(d.getUTCDate() + diff);
  return d.toISOString().slice(0, 10);
}

const STEP_KINDS = ['warmup', 'run', 'walk', 'rest', 'cooldown'];

function normalizeBlocks(rawBlocks) {
  if (!Array.isArray(rawBlocks)) return [];
  return rawBlocks
    .slice(0, 25)
    .map((b) => {
      if (!b || typeof b !== 'object') return null;
      const repeat = Math.max(1, Math.min(50, Math.round(Number(b.repeat) || 1)));
      const rawSteps = Array.isArray(b.steps) ? b.steps : [];
      const steps = rawSteps
        .slice(0, 10)
        .map((s) => {
          if (!s || typeof s !== 'object') return null;
          const kind = STEP_KINDS.includes(String(s.kind || '').toLowerCase())
            ? String(s.kind).toLowerCase()
            : 'run';
          return {
            id: String(s.id || `st-${crypto.randomBytes(3).toString('hex')}`),
            kind,
            amount: String(s.amount || '').trim().slice(0, 32),
            paceTarget: String(s.paceTarget || '').trim().slice(0, 48),
            note: String(s.note || '').trim().slice(0, 64),
          };
        })
        .filter((s) => s && (s.amount || s.paceTarget || s.note));
      if (steps.length === 0) return null;
      return {
        id: String(b.id || `blk-${crypto.randomBytes(3).toString('hex')}`),
        repeat,
        steps,
      };
    })
    .filter(Boolean);
}

function normalizeWorkout(input = {}, existing = null) {
  const type = sanitizeType(input.type ?? existing?.type ?? 'easy');
  const distanceKm =
    type === 'rest'
      ? 0
      : Math.max(0, Number(input.distanceKm ?? existing?.distanceKm ?? 0) || 0);
  const durationMin = Math.max(
    0,
    Number(input.durationMin ?? existing?.durationMin ?? 0) || 0
  );
  const date = String(input.date ?? existing?.date ?? new Date().toISOString().slice(0, 10)).slice(
    0,
    10
  );

  return {
    id: existing?.id || input.id || `wk-${crypto.randomBytes(4).toString('hex')}`,
    date,
    title: String(input.title ?? existing?.title ?? 'Treino').trim().slice(0, 80) || 'Treino',
    type,
    distanceKm: Number(distanceKm.toFixed(2)),
    targetPace: String(input.targetPace ?? existing?.targetPace ?? '').trim().slice(0, 32),
    durationMin,
    description: String(input.description ?? existing?.description ?? '').trim().slice(0, 600),
    blocks:
      input.blocks !== undefined
        ? normalizeBlocks(input.blocks)
        : Array.isArray(existing?.blocks)
          ? existing.blocks
          : [],
    completed: Boolean(input.completed ?? existing?.completed ?? false),
    completedAt: existing?.completedAt ?? null,
    notes: String(input.notes ?? existing?.notes ?? '').trim().slice(0, 400),
  };
}

/**
 * File-backed per-user training plans (Runna-style weekly & daily workouts).
 * Admins can create/edit plans and workouts for any user; runners can view and mark workouts completed.
 */
const DEFAULT_TEMPLATES = [
  {
    id: 'tpl-1000-500-prog',
    label: '1000m + 500m Prog.',
    title: 'Intervalado 1000m + 500m Progressivo',
    type: 'intervals',
    description: '',
    blocks: [
      { id: 'blk-d1', repeat: 1, steps: [{ id: 'st-d1', kind: 'warmup', amount: "10'" }] },
      {
        id: 'blk-d2',
        repeat: 2,
        steps: [
          { id: 'st-d2', kind: 'run', amount: '1000m', paceTarget: '58" / volta' },
          { id: 'st-d3', kind: 'rest', amount: '250m' },
        ],
      },
      { id: 'blk-d3', repeat: 1, steps: [{ id: 'st-d4', kind: 'rest', amount: "2'" }] },
      {
        id: 'blk-d4',
        repeat: 4,
        steps: [
          { id: 'st-d5', kind: 'run', amount: '500m', paceTarget: '55" a 52" / volta' },
          { id: 'st-d6', kind: 'rest', amount: "1'" },
        ],
      },
      { id: 'blk-d5', repeat: 1, steps: [{ id: 'st-d7', kind: 'cooldown', amount: "10'" }] },
    ],
  },
  {
    id: 'tpl-2km-8x300',
    label: '2km + 8x300m',
    title: 'Ritmo 2km + 8x300m Forte',
    type: 'intervals',
    description: '',
    blocks: [
      { id: 'blk-e1', repeat: 1, steps: [{ id: 'st-e1', kind: 'warmup', amount: "10'" }] },
      {
        id: 'blk-e2',
        repeat: 1,
        steps: [{ id: 'st-e2', kind: 'run', amount: '2000m', paceTarget: "1'00 / volta" }],
      },
      {
        id: 'blk-e3',
        repeat: 1,
        steps: [{ id: 'st-e3', kind: 'rest', amount: '2\'30"', note: 'Parada' }],
      },
      {
        id: 'blk-e4',
        repeat: 8,
        steps: [
          { id: 'st-e4', kind: 'run', amount: '300m', paceTarget: '55" / volta' },
          { id: 'st-e5', kind: 'walk', amount: '50"' },
        ],
      },
      { id: 'blk-e5', repeat: 1, steps: [{ id: 'st-e6', kind: 'cooldown', amount: "10'" }] },
    ],
  },
  {
    id: 'tpl-6x800-trote',
    label: '6x800m Trote',
    title: '6x800m + Caminhada + Trote Leve',
    type: 'intervals',
    description: '',
    blocks: [
      { id: 'blk-f1', repeat: 1, steps: [{ id: 'st-f1', kind: 'warmup', amount: "10'" }] },
      {
        id: 'blk-f2',
        repeat: 6,
        steps: [
          { id: 'st-f2', kind: 'run', amount: '800m', paceTarget: '58" / volta' },
          { id: 'st-f3', kind: 'walk', amount: '100m' },
          { id: 'st-f4', kind: 'rest', amount: '100m', note: 'Trote Leve' },
        ],
      },
      { id: 'blk-f3', repeat: 1, steps: [{ id: 'st-f5', kind: 'cooldown', amount: "10'" }] },
    ],
  },
];

export class TrainingManager {
  constructor({ storeFile, db = null }) {
    this.storeFile = storeFile;
    this.db = db;
    this.plans = new Map(); // userId -> plan
    this.templates = new Map(); // templateId -> template
    if (!this.db?.enabled) {
      this._load();
      this._ensureDefaultTemplates();
    }
  }

  async init() {
    if (!this.db?.enabled) return;
    const { rows } = await this.db.query(
      'SELECT user_id, goal, weekly_target_km, weeks, updated_at FROM training_plans'
    );
    this.plans.clear();
    for (const r of rows) {
      this.plans.set(r.user_id, {
        userId: r.user_id,
        goal: String(r.goal || 'Plano Eagles Run Club'),
        weeklyTargetKm: Number(r.weekly_target_km || 0),
        updatedAt: Number(r.updated_at || Date.now()),
        weeks: Array.isArray(r.weeks) ? r.weeks : [],
      });
    }

    const tplRes = await this.db.query(
      'SELECT id, label, title, type, description, blocks, updated_at FROM training_templates ORDER BY updated_at ASC'
    );
    this.templates.clear();
    for (const r of tplRes.rows) {
      this.templates.set(r.id, {
        id: r.id,
        label: String(r.label || r.title || 'Modelo'),
        title: String(r.title || r.label || 'Modelo'),
        type: sanitizeType(r.type || 'intervals'),
        description: String(r.description || ''),
        blocks: Array.isArray(r.blocks) ? r.blocks : [],
        updatedAt: Number(r.updated_at || Date.now()),
      });
    }
    this._ensureDefaultTemplates();
  }

  _ensureDefaultTemplates() {
    if (this.templates.size > 0) return;
    const now = Date.now();
    for (const tpl of DEFAULT_TEMPLATES) {
      const item = {
        ...tpl,
        blocks: normalizeBlocks(tpl.blocks),
        updatedAt: now,
      };
      this.templates.set(item.id, item);
      this._persistTemplate(item);
    }
  }

  _persistTemplate(tpl) {
    if (this.db?.enabled) {
      this.db.persist(
        'training_templates.upsert',
        `INSERT INTO training_templates (id, label, title, type, description, blocks, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
         ON CONFLICT (id) DO UPDATE SET
           label = EXCLUDED.label,
           title = EXCLUDED.title,
           type = EXCLUDED.type,
           description = EXCLUDED.description,
           blocks = EXCLUDED.blocks,
           updated_at = EXCLUDED.updated_at`,
        [tpl.id, tpl.label, tpl.title, tpl.type, tpl.description || '', JSON.stringify(tpl.blocks || []), tpl.updatedAt]
      );
    } else {
      this._save();
    }
  }

  _deleteTemplateDb(id) {
    if (this.db?.enabled) {
      this.db.persist('training_templates.delete', 'DELETE FROM training_templates WHERE id = $1', [id]);
    } else {
      this._save();
    }
  }

  _persistPlan(plan) {
    if (this.db?.enabled) {
      this.db.persist(
        'training_plans.upsert',
        `INSERT INTO training_plans (user_id, goal, weekly_target_km, weeks, updated_at)
         VALUES ($1, $2, $3, $4::jsonb, $5)
         ON CONFLICT (user_id) DO UPDATE SET
           goal = EXCLUDED.goal,
           weekly_target_km = EXCLUDED.weekly_target_km,
           weeks = EXCLUDED.weeks,
           updated_at = EXCLUDED.updated_at`,
        [plan.userId, plan.goal, plan.weeklyTargetKm || 0, JSON.stringify(plan.weeks || []), plan.updatedAt]
      );
    } else {
      this._save();
    }
  }

  _load() {
    if (!this.storeFile || !fs.existsSync(this.storeFile)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.storeFile, 'utf8'));
      const list = Array.isArray(raw.plans) ? raw.plans : [];
      for (const p of list) {
        if (p && p.userId) {
          this.plans.set(p.userId, {
            userId: p.userId,
            goal: String(p.goal || ''),
            weeklyTargetKm: Number(p.weeklyTargetKm || 0),
            updatedAt: p.updatedAt || Date.now(),
            weeks: Array.isArray(p.weeks) ? p.weeks : [],
          });
        }
      }
      const tpls = Array.isArray(raw.templates) ? raw.templates : [];
      for (const t of tpls) {
        if (t && t.id) {
          this.templates.set(t.id, {
            id: String(t.id),
            label: String(t.label || t.title || 'Modelo'),
            title: String(t.title || t.label || 'Modelo'),
            type: sanitizeType(t.type || 'intervals'),
            description: String(t.description || ''),
            blocks: normalizeBlocks(t.blocks),
            updatedAt: t.updatedAt || Date.now(),
          });
        }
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
          plans: Array.from(this.plans.values()),
          templates: Array.from(this.templates.values()),
        },
        null,
        2
      ),
      'utf8'
    );
  }

  _ensurePlan(userId) {
    let plan = this.plans.get(userId);
    if (!plan) {
      plan = {
        userId,
        goal: 'Plano Eagles Run Club',
        weeklyTargetKm: 0,
        updatedAt: Date.now(),
        weeks: [],
      };
      this.plans.set(userId, plan);
    }
    return plan;
  }

  _sortPlan(plan) {
    plan.weeks.sort((a, b) => a.weekNumber - b.weekNumber);
    for (const w of plan.weeks) {
      w.workouts.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    }
  }

  getPlan(userId) {
    const existing = this.plans.get(userId);
    if (!existing) {
      return {
        userId,
        goal: 'Plano Eagles Run Club',
        weeklyTargetKm: 0,
        updatedAt: null,
        weeks: [],
      };
    }
    this._sortPlan(existing);
    return JSON.parse(JSON.stringify(existing));
  }

  upsertPlan(userId, { goal, weeklyTargetKm } = {}) {
    if (!userId) throw new Error('userId is required');
    const plan = this._ensurePlan(userId);
    if (goal !== undefined) {
      plan.goal = String(goal).trim().slice(0, 100) || 'Plano Eagles Run Club';
    }
    if (weeklyTargetKm !== undefined) {
      plan.weeklyTargetKm = Math.max(0, Number(weeklyTargetKm) || 0);
    }
    plan.updatedAt = Date.now();
    this._persistPlan(plan);
    return this.getPlan(userId);
  }

  upsertWorkout(userId, { weekId, weekNumber, weekTitle, weekStartDate, workout } = {}) {
    if (!userId) throw new Error('userId is required');
    if (!workout || typeof workout !== 'object') throw new Error('workout payload is required');

    const plan = this._ensurePlan(userId);
    const num = Math.max(1, Number(weekNumber) || 1);
    let week =
      (weekId && plan.weeks.find((w) => w.id === weekId)) ||
      plan.weeks.find((w) => w.weekNumber === num);

    if (!week) {
      week = {
        id: `week-${crypto.randomBytes(4).toString('hex')}`,
        weekNumber: num,
        title: String(weekTitle || `Semana ${num}`).trim().slice(0, 80),
        startDate: getMondayIso(weekStartDate || workout.date),
        workouts: [],
      };
      plan.weeks.push(week);
    } else {
      if (weekTitle !== undefined && String(weekTitle).trim()) {
        week.title = String(weekTitle).trim().slice(0, 80);
      }
      if (weekStartDate) {
        week.startDate = getMondayIso(weekStartDate);
      }
    }

    const idx = workout.id ? week.workouts.findIndex((w) => w.id === workout.id) : -1;
    let saved;
    if (idx >= 0) {
      saved = normalizeWorkout(workout, week.workouts[idx]);
      week.workouts[idx] = saved;
    } else {
      saved = normalizeWorkout(workout, null);
      week.workouts.push(saved);
    }

    plan.updatedAt = Date.now();
    this._sortPlan(plan);
    this._persistPlan(plan);
    return { plan: this.getPlan(userId), weekId: week.id, workout: saved };
  }

  deleteWorkout(userId, { weekId, workoutId } = {}) {
    const plan = this.plans.get(userId);
    if (!plan) return { deleted: false, plan: this.getPlan(userId) };

    let deleted = false;
    for (const week of plan.weeks) {
      if (weekId && week.id !== weekId) continue;
      const before = week.workouts.length;
      week.workouts = week.workouts.filter((w) => w.id !== workoutId);
      if (week.workouts.length !== before) {
        deleted = true;
      }
    }
    plan.weeks = plan.weeks.filter((w) => w.workouts.length > 0);
    if (deleted) {
      plan.updatedAt = Date.now();
      this._persistPlan(plan);
    }
    return { deleted, plan: this.getPlan(userId) };
  }

  toggleWorkoutCompleted(userId, { weekId, workoutId, completed, notes } = {}) {
    const plan = this.plans.get(userId);
    if (!plan) throw new Error('Training plan not found');

    let found = null;
    for (const week of plan.weeks) {
      if (weekId && week.id !== weekId) continue;
      const w = week.workouts.find((item) => item.id === workoutId);
      if (w) {
        found = w;
        break;
      }
    }
    if (!found) throw new Error('Workout not found');

    const nextCompleted = completed !== undefined ? Boolean(completed) : !found.completed;
    found.completed = nextCompleted;
    found.completedAt = nextCompleted ? Date.now() : null;
    if (notes !== undefined) {
      found.notes = String(notes).trim().slice(0, 400);
    }

    plan.updatedAt = Date.now();
    this._persistPlan(plan);
    return { plan: this.getPlan(userId), workout: { ...found } };
  }

  listTemplates() {
    return Array.from(this.templates.values()).map((t) => ({
      ...t,
      blocks: Array.isArray(t.blocks) ? t.blocks : [],
    }));
  }

  upsertTemplate(input = {}) {
    const id = input.id && this.templates.has(input.id)
      ? input.id
      : `tpl-${crypto.randomBytes(4).toString('hex')}`;
    const existing = this.templates.get(id);
    const title = String(input.title ?? existing?.title ?? '').trim().slice(0, 80) || 'Modelo de Treino';
    const label = String(input.label ?? existing?.label ?? title).trim().slice(0, 40) || title.slice(0, 40);
    const saved = {
      id,
      label,
      title,
      type: sanitizeType(input.type ?? existing?.type ?? 'intervals'),
      description: String(input.description ?? existing?.description ?? '').trim().slice(0, 600),
      blocks: input.blocks !== undefined ? normalizeBlocks(input.blocks) : existing?.blocks || [],
      updatedAt: Date.now(),
    };
    this.templates.set(id, saved);
    this._persistTemplate(saved);
    return { template: saved, templates: this.listTemplates() };
  }

  deleteTemplate(id) {
    const existed = this.templates.delete(id);
    if (existed) {
      this._deleteTemplateDb(id);
    }
    return { deleted: existed, templates: this.listTemplates() };
  }
}
