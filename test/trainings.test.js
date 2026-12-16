import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TrainingManager } from '../src/trainings.js';

test('TrainingManager creates, edits, completes, deletes, and persists user workouts', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eagles-trainings-'));
  const storeFile = path.join(tmpDir, 'trainings.json');

  const tm = new TrainingManager({ storeFile });
  const empty = tm.getPlan('user-1');
  assert.equal(empty.userId, 'user-1');
  assert.equal(empty.weeks.length, 0);

  const updatedPlan = tm.upsertPlan('user-1', {
    goal: 'Maratona de Curitiba 2026',
    weeklyTargetKm: 42,
  });
  assert.equal(updatedPlan.goal, 'Maratona de Curitiba 2026');
  assert.equal(updatedPlan.weeklyTargetKm, 42);

  const added = tm.upsertWorkout('user-1', {
    weekNumber: 1,
    weekTitle: 'Semana 1 · Base',
    workout: {
      date: '2026-12-16',
      title: 'Intervalado 6x1km',
      type: 'intervals',
      distanceKm: 10,
      targetPace: '4:30/km',
      durationMin: 50,
      description: '2km aquecimento + 6x1km @ 4:30/km + 2km desaquecimento',
    },
  });
  assert.equal(added.plan.weeks.length, 1);
  assert.equal(added.plan.weeks[0].workouts.length, 1);
  assert.equal(added.workout.type, 'intervals');

  // Edit existing workout
  const edited = tm.upsertWorkout('user-1', {
    weekId: added.weekId,
    weekNumber: 1,
    workout: {
      id: added.workout.id,
      date: '2026-12-16',
      title: 'Intervalado 8x1km',
      type: 'intervals',
      distanceKm: 12,
      targetPace: '4:25/km',
    },
  });
  assert.equal(edited.plan.weeks[0].workouts.length, 1);
  assert.equal(edited.workout.distanceKm, 12);
  assert.equal(edited.workout.title, 'Intervalado 8x1km');

  // Toggle completed
  const done = tm.toggleWorkoutCompleted('user-1', {
    weekId: added.weekId,
    workoutId: added.workout.id,
    completed: true,
    notes: 'Sensação ótima!',
  });
  assert.equal(done.workout.completed, true);
  assert.equal(done.workout.notes, 'Sensação ótima!');
  assert.ok(done.workout.completedAt);

  // Reload from disk
  const reloaded = new TrainingManager({ storeFile });
  const persisted = reloaded.getPlan('user-1');
  assert.equal(persisted.goal, 'Maratona de Curitiba 2026');
  assert.equal(persisted.weeks[0].workouts[0].completed, true);

  // Delete workout
  const removed = reloaded.deleteWorkout('user-1', {
    weekId: added.weekId,
    workoutId: added.workout.id,
  });
  assert.equal(removed.deleted, true);
  assert.equal(removed.plan.weeks.length, 0);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
