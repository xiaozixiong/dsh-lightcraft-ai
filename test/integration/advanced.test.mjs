import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { GradingRuntime } from '../../src/runtime.js';
import { createTools } from '../../src/host/tools.js';

const workspace = process.cwd();
const dataRoot = path.join(workspace, '.test-data', `advanced-${process.pid}`);
const exec = { signal: new AbortController().signal };

function setup() {
  fs.rmSync(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  const runtime = new GradingRuntime({ mode: 'headless', demo: true, dataRoot, engineVersion: '0.23.0' });
  const tools = new Map(createTools(runtime).map((t) => [t.name, t]));
  return { runtime, call: (name, args = {}) => tools.get(name).execute(args, exec) };
}

test('advanced tools: optimizer, reference stats and headless batch', async (t) => {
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

  const base = await call('grade_measure');
  const target = { medianLuma: [base.metrics.lumaMedian + 0.02, base.metrics.lumaMedian + 0.12], highlightClipMax: 0.2 };
  const optimized = await call('grade_optimize', { expectedRevision: base.revision, target, maxIterations: 4 });
  assert.ok(optimized.iterations >= 1, 'optimizer should take at least one step');
  assert.ok(optimized.evaluation.loss <= 0.0001, 'demo target should be reachable');
  assert.ok(optimized.finalMetrics.lumaMedian >= base.metrics.lumaMedian, 'median luma should not go down');
  assert.notEqual(optimized.finalRevision, base.revision);

  const saved = await call('grade_recipe_save', { expectedRevision: optimized.finalRevision, name: 'advanced recipe', intent: 'optimizer + batch test' });

  const photos = await runtime.ensureAdapter().queryPhotos({});
  const ids = (photos?.photos ?? []).map((p) => p.id).filter(Number.isInteger);
  assert.ok(ids.length >= 3, 'demo library should contain several photos');
  const batch = await call('grade_batch', { recipeId: saved.recipeId, photoIds: ids.slice(0, 2), exportPhotos: true, outPrefix: 'advanced-batch' });
  assert.equal(batch.okCount, 2);
  assert.equal(batch.failCount, 0);
  assert.ok(fs.existsSync(batch.reportPath));
  for (const r of batch.results) assert.ok(r.files?.length === 1 && fs.existsSync(r.files[0].path));

  // Reference measurement uses an isolated headless session; copy one exported file into inputs/.
  const preview = batch.results[0].files[0].path;
  fs.mkdirSync(path.join(dataRoot, 'inputs'), { recursive: true });
  fs.copyFileSync(preview, path.join(dataRoot, 'inputs', 'reference.jpg'));
  const ref = await call('grade_reference_stats', { fileName: 'reference.jpg', size: 256 });
  assert.equal(ref.source.fileName, 'reference.jpg');
  assert.equal(typeof ref.metrics.lumaMedian, 'number');
  assert.ok(Array.isArray(ref.suggestedTarget.medianLuma));
  await assert.rejects(call('grade_reference_stats', { fileName: '../escape.jpg' }), /OUTPUT_PATH_FORBIDDEN/);
});
