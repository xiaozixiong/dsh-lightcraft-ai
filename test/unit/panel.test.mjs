import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { summarizeMetrics, deltaMetrics, diffDevelop, compactEvaluation, toPanelWire, buildPanelSnapshot, runPanelAction, PANEL_SCHEMA, PANEL_WIRE_SCHEMA } from '../../src/host/panel-service.js';
import { initialPanelState, applyPanelEvent, createPanelProjectionDefinition, PANEL_PROJECTION_KEY } from '../../src/host/panel-projection.js';
import { handlePanelCommand } from '../../src/host/panel-bridge.js';

test('summarizeMetrics picks numeric fields and omits raw skin points', () => {
  const m = { lumaMedian: 0.5, lumaSpread: 0.2, colorCastRB: 0.03, highlightClip: 0, junk: 'x', skin: { status: 'ok', score: 96, band: 'natural', bandLabel: '自然', points: [{ x: 0.5 }], luma: 200 } };
  const s = summarizeMetrics(m);
  assert.equal(s.lumaMedian, 0.5); assert.equal(s.skin.score, 96); assert.equal(s.skin.band, 'natural');
  assert.equal('points' in s.skin, false); assert.equal('luma' in s.skin, false); assert.equal('junk' in s, false);
  assert.equal(summarizeMetrics(null), null);
  assert.deepEqual(deltaMetrics({ lumaMedian: 0.6, lumaSpread: 0.3 }, { lumaMedian: 0.5, lumaSpread: 0.2 }), { lumaMedian: 0.1, lumaSpread: 0.1 });
});

test('diffDevelop lists leaf control changes and uses labels', () => {
  const a = { light: { exposure: 0, contrast: 0 }, wb: { temp: 5000 }, works: [1, 2] };
  const b = { light: { exposure: 0.3, contrast: 0 }, wb: { temp: 5000 }, works: [1, 2] };
  const d = diffDevelop(a, b, { 'light.exposure': '曝光' });
  assert.equal(d.length, 1); assert.equal(d[0].control, 'light.exposure'); assert.equal(d[0].label, '曝光'); assert.equal(d[0].before, 0); assert.equal(d[0].after, 0.3);
  assert.deepEqual(diffDevelop(a, a), []);
  assert.equal(compactEvaluation({ pass: true, verdict: 'pass', loss: 0.01 }).pass, true);
});

test('session projection fold reads tool call/result pairs and ignores unrelated events', () => {
  let s = initialPanelState();
  const same = applyPanelEvent(s, { type: 'user/message', data: {} });
  assert.equal(same, s);
  s = applyPanelEvent(s, { type: 'tool/call', data: { callId: 'c1', name: 'grade_measure', arguments: '{}' } });
  const measure = JSON.stringify({ photoId: 7, revision: 'r1', metrics: { lumaMedian: 0.5, lumaSpread: 0.2, skin: { status: 'ok', score: 95, band: 'natural', points: [] } }, baselineRecorded: true, hasBaseline: false });
  s = applyPanelEvent(s, { type: 'tool/result', data: { message: { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: measure }], isError: false } } });
  assert.equal(s.photoId, 7); assert.equal(s.revision, 'r1'); assert.equal(s.metrics.current.lumaMedian, 0.5); assert.equal(s.metrics.baseline.lumaMedian, 0.5); assert.equal(s.state, 'ok');
  const err = applyPanelEvent(s, { type: 'tool/result', data: { message: { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: '{}' }], isError: true } } });
  assert.equal(err, s);
  const def = createPanelProjectionDefinition();
  assert.equal(def.key, PANEL_PROJECTION_KEY); assert.equal(def.stateVersion, 2);
  const wire = def.wire.view(s);
  assert.notEqual(wire, s); assert.equal('_calls' in wire, false); assert.equal(wire.schema, PANEL_WIRE_SCHEMA);
  assert.equal(wire.metrics.current.lumaMedian, 0.5); assert.equal(def.wire.viewSchema.parse(wire), wire);
});

