import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { GradingRuntime } from '../../src/runtime.js';
import { createTools } from '../../src/host/tools.js';

const workspace = process.cwd();
const dataRoot = path.join(workspace, '.test-data', `lightcraft-${process.pid}`);
const exec = { signal: new AbortController().signal };

function setup() {
  fs.rmSync(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  const runtime = new GradingRuntime({ mode: 'headless', demo: true, dataRoot, engineVersion: '0.23.0' });
  const tools = new Map(createTools(runtime).map((t) => [t.name, t]));
  const call = async (name, args = {}) => tools.get(name).execute(args, exec);
  return { runtime, tools, call };
}

test('LightCraft v0.23.0 headless demo: guarded grading workflow end to end', async (t) => {
  let ctx;
  try {
    ctx = setup();
    await ctx.call('grade_status');
  } catch (error) {
    t.skip(`LightCraft v0.23.0 CLI not available or failed to start: ${error.message}`);
    if (ctx) await ctx.runtime.close();
    return;
  }
  t.after(async () => { await ctx.runtime.close(); try { fs.rmSync(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {} });
  const { call } = ctx;

  const status = await call('grade_status');
  assert.equal(status.reachable, true);
  assert.equal(status.engine.version, '0.23.0');
  assert.equal(status.singleSelection, true);

  const catalog = await call('grade_catalog', { section: 'light' });
  const exposure = catalog.controls.find((c) => c.id === 'light.exposure');
  assert.equal(exposure.max, 5);
  assert.equal(typeof exposure.value, 'number');

  const base = await call('grade_measure');
  assert.equal(typeof base.revision, 'string');
  assert.equal(typeof base.metrics.lumaMedian, 'number');
  assert.equal(base.baselineRecorded, true);

  const plan = await call('grade_plan_check', { expectedRevision: base.revision, ops: [{ control: 'light.exposure', delta: 0.25 }, { control: 'light.shadows', delta: 15 }] });
  assert.equal(plan.dryRun, true);
  assert.equal(plan.plan.length, 2);

  await assert.rejects(call('grade_apply', { expectedRevision: base.revision, ops: [{ control: 'light.exposure', value: 999 }] }), /VALUE_OUT_OF_RANGE/);
  await assert.rejects(call('grade_apply', { expectedRevision: base.revision, ops: [{ control: 'no.such.control', value: 1 }] }), /UNKNOWN_CONTROL/);
  await assert.rejects(call('grade_apply', { expectedRevision: 'sha256:stale', ops: [{ control: 'light.shadows', delta: 1 }] }), /REVISION_CONFLICT/);
  const unchanged = await call('grade_measure');
  assert.equal(unchanged.revision, base.revision);

  const applied = await call('grade_apply', { expectedRevision: base.revision, ops: [{ control: 'light.exposure', delta: 0.25 }, { control: 'light.shadows', delta: 15 }], label: 'integration step' });
  assert.equal(applied.applied, 2);
  assert.notEqual(applied.revision, base.revision);
  assert.equal(applied.diff.length, 2);

  const after = await call('grade_measure');
  assert.equal(after.revision, applied.revision);
  assert.ok(after.metrics.lumaMedian > base.metrics.lumaMedian, 'raising exposure/shadows should raise median luma');

  const target = { medianLuma: [Math.max(0, base.metrics.lumaMedian + 0.02), Math.min(0.95, base.metrics.lumaMedian + 0.2)], highlightClipMax: 0.2 };
  const ev = await call('grade_evaluate', { target });
  assert.ok(['pass', 'iterate'].includes(ev.evaluation.verdict));
  assert.equal(ev.best.updated, true);

  const exported = await call('grade_export', { expectedRevision: after.revision, format: 'jpeg', longEdge: 640, quality: 85, outName: 'integration.jpg' });
  assert.equal(exported.files.length, 1);
  assert.ok(fs.existsSync(exported.files[0].path));
  assert.ok(fs.statSync(exported.files[0].path).size > 1000);
  await assert.rejects(call('grade_export', { expectedRevision: after.revision, outName: 'integration.jpg' }), /OUTPUT_EXISTS/);
  await assert.rejects(call('grade_export', { expectedRevision: after.revision, outName: '../escape.jpg' }), /OUTPUT_PATH_FORBIDDEN/);

  const saved = await call('grade_recipe_save', { expectedRevision: after.revision, name: 'integration recipe', intent: 'smoke test brighter', notes: 'test' });
  assert.match(saved.recipeId, /^rcp_/);
  assert.ok(fs.existsSync(saved.path));
  const recipeJson = JSON.parse(fs.readFileSync(saved.path, 'utf8'));
  assert.equal(recipeJson.schema, 'dsh-color.recipe/v1');
  assert.equal(recipeJson.delta.length, 2);
  const list = await call('grade_recipe_list');
  assert.ok(list.recipes.some((r) => r.id === saved.recipeId));

  const rolled = await call('grade_rollback', { expectedRevision: after.revision, to: 'baseline' });
  assert.equal(rolled.restoredTo, 'baseline');
  const atBaseline = await call('grade_measure');
  assert.equal(atBaseline.metrics.lumaMedian, base.metrics.lumaMedian);

  const reapplied = await call('grade_recipe_apply', { expectedRevision: atBaseline.revision, recipeId: saved.recipeId });
  assert.ok(reapplied.diff.length >= 2);
  const final = await call('grade_measure');
  assert.deepEqual(final.metrics, after.metrics, 'applying a recipe must reproduce the original metrics');
});
