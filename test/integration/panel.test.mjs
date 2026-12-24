import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHarness } from '../helpers/tool-harness.mjs';
import { buildPanelSnapshot, toPanelWire, runPanelAction } from '../../src/host/panel-service.js';
import { handlePanelCommand } from '../../src/host/panel-bridge.js';

const root = (name) => path.resolve('.test-data', `panel-int-${name}-${process.pid}`);

test('panel snapshot follows grade_measure -> grade_apply -> rollback and bridge replies', async (t) => {
  const h = createHarness({ dataRoot: root('flow') });
  t.after(() => h.close());
  const st = await h.call('grade_status');
  const snap0 = await buildPanelSnapshot(h.runtime);
  assert.equal(snap0.schema, 'dsh-lightcraft.panel/v2');
  assert.equal(snap0.state, 'no_baseline');
  assert.equal(snap0.revision, st.revision);

  const m = await h.call('grade_measure', { size: 64 });
  const snap1 = await buildPanelSnapshot(h.runtime);
  assert.equal(snap1.state, 'ok');
  assert.equal(snap1.baseline.revision, m.revision);
  assert.equal(snap1.metrics.current.lumaMedian, m.metrics.lumaMedian);
  assert.equal(typeof snap1.preview.current, 'string');
  assert.equal(path.isAbsolute(snap1.preview.current), true);
  assert.equal(path.relative(h.runtime.dirs.previews, snap1.preview.current).startsWith('..'), false);
  assert.equal(fs.existsSync(snap1.preview.current), true);
  assert.ok(fs.statSync(snap1.preview.current).size > 0);
  assert.equal(snap1.preview.current.startsWith('data:'), false);
  assert.equal('preview' in toPanelWire(snap1), false);

  const e = await h.call('grade_apply', { expectedRevision: st.revision, ops: [{ control: 'light.exposure', delta: 0.05 }], label: 'panel test' });
  const snap2 = await buildPanelSnapshot(h.runtime);
  assert.equal(snap2.revision, e.revision);
  assert.ok(snap2.diff.some((d) => d.control === 'light.exposure'));
  assert.ok(snap2.history.length >= 1, 'activity recorded');
  assert.equal(typeof snap2.preview.baseline, 'string');
  assert.equal(path.relative(h.runtime.dirs.previews, snap2.preview.baseline).startsWith('..'), false);
  assert.equal(fs.existsSync(snap2.preview.baseline), true);

  const reply = await handlePanelCommand(h.runtime, JSON.stringify({ op: 'snapshot' }));
  const parsed = JSON.parse(reply.text);
  assert.equal(parsed.ok, true); assert.equal(parsed.snapshot.revision, e.revision); assert.equal(reply.kind, 'success');
  assert.equal(parsed.snapshot.schema, 'dsh-lightcraft.panel/v2');
  assert.equal(reply.text.includes('data:image'), false);
  assert.equal(reply.text.includes('base64'), false);
  assert.equal(typeof parsed.snapshot.preview.current, 'string');
  assert.equal(fs.existsSync(parsed.snapshot.preview.current), true);

  const act = await runPanelAction(h.runtime, { action: 'rollback', to: 'baseline', expectedRevision: e.revision });
  assert.equal(act.ok, true);
  assert.equal((await h.call('grade_status')).revision, act.snapshot.revision);
  assert.equal(act.snapshot.state, 'ok');
  assert.equal(act.snapshot.metrics.current.lumaMedian, m.metrics.lumaMedian);
  assert.equal(act.snapshot.diff.length, 0);
  const actReply = await handlePanelCommand(h.runtime, JSON.stringify({ op: 'act', action: 'rollback', to: 'baseline', expectedRevision: act.snapshot.revision }));
  assert.equal(actReply.kind, 'success');
  assert.equal(JSON.parse(actReply.text).ok, true);
  assert.equal(actReply.text.includes('data:image'), false);
  assert.equal(actReply.text.includes('base64'), false);

  const conflict = await runPanelAction(h.runtime, { action: 'rollback', to: 'baseline', expectedRevision: 'sha256:notascorrect' });
  assert.equal(conflict.ok, false); assert.ok(conflict.code);
  const noBaseline = await runPanelAction(h.runtime, { action: 'rollback', to: 'best', expectedRevision: st.revision });
  assert.equal(noBaseline.ok, false);
});
