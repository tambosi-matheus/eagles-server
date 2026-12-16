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
export class TrainingManager {
  constructor({ storeFile }) {
    this.storeFile = storeFile;
    this.plans = new Map(); // userId -> plan
    this._load();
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
    } catch {
      // Start fresh if corrupt
    }
  }

  _save() {
    if (!this.storeFile) return;
    fs.mkdirSync(path.dirname(this.storeFile), { recursive: true });
    fs.writeFileSync(
      this.storeFile,
      JSON.stringify({ plans: Array.from(this.plans.values()) }, null, 2),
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
    this._save();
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
    this._save();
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
      this._save();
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
    this._save();
    return { plan: this.getPlan(userId), workout: { ...found } };
  }
}
