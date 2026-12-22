import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { GradingRuntime } from '../../src/runtime.js';
import { createTools } from '../../src/host/tools.js';

const dataRoot = path.join(process.cwd(), '.test-data', `preview-${process.pid}`);
const exec = { signal: new AbortController().signal };

function setup() {
  fs.rmSync(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  const runtime = new GradingRuntime({ mode: 'headless', demo: true, dataRoot, engineVersion: '0.23.0' });
  const tools = new Map(createTools(runtime).map((t) => [t.name, t]));
  return { runtime, call: (name, args = {}) => tools.get(name).execute(args, exec) };
}

async function historyLength(adapter) {
  return (await adapter.inspect()).history.length;
}

test('grade_preview renders before/after and restores the current edits without touching history', async (t) => {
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
  const adapter = runtime.ensureAdapter();

  const base = await call('grade_measure');
  const noEdit = await call('grade_preview', { expectedRevision: base.revision });
  assert.ok(fs.existsSync(noEdit.after.path), 'current-state preview is written');
  assert.equal(noEdit.before, null, 'nothing to compare against when no edit was made yet');

  const applied = await call('grade_apply', { expectedRevision: base.revision, ops: [{ control: 'light.exposure', delta: 0.5 }], preview: true });
  assert.ok(applied.preview?.after?.path && fs.existsSync(applied.preview.after.path));
  assert.ok(applied.preview?.before?.path && fs.existsSync(applied.preview.before.path), 'preview:true renders the before image');

  const historyAfterEdit = await historyLength(adapter);
  const cmp = await call('grade_preview', { expectedRevision: applied.revision, compareWith: 'baseline' });
  assert.ok(fs.existsSync(cmp.before.path) && fs.existsSync(cmp.after.path));
  assert.notEqual(cmp.before.path, cmp.after.path);
  assert.ok(fs.statSync(cmp.before.path).size > 1000 && fs.statSync(cmp.after.path).size > 1000);
  assert.deepEqual(cmp.before.metrics, base.metrics, 'before metrics come from the recorded baseline');
  assert.equal((await adapter.inspect()).develop.light.exposure, 0.5, 'current edits are restored after rendering the before image');
  assert.equal(await historyLength(adapter), historyAfterEdit, 'rendering the comparison leaves no history entry');
  assert.equal((await call('grade_status')).revision, applied.revision, 'revision is unchanged by a preview');

  const reverted = await call('grade_rollback', { expectedRevision: applied.revision, to: 'baseline' });
  const sameState = await call('grade_preview', { expectedRevision: reverted.revision });
  assert.equal(sameState.before, null);
  assert.match(sameState.note, /identical/);

  await assert.rejects(call('grade_preview', { expectedRevision: base.revision }), /REVISION_CONFLICT/);
  await assert.rejects(call('grade_preview', { expectedRevision: reverted.revision, compareWith: 'yesterday' }), /TYPE_INVALID/);

  const pruned = runtime.prunePreviews(2);
  assert.equal(pruned, undefined);
  assert.ok(fs.readdirSync(runtime.dirs.previews).length <= 2, 'prunePreviews keeps only the newest files');
});