test('session projection fold is deterministic, bounded and carries only skin aggregates', () => {
  const now = Date.UTC(2026, 11, 23, 12, 0, 0);
  const events = [
    { type: 'tool/call', seq: 1, time: now, data: { callId: 'c1', name: 'grade_evaluate', arguments: '{}' } },
    { type: 'tool/result', seq: 2, time: now + 1234, data: { message: { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: JSON.stringify({ photoId: 3, revision: 'rev-a', metrics: { lumaMedian: 0.4, skin: { status: 'ok', score: 88, band: 'natural', bandLabel: '自然', points: [{ x: 0.1, y: 0.2 }], hue: 25 } }, evaluation: { pass: true, verdict: 'pass', loss: 0.012, summary: 'pass', checks: [{ ok: true, field: 'medianLuma' }] }, best: { loss: 0.012, revision: 'rev-a', updated: true } }) }], isError: false } } },
  ];
  let s = initialPanelState();
  let r = initialPanelState();
  for (const ev of events) { s = applyPanelEvent(s, ev); r = applyPanelEvent(r, ev); }
  assert.deepEqual(r, s);
  assert.equal(s.generatedAt, new Date(now + 1234).toISOString());
  assert.equal(s.state, 'ok');
  assert.equal(s.candidate.loss, 0.012);
  assert.equal(s.candidate.metrics.lumaMedian, 0.4);
  const serialized = JSON.stringify(s);
  assert.equal(/"points"|"landmark|"rect"|"hue":25/.test(serialized), false);
  assert.equal(s.metrics.current.skin.score, 88);
  let b = initialPanelState();
  for (let i = 0; i < 80; i++) b = applyPanelEvent(b, { type: 'tool/call', seq: i, time: now, data: { callId: 'x' + i, name: 'grade_status', arguments: '{}' } });
  assert.ok(Object.keys(b._calls).length <= 64);
  assert.equal(Object.keys(b._calls).includes('x0'), false);
  assert.equal('_calls' in createPanelProjectionDefinition().wire.view(b), false);
});

test('session projection fold understands optimize results and never emits previews', () => {
  const t0 = 1700000000000;
  let s = initialPanelState();
  s = applyPanelEvent(s, { type: 'tool/call', seq: 1, time: t0, data: { callId: 's1', name: 'grade_status', arguments: '{}' } });
  s = applyPanelEvent(s, { type: 'tool/result', seq: 2, time: t0 + 10, data: { message: { role: 'tool', toolCallId: 's1', content: [{ type: 'text', text: JSON.stringify({ reachable: true, mode: 'headless', engine: { version: '0.23.0' }, photo: { id: 9, filename: 'p.jpg', width: 100, height: 100, process: 'srgb', history: ['secret'] }, revision: 'r0' }) }], isError: false } } });
  assert.equal(s.photo.filename, 'p.jpg'); assert.equal('history' in s.photo, false);
  s = applyPanelEvent(s, { type: 'tool/call', seq: 3, time: t0 + 20, data: { callId: 'o1', name: 'grade_look_apply', arguments: '{}' } });
  s = applyPanelEvent(s, { type: 'tool/result', seq: 4, time: t0 + 500, data: { message: { role: 'tool', toolCallId: 'o1', content: [{ type: 'text', text: JSON.stringify({ lookId: 'x', photoId: 9, startRevision: 'r0', finalRevision: 'r1', startMetrics: { lumaMedian: 0.4, lumaSpread: 0.2 }, finalMetrics: { lumaMedian: 0.6, lumaSpread: 0.3 }, evaluation: { pass: false, verdict: 'iterate', loss: 0.05, summary: 'iterate', checks: [] }, steps: [{}, {}], iterations: 2, bestLoss: 0.05, bestRestored: false }) }], isError: false } } });
  assert.equal(s.revision, 'r1');
  assert.equal(s.metrics.current.lumaMedian, 0.6);
  assert.equal(s.metrics.baseline.lumaMedian, 0.4);
  assert.equal(s.metrics.delta.lumaMedian, 0.2);
  assert.equal(s.history.length, 1);
  assert.equal(s.history[0].tool, 'grade_look_apply');
  assert.equal(s.history[0].revisionBefore, 'r0');
  assert.equal(s.history[0].revisionAfter, 'r1');
  assert.equal(s.history[0].opCount, 2);
  assert.equal(s.candidate.loss, 0.05);
  assert.equal(s.candidate.metrics.lumaMedian, 0.6);
  const wire = createPanelProjectionDefinition().wire.view(s);
  assert.equal(JSON.stringify(wire).includes('base64'), false);
  assert.equal('preview' in wire, false);
});

