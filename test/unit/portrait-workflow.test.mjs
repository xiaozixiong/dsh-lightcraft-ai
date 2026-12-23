import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SKIN_TOLERANCE, skinDeviation, withinSkinTolerance, skinCorrectionOps, naturalSkinOps,
  classifySkinProblem, planPortraitWorkflow, WORKFLOW_STAGE_IDS, resolveExportPreset,
  validateSpotSpec, validateSpotChanges, validateRedeyeSpec, finalFacePixelWidth,
  portraitWarnings, faceTooSmallForBlemishes,
} from '../../src/core/portrait.js';
import { evaluate, validateTarget } from '../../src/core/evaluate.js';
import { planNextStep, metricValue } from '../../src/core/optimizer.js';

const skinOk = { status: 'ok', luma: 209.8, hue: 11.1, chroma: 0.106, score: 96, band: 'natural', hueInPlausibleRange: true, nearest: { id: 'MST2', chroma: 0.094, luma: 232.7, hex: '#f3e7db' } };

test('skin deviation and correction ops pull drift back with the measured mixer directions', () => {
  const dev = skinDeviation({ status: 'ok', luma: 200, hue: 10, chroma: 0.1 }, { status: 'ok', luma: 214, hue: 14, chroma: 0.12 });
  assert.deepEqual(dev, { luma: 14, hue: 4, chroma: 0.02 });
  assert.equal(withinSkinTolerance(dev), false);
  assert.equal(withinSkinTolerance({ luma: 1, hue: 1, chroma: 0.005 }), true);
  assert.equal(skinDeviation({ status: 'unavailable', reason: 'overexposed' }, skinOk), null);
  const ops = skinCorrectionOps({ status: 'ok', luma: 200, hue: 10, chroma: 0.1 }, { status: 'ok', luma: 214, hue: 14, chroma: 0.12 });
  assert.equal(ops.available, true); assert.equal(ops.withinTolerance, false);
  const lum = ops.ops.find((o) => o.control === 'mixer.red.lum'); const hue = ops.ops.find((o) => o.control === 'mixer.red.hue'); const sat = ops.ops.find((o) => o.control === 'mixer.red.sat');
  assert.ok(lum && lum.delta < 0); assert.ok(hue && hue.delta > 0, 'positive mixer.red.hue delta lowers skin hue'); assert.ok(sat && sat.delta < 0);
  assert.equal(skinCorrectionOps({ status: 'ok', luma: 200, hue: 10, chroma: 0.1 }, { status: 'ok', luma: 201, hue: 10.5, chroma: 0.1 }).withinTolerance, true);
  assert.equal(skinCorrectionOps(null, skinOk).available, false);
  assert.equal(SKIN_TOLERANCE.luma, 6);
});

test('naturalSkinOps moves hue back inside the plausible band and chroma toward the nearest swatch', () => {
  const cast = naturalSkinOps({ status: 'ok', luma: 209.4, hue: 280, chroma: 0.059, score: 0, nearest: { chroma: 0.094, luma: 232.7 } });
  assert.equal(cast.available, true); assert.equal(cast.withinTolerance, false);
  const hueOp = cast.ops.find((o) => o.control === 'mixer.red.hue');
  assert.ok(hueOp); assert.ok(hueOp.delta < 0, 'hue 280 -> 0 needs raising hue => negative mixer.red.hue delta');
  assert.equal(naturalSkinOps(skinOk).withinTolerance, true);
  assert.equal(naturalSkinOps({ status: 'unavailable', reason: 'overexposed' }).available, false);
  const c = classifySkinProblem(skinOk); assert.equal(c.kind, 'natural'); assert.deepEqual(c.problems, []);
  assert.equal(classifySkinProblem({ status: 'unavailable', reason: 'overexposed' }).kind, 'overexposed');
  assert.ok(classifySkinProblem({ ...skinOk, hueInPlausibleRange: false, score: 90 }).problems.includes('hue-cast'));
});

test('portrait workflow plan runs the seven stages and explains skip reasons', () => {
  const p = planPortraitWorkflow({ hasFace: true, options: {} });
  assert.deepEqual(p.map((s) => s.id), WORKFLOW_STAGE_IDS);
  assert.equal(p.find((s) => s.id === 'skinTone').run, true);
  assert.equal(p.find((s) => s.id === 'look').run, false);
  assert.equal(p.find((s) => s.id === 'texture').run, false);
  const noFace = planPortraitWorkflow({ hasFace: false, options: {} });
  assert.equal(noFace.find((s) => s.id === 'skinTone').run, false);
  assert.equal(noFace.find((s) => s.id === 'skinTone').skipReason, 'no-face');
  const withLook = planPortraitWorkflow({ hasFace: true, options: { lookId: 'portrait-clear-daily', softenSkin: true } });
  assert.equal(withLook.find((s) => s.id === 'look').run, true);
  assert.equal(withLook.find((s) => s.id === 'texture').run, true);
});

