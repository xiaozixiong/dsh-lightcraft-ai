import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { GradingRuntime } from '../../src/runtime.js';
import { createTools } from '../../src/host/tools.js';
import { loadCalibration } from '../../src/core/calibration.js';

const dataRoot = path.join(process.cwd(), '.test-data', `calibration-${process.pid}`);
const exec = { signal: new AbortController().signal };

function setup() {
  const runtime = new GradingRuntime({ mode: 'headless', demo: true, dataRoot, engineVersion: '0.23.0' });
  const tools = new Map(createTools(runtime).map((t) => [t.name, t]));
  return { runtime, call: (name, args = {}) => tools.get(name).execute(args, exec) };
}

async function freshTarget(call, delta) {
  const base = await call('grade_measure');
  const target = { medianLuma: [base.metrics.lumaMedian + delta, base.metrics.lumaMedian + delta + 0.08], highlightClipMax: 0.2 };
  return { base, target };
}

test('optimizer calibration persists across sessions and speeds up the second run', async (t) => {
  fs.rmSync(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  let ctx;
  try {
    ctx = setup();
    await ctx.call('grade_status');
  } catch (error) {
    t.skip(`LightCraft v0.23.0 CLI not available: ${error.message}`);
    if (ctx) await ctx.runtime.close();
    return;
  }
  t.after(async () => { await ctx.runtime.close(); try { fs.rmSync(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {} });
  const { runtime, call } = ctx;

  const first = await freshTarget(call, 0.03);
  const run1 = await call('grade_optimize', { expectedRevision: first.base.revision, target: first.target, maxIterations: 4 });
  assert.ok(run1.iterations >= 1);
  assert.ok(run1.calibration.learnedEntries >= 1, 'first run should learn at least one gain');
  const file = path.join(dataRoot, 'calibration', '0.23.0.json');
  const stored = loadCalibration(file, '0.23.0');
  assert.ok(Object.keys(stored.entries).length >= 1, 'calibration file should be written');

  // A single sample is not trusted yet (design: samples >= 2), so the second run still warms up.
  await call('grade_rollback', { expectedRevision: run1.finalRevision, to: 'baseline' });
  const second = await freshTarget(call, 0.05);
  const run2 = await call('grade_optimize', { expectedRevision: second.base.revision, target: second.target, maxIterations: 4 });
  assert.equal(run2.calibration.usedEntries, 0, 'one stored sample is not enough to steer the first step');

  // From the third run on the stored gain sizes the first step from the target instead of the default.
  await call('grade_rollback', { expectedRevision: run2.finalRevision, to: 'baseline' });
  const third = await freshTarget(call, 0.04);
  const run3 = await call('grade_optimize', { expectedRevision: third.base.revision, target: third.target, maxIterations: 4 });
  assert.ok(run3.calibration.usedEntries >= 1, 'third run should start from a stored gain');
  assert.ok(run3.steps[0].fromStoredGain, 'first step should be sized by the stored gain');
  assert.ok(Math.abs(run3.steps[0].delta) < Math.abs(run2.steps[0].delta), `stored gain should pick a smaller, better-aimed first step (${run3.steps[0].delta} vs ${run2.steps[0].delta})`);
  assert.ok(run3.iterations <= run2.iterations, `third run (${run3.iterations}) should not be slower than the second (${run2.iterations})`);
  assert.ok(run3.evaluation.pass, 'third run should still reach the target');

  const reset = await call('grade_session_reset', { calibration: true });
  assert.equal(reset.calibrationCleared, true);
  assert.equal(fs.existsSync(file), false, 'calibration file removed');
  assert.deepEqual(loadCalibration(file, '0.23.0').entries, {});
});