test('buildPanelSnapshot maps runtime session state and drops preview from wire view', async () => {
  const sess = { baseline: { revision: 'r0', develop: { light: { exposure: 0 } }, metrics: { lumaMedian: 0.4, lumaSpread: 0.2 }, recordedAt: '2026-01-01T00:00:00Z' }, best: null, lastEvaluation: null, activity: [{ tool: 'grade_apply', opCount: 1 }], lastSkin: null };
  const runtime = {
    config: { mode: 'headless', measureSize: 256, panel: { previewLongEdge: 512 } },
    session: () => sess, prunePreviews() {},
    ensureAdapter: () => ({
      status: async () => ({ reachable: true, mode: 'headless', engine: { version: '0.23.0' }, photo: { id: 1, filename: 'x.jpg', width: 100, height: 200 }, revision: 'r2' }),
      measure: async () => ({ metrics: { lumaMedian: 0.5, lumaSpread: 0.2 } }),
      ensurePhoto: async () => ({ photo: { develop: { light: { exposure: 0.3 } } } }),
      renderPreview: async () => 'C:/nonexistent.jpg', withTemporaryDevelop: async () => null,
    }),
  };
  const snap = await buildPanelSnapshot(runtime);
  assert.equal(snap.schema, PANEL_SCHEMA); assert.equal(snap.state, 'ok'); assert.equal(snap.revision, 'r2'); assert.equal(snap.photo.filename, 'x.jpg');
  assert.equal(snap.metrics.current.lumaMedian, 0.5); assert.equal(snap.metrics.baseline.lumaMedian, 0.4); assert.equal(snap.metrics.delta.lumaMedian, 0.1);
  assert.equal(snap.diff[0].control, 'light.exposure'); assert.equal(snap.history.length, 1);
  const wire = toPanelWire(snap);
  assert.equal(wire.schema, PANEL_WIRE_SCHEMA); assert.equal('preview' in wire, false); assert.equal(wire.hasPreview, false);
});

test('grade_session_reset clears the folded baseline, evaluation, diff, history and candidate', () => {
  const t0 = 1700000000000;
  const result = (callId, body) => ({ type: 'tool/result', seq: 9, time: t0 + 50, data: { message: { role: 'tool', toolCallId: callId, content: [{ type: 'text', text: JSON.stringify(body) }], isError: false } } });
  let s = initialPanelState();
  s = applyPanelEvent(s, { type: 'tool/call', seq: 1, time: t0, data: { callId: 'm1', name: 'grade_measure', arguments: '{}' } });
  s = applyPanelEvent(s, result('m1', { photoId: 5, revision: 'r1', metrics: { lumaMedian: 0.5 }, baselineRecorded: true }));
  s = applyPanelEvent(s, { type: 'tool/call', seq: 2, time: t0 + 10, data: { callId: 'a1', name: 'grade_apply', arguments: '{}' } });
  s = applyPanelEvent(s, result('a1', { photoId: 5, revision: 'r2', metrics: { lumaMedian: 0.6 }, evaluation: { pass: true, verdict: 'pass', loss: 0.01 }, best: { loss: 0.01, revision: 'r2', updated: true } }));
  assert.equal(s.state, 'ok'); assert.equal(s.history.length, 1); assert.ok(s.candidate);

  // resetting a different photo must not wipe the active photo's view
  s = applyPanelEvent(s, { type: 'tool/call', seq: 3, time: t0 + 20, data: { callId: 'x1', name: 'grade_session_reset', arguments: '{}' } });
  const other = applyPanelEvent(s, result('x1', { cleared: true, photoId: 99, calibrationCleared: false }));
  assert.equal(other.state, 'ok'); assert.equal(other.history.length, 1);
  assert.equal(Object.keys(other._calls).length, 0);
  s = other;

  s = applyPanelEvent(s, { type: 'tool/call', seq: 4, time: t0 + 30, data: { callId: 'x2', name: 'grade_session_reset', arguments: '{}' } });
  const reset = applyPanelEvent(s, result('x2', { cleared: true, photoId: null, calibrationCleared: false }));
  assert.equal(reset.state, 'no_baseline');
  assert.equal(reset.baseline, null); assert.equal(reset.evaluation, null); assert.equal(reset.candidate, null);
  assert.deepEqual(reset.diff, []); assert.deepEqual(reset.history, []);
  assert.equal(reset.metrics.current.lumaMedian, 0.6); assert.equal(reset.metrics.baseline, null);
  assert.equal(reset.photoId, 5); assert.equal(reset.revision, 'r2');
  assert.equal(reset.generatedAt, new Date(t0 + 50).toISOString());
  assert.equal(Object.keys(reset._calls).length, 0);
  assert.equal('_calls' in createPanelProjectionDefinition().wire.view(reset), false);
});