test('export presets, spot/redeye validation, pixel width warnings', () => {
  const social = resolveExportPreset({ preset: 'social' });
  assert.deepEqual(social.aspect, [4, 5]); assert.equal(social.longEdge, 1350); assert.equal(social.format, 'jpeg'); assert.equal(social.quality, 92);
  assert.equal(resolveExportPreset({ preset: 'avatar' }).longEdge, 1024);
  assert.equal(resolveExportPreset({ preset: 'idphoto' }).longEdge, 1500);
  assert.equal(resolveExportPreset({ preset: 'print6' }).orientation, 'auto');
  assert.throws(() => resolveExportPreset({ preset: 'nope' }), (e) => e.code === 'TYPE_INVALID');
  assert.throws(() => resolveExportPreset({}), (e) => e.code === 'TYPE_INVALID');

  const sp = validateSpotSpec({ mode: 'heal', points: [[0.5, 0.5]], size: 0.02 });
  assert.equal(sp.mode, 'heal'); assert.deepEqual(sp.points, [[0.5, 0.5]]);
  assert.throws(() => validateSpotSpec({ points: [] }), (e) => e.code === 'TYPE_INVALID');
  assert.throws(() => validateSpotSpec({ points: [[0.5, 0.5]], size: 9 }), (e) => e.code === 'VALUE_OUT_OF_RANGE');
  assert.throws(() => validateSpotChanges({ points: [[0.1, 0.1]] }), (e) => e.code === 'TYPE_INVALID' && /silently ignores points/.test(e.message));
  assert.deepEqual(validateSpotChanges({ move: [0.01, 0.02] }).move, [0.01, 0.02]);
  assert.equal(validateRedeyeSpec({ center: [0.4, 0.4], rx: 0.02, ry: 0.02 }).rx, 0.02);
  assert.throws(() => validateRedeyeSpec({ center: [0.4, 0.4], rx: 0, ry: 0.02 }), (e) => e.code === 'VALUE_OUT_OF_RANGE');

  assert.equal(finalFacePixelWidth({ cropPixel: { cropWidth: 600, cropHeight: 600, faceWidth: 200 }, longEdge: 1200 }), 400);
  assert.equal(finalFacePixelWidth({ cropPixel: { cropWidth: 600, cropHeight: 600, faceWidth: 200 }, longEdge: 0 }), 200);
  assert.equal(finalFacePixelWidth({ cropPixel: null }), null);
  assert.ok(portraitWarnings({ facePixelWidth: 150 }).some((s) => s.includes('脸部偏小')));
  assert.ok(portraitWarnings({ facePixelWidth: 300, cropContainsFace: false }).some((s) => s.includes('裁剪框没有完整包含人脸')));
  assert.equal(faceTooSmallForBlemishes({ x0: 0, x1: 0.1, y0: 0, y1: 0.1 }, 500), true);
  assert.equal(faceTooSmallForBlemishes({ x0: 0, x1: 0.5, y0: 0, y1: 0.5 }, 500), false);
});

test('evaluate and optimizer accept skinTone soft targets and skip unavailable skin readings', () => {
  const base = { lumaMedian: 0.5, lumaMean: 0.5, lumaSpread: 0.5, colorCastRB: 0.05, colorCastGM: 0, skinShare: 0.3, shadowClip: 0, highlightClip: 0, clippedWhite: 0, clippedBlack: 0 };
  const target = { skinTone: { luma: [190, 230], hue: [5, 30], chroma: [0.08, 0.2], minScore: 80 } };
  assert.doesNotThrow(() => validateTarget(target));
  const good = evaluate({ ...base, skin: skinOk }, target);
  assert.equal(good.pass, true); assert.equal(good.unavailable, false); assert.equal(good.loss, 0);
  const badSkin = { ...skinOk, hue: 280, hueInPlausibleRange: false, score: 2 };
  const bad = evaluate({ ...base, skin: badSkin }, target);
  assert.equal(bad.pass, false); assert.ok(bad.checks.some((c) => c.field === 'skinTone.hue' && !c.ok));
  const unav = evaluate({ ...base, skin: { status: 'unavailable', reason: 'overexposed' } }, target);
  assert.equal(unav.pass, false); assert.equal(unav.unavailable, true); assert.equal(unav.loss, 0);
  const step = planNextStep({ metrics: { ...base, skin: badSkin }, evaluation: evaluate({ ...base, skin: badSkin }, { skinTone: { hue: [5, 30] } }), controls: [{ id: 'mixer.red.hue', value: 0, min: -100, max: 100, decimals: 0, step: 1 }, { id: 'mixer.red.sat', value: 0, min: -100, max: 100, decimals: 0, step: 1 }, { id: 'mixer.red.lum', value: 0, min: -100, max: 100, decimals: 0, step: 1 }, { id: 'light.exposure', value: 0, min: -5, max: 5, decimals: 2, step: 0.01 }] });
  assert.ok(step); assert.equal(step.control, 'mixer.red.hue');
  const none = planNextStep({ metrics: { ...base, skin: { status: 'unavailable', reason: 'overexposed' } }, evaluation: unav, controls: [{ id: 'light.exposure', value: 0, min: -5, max: 5, decimals: 2, step: 0.01 }] });
  assert.equal(none, null, 'unavailable skin must not push any exposure fix');
  assert.equal(metricValue({ skin: skinOk }, 'skin.luma'), 209.8);
});
