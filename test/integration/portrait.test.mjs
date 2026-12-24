import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { GradingRuntime } from '../../src/runtime.js';
import { createTools } from '../../src/host/tools.js';
import { createHarness } from '../helpers/tool-harness.mjs';

const workspace = process.cwd();
const photo1Path = path.join(workspace, '.lightcraft-ai-data', 'portrait-research', 'files', '@[node-image-1794969932076-huefp.png');
const photo2Path = path.join(workspace, '.lightcraft-ai-data', 'portrait-research', 'files', 'gray-reference.png');
const missing = !fs.existsSync(photo1Path) || !fs.existsSync(photo2Path);
const skip = missing ? 'portrait research files missing (.lightcraft-ai-data/portrait-research/files)' : false;
const exec = { signal: new AbortController().signal };

function setupPortrait(suffix) {
  const dataRoot = path.join(workspace, '.test-data', `portrait-${suffix}-${process.pid}`);
  fs.rmSync(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  const runtime = new GradingRuntime({ mode: 'headless', inputFiles: [photo1Path, photo2Path], dataRoot, engineVersion: '0.23.0' });
  const tools = new Map(createTools(runtime).map((t) => [t.name, t]));
  return { runtime, dataRoot, call: (name, args = {}) => tools.get(name).execute(args, exec) };
}

test('portrait tools: face detect, skin measure, face set, masks and retouch on a real portrait', { skip }, async (t) => {
  const ctx = setupPortrait('tools');
  t.after(async () => { await ctx.runtime.close(); try { fs.rmSync(ctx.dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {} });
  const { runtime, call } = ctx;
  const st0 = await call('grade_status');
  assert.equal(st0.photo.width, 768);

  const det = await call('grade_face_detect', {});
  assert.equal(det.applied, false);
  assert.equal(det.count, 1);
  assert.equal(det.detector, 'YuNet 2023mar');
  assert.equal(det.faces[0].hasLandmarks, true);
  assert.equal(det.faces[0].landmarks.length, 5);

  const sm = await call('grade_skin_measure', {});
  assert.equal(sm.skin.status, 'ok');
  assert.equal(sm.skin.score, 96);
  assert.equal(sm.skin.band, 'natural');
  assert.equal(sm.skin.nearest.id, 'MST2');
  assert.equal(sm.points.length, 3);
  assert.ok(sm.points.every((p) => p.valid));
  assert.equal(sm.readOnly, true);

  const exp = await call('grade_skin_measure', { points: [[0.5, 0.5], [0.55, 0.45]] });
  assert.equal(exp.points.length, 2);
  assert.equal(exp.points[0].label, 'point-1');
  await assert.rejects(call('grade_skin_measure', { points: [[1.5, 0.5]] }), /POINT_OUT_OF_BOUNDS/);
  const withCols = await call('grade_skin_measure', { columns: { left: 0.3, right: 0.9 } });
  assert.ok(withCols.columns && withCols.columns.pixels > 0);

  const manual = await call('grade_face_set', { rect: [0.3, 0.23, 0.87, 0.64] });
  assert.equal(manual.source, 'manual');
  const smManual = await call('grade_skin_measure', {});
  assert.equal(smManual.face.method, 'rect-estimate');
  assert.equal(smManual.skin.status, 'ok');
  await call('grade_face_detect', {});

  const gm = await call('grade_measure', { size: 64 });
  assert.equal(gm.metrics.skin.status, 'ok');
  const rec = await call('grade_look_recommend', { limit: 3 });
  assert.equal(rec.portrait, true);
  assert.match(rec.note, /这张图是人像/);

  // masks: add (ellipse) -> adjust -> list -> delete, with invalid input rejected (not clamped)
  let rev = (await call('grade_status')).revision;
  const ma = await call('grade_mask_add', { expectedRevision: rev, kind: 'radial', spec: { center: [0.5, 0.45], rx: 0.25, ry: 0.3, feather: 70 } });
  assert.equal(ma.mask.kind, 'radial'); assert.ok(ma.mask.id >= 1);
  await assert.rejects(call('grade_mask_adjust', { expectedRevision: ma.revision, maskId: ma.mask.id, values: { contrast: 200 } }), /VALUE_OUT_OF_RANGE/);
  const adj = await call('grade_mask_adjust', { expectedRevision: ma.revision, maskId: ma.mask.id, values: { exposure: 0.3, contrast: 10, saturation: 5 } });
  assert.equal(adj.mask.adjust.exposure, 0.3);
  assert.deepEqual(Object.keys(adj.changed).sort(), ['contrast', 'exposure', 'saturation']);
  const ml = await call('grade_mask_list', {});
  assert.equal(ml.count, 1); assert.equal(ml.masks[0].adjust.contrast, 10);
  const md = await call('grade_mask_delete', { expectedRevision: adj.revision, maskId: ma.mask.id });
  assert.equal(md.remaining.length, 0); assert.equal(md.deletedCount, 1);

  // blemishes report-only then apply: candidates are returned first and not applied by default
  const bt = await call('grade_retouch_blemishes', {});
  assert.equal(bt.applied, false); assert.equal(bt.count, 6); assert.equal(bt.faces, 1);
  assert.ok(bt.message.includes('算法猜测'));
  const revAfterB = (await call('grade_status')).revision;
  assert.equal(revAfterB, md.revision);

  const bt2 = await call('grade_retouch_blemishes', { apply: true, expectedRevision: revAfterB });
  assert.equal(bt2.applied, true); assert.equal(bt2.addedCount, 6);
  assert.ok(bt2.spots.length === 6 && bt2.spots.every((s) => Array.isArray(s.sourceOffset)));
  assert.equal(bt2.total, 6);

  // manual spot: add with explicit source -> sourceOffset is stored -> move is a delta -> delete
  const sp = await call('grade_retouch_spots', { expectedRevision: bt2.revision, action: 'add', spots: [{ mode: 'clone', points: [[0.3, 0.3]], size: 0.02, source: [0.05, -0.02] }] });
  assert.equal(sp.addedCount, 1);
  const sp0 = sp.spots[0];
  assert.ok(Math.abs(sp0.sourceOffset[0] - 0.05) < 1e-6 && Math.abs(sp0.sourceOffset[1] + 0.02) < 1e-6);
  await assert.rejects(call('grade_retouch_spots', { expectedRevision: sp.revision, action: 'update', index: sp0.index, changes: { points: [[0.1, 0.1]] } }), /silently ignores points/);
  const spu = await call('grade_retouch_spots', { expectedRevision: sp.revision, action: 'update', index: sp0.index, changes: { move: [0.01, 0.01] } });
  assert.ok(Math.abs(spu.spot.points[0][0] - 0.31) < 1e-6);
  const spd = await call('grade_retouch_spots', { expectedRevision: spu.revision, action: 'delete', index: sp0.index });
  assert.equal(spd.remainingCount, bt2.total);

  // red-eye from face landmarks: add both eyes, then delete them
  const re = await call('grade_retouch_redeye', { expectedRevision: spd.revision, fromFace: true });
  assert.equal(re.eyeSource, 'face-landmarks'); assert.equal(re.addedCount, 2);
  const re1 = await call('grade_retouch_redeye', { expectedRevision: re.revision, action: 'delete', index: 0 });
  assert.equal(re1.remainingCount, 1);
  const re2 = await call('grade_retouch_redeye', { expectedRevision: re1.revision, action: 'delete', index: 0 });
  assert.equal(re2.remainingCount, 0);

  // switch to the small-face photo: blemish finder explains the small face instead of silently returning []
  const photos = await runtime.ensureAdapter().queryPhotos({});
  const p2 = photos.photos.find((p) => p.id !== st0.photo.id);
  await runtime.ensureAdapter().command('library.select', { ids: [p2.id], active: p2.id });
  const det2 = await call('grade_face_detect', {});
  assert.ok(det2.count >= 1);
  const btSmall = await call('grade_retouch_blemishes', {});
  assert.equal(btSmall.count, 0);
  assert.match(btSmall.message, /这张脸太小/);
});

test('portrait workflow repairs a colour cast; export suggests a crop and only exports after confirm', { skip }, async (t) => {
  const ctx = setupPortrait('workflow');
  t.after(async () => { await ctx.runtime.close(); try { fs.rmSync(ctx.dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {} });
  const { runtime, call } = ctx;
  const st = await call('grade_status');
  const cast = await call('grade_apply', { expectedRevision: st.revision, ops: [{ control: 'wb.temp', delta: -1200 }], label: 'test cast' });
  const before = await call('grade_skin_measure', {});
  assert.equal(before.skin.score, 0);
  assert.equal(before.skin.hue, 280);

  const wf = await call('grade_portrait_workflow', { expectedRevision: cast.revision, preview: false });
  assert.equal(wf.portrait, true);
  assert.equal(wf.skin.scoreBefore, 0);
  assert.ok(wf.skin.scoreAfter >= 80, `score after ${wf.skin.scoreAfter}`);
  assert.equal(wf.skin.improved, true);
  assert.equal(wf.assessment.targetMet, true);
  assert.ok(wf.undoableSteps >= 1);
  assert.ok(wf.steps.find((s) => s.id === 'whiteBalance').applied);

  const rev = wf.finalRevision;
  const ex0 = await call('grade_portrait_export', { expectedRevision: rev, preset: 'social' });
  assert.equal(ex0.exported, false);
  assert.equal(ex0.applied, false);
  assert.equal(ex0.preset.longEdge, 1350);
  assert.ok(ex0.suggestion.rect.length === 4);
  assert.ok(ex0.suggestion.containsFace === true);
  assert.ok(ex0.suggestion.faceCenterYRatio >= 0.33 && ex0.suggestion.faceCenterYRatio <= 0.5);
  assert.ok(ex0.facePixelWidth >= 200);
  assert.equal((await call('grade_status')).revision, rev, 'no confirm leaves the photo untouched');

  const ex1 = await call('grade_portrait_export', { expectedRevision: rev, preset: 'social', confirm: true, outName: 'portrait-social.jpg', overwrite: true });
  assert.equal(ex1.exported, true);
  assert.equal(ex1.revision, rev, 'temporary crop is restored exactly');
  assert.equal(ex1.crop.temporary, true); assert.equal(ex1.crop.restored, true);
  assert.equal(ex1.files.length, 1); assert.ok(fs.existsSync(ex1.files[0].path));
  const f = ex1.files[0];
  assert.ok(Math.abs(f.width / f.height - 4 / 5) < 0.01);
  assert.equal((await call('grade_status')).revision, rev);

  const exa = await call('grade_portrait_export', { expectedRevision: rev, preset: 'avatar' });
  const ex2 = await call('grade_portrait_export', { expectedRevision: rev, preset: 'avatar', confirm: true, longEdge: 150, cropRect: exa.suggestion.rect, outName: 'portrait-tiny.jpg', overwrite: true });
  assert.equal(ex2.exported, true);
  assert.ok(ex2.warnings.some((s) => s.includes('脸部偏小')));
});

test('portrait workflow on demo (no face) says it is not a portrait and lists skipped steps', async (t) => {
  const dataRoot = path.join(workspace, '.test-data', `portrait-demo-${process.pid}`);
  const h = createHarness({ dataRoot });
  t.after(async () => { try { await h.close(); } catch {} });
  const st = await h.call('grade_status');
  const wf = await h.call('grade_portrait_workflow', { expectedRevision: st.revision, preview: false });
  assert.equal(wf.portrait, false);
  assert.ok(['none-detected', 'model-missing'].includes(wf.faceStatus));
  assert.ok(wf.warnings.some((w) => w.includes('未检测到人脸') || w.includes('YuNet 人脸模型未安装')));
  const skinStep = wf.steps.find((s) => s.id === 'skinTone');
  assert.equal(skinStep.run, false); assert.equal(skinStep.skipReason, 'no-face');
  assert.equal(wf.steps.find((s) => s.id === 'look').skipReason, 'no-look-requested');
});

test('without the YuNet model: actionable hints and the manual path still work', { skip }, async (t) => {
  const dataRoot = path.join(workspace, '.test-data', `portrait-nomodel-${process.pid}`);
  fs.rmSync(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  const oldAppdata = process.env.APPDATA;
  fs.mkdirSync(path.join(dataRoot, 'empty-appdata'), { recursive: true });
  process.env.APPDATA = path.join(dataRoot, 'empty-appdata');
  let runtime;
  t.after(async () => { process.env.APPDATA = oldAppdata; try { await runtime?.close(); } catch {} try { fs.rmSync(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {} });
  runtime = new GradingRuntime({ mode: 'headless', inputFiles: [photo1Path], dataRoot, engineVersion: '0.23.0' });
  const tools = new Map(createTools(runtime).map((x) => [x.name, x]));
  const call = (name, args = {}) => tools.get(name).execute(args, exec);
  const st = await call('grade_status');
  const det = await call('grade_face_detect', {});
  assert.equal(det.code, 'FACE_MODEL_MISSING');
  assert.equal(det.manualAlternative, 'grade_face_set');
  assert.ok(det.remediation.includes('grade_face_set'));
  const sm = await call('grade_skin_measure', {});
  assert.equal(sm.skin.status, 'unavailable'); assert.equal(sm.skin.reason, 'face-model-missing');
  const bt = await call('grade_retouch_blemishes', {});
  assert.equal(bt.code, 'FACE_MODEL_MISSING'); assert.equal(bt.manualAlternative, 'grade_retouch_spots');
  const set = await call('grade_face_set', { rect: [0.3, 0.23, 0.87, 0.64] });
  assert.equal(set.source, 'manual');
  const sm2 = await call('grade_skin_measure', {});
  assert.equal(sm2.skin.status, 'ok');
});