test('panel action only allows rollback and handlePanelCommand returns JSON replies', async () => {
  const runtime = { config: { mode: 'headless' }, ensureAdapter: () => ({ status: async () => ({ reachable: true, photo: null, revision: null }) }), session: () => ({ baseline: null }), prunePreviews() {} };
  const bad = await runPanelAction(runtime, { action: 'nonsense' });
  assert.equal(bad.ok, false); assert.equal(bad.code, 'PANEL_ACTION_UNKNOWN');
  const badjson = await handlePanelCommand(runtime, '{oops');
  assert.equal(JSON.parse(badjson.text).code, 'PANEL_BAD_REQUEST'); assert.equal(badjson.kind, 'success');
  const no = await handlePanelCommand(runtime, JSON.stringify({ op: 'what' }));
  assert.equal(JSON.parse(no.text).code, 'PANEL_BAD_REQUEST');
});

test('panel snapshot returns confined previews/ file references and command replies never embed image bytes', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lcai-panel-unit-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const previews = path.join(tmp, 'previews');
  fs.mkdirSync(previews, { recursive: true });
  const curFile = path.join(previews, 'photo-1-current.jpg');
  const baseFile = path.join(previews, 'photo-1-baseline.jpg');
  const outsideFile = path.join(tmp, 'outside.jpg');
  fs.writeFileSync(curFile, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  fs.writeFileSync(baseFile, Buffer.from([0xff, 0xd8, 0xff, 0xda, 0xff, 0xd9]));
  fs.writeFileSync(outsideFile, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const makeRuntime = (renderResult, baseResult = baseFile) => {
    const sess = {
      baseline: { revision: 'r0', develop: { light: { exposure: 0 } }, metrics: { lumaMedian: 0.4, lumaSpread: 0.2 }, recordedAt: '2026-01-01T00:00:00Z' },
      best: null, lastEvaluation: null, activity: [], lastSkin: null,
    };
    let renders = 0;
    return {
      config: { mode: 'headless', measureSize: 256, panel: { previewLongEdge: 512 } },
      dirs: { previews },
      session: () => sess,
      prunePreviews() {},
      log() {},
      ensureAdapter: () => ({
        status: async () => ({ reachable: true, mode: 'headless', engine: { version: '0.23.0' }, photo: { id: 1, filename: 'x.jpg', width: 100, height: 200 }, revision: 'r2' }),
        measure: async () => ({ metrics: { lumaMedian: 0.5, lumaSpread: 0.2 } }),
        ensurePhoto: async () => ({ photo: { develop: { light: { exposure: 0.3 } } } }),
        renderPreview: async () => { renders += 1; return renders === 1 ? renderResult : baseResult; },
        withTemporaryDevelop: async ({ fn }) => fn(),
        applyDevelop: async () => { throw new Error('snapshot must stay read-only'); },
      }),
    };
  };

  const runtime = makeRuntime(curFile);
  const snap = await buildPanelSnapshot(runtime);
  assert.equal(snap.schema, 'dsh-lightcraft.panel/v2');
  assert.equal(snap.preview.current, path.resolve(curFile));
  assert.equal(snap.preview.baseline, path.resolve(baseFile));
  assert.equal(snap.preview.unavailable, undefined);
  assert.equal(JSON.stringify(snap).includes('data:image'), false);
  assert.equal(JSON.stringify(snap).includes('base64'), false);

  const reply = await handlePanelCommand(runtime, JSON.stringify({ op: 'snapshot' }));
  assert.equal(reply.kind, 'success');
  const parsed = JSON.parse(reply.text);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.snapshot.preview.current, path.resolve(curFile));
  assert.equal(reply.text.includes('data:image'), false);
  assert.equal(reply.text.includes('base64'), false);
  assert.ok(reply.text.length < 20000, `reply should stay metadata-only, got ${reply.text.length} chars`);
  assert.equal('preview' in toPanelWire(parsed.snapshot), false);

  const escaped = await buildPanelSnapshot(makeRuntime(outsideFile, outsideFile));
  assert.equal(escaped.preview.current, null);
  assert.equal(escaped.preview.baseline, null);
  assert.equal(escaped.preview.unavailable, true);
  assert.ok(escaped.warnings.includes('preview-unavailable'));
});
