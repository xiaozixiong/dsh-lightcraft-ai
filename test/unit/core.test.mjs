import test from 'node:test';
import assert from 'node:assert/strict';
import { computeMetrics } from '../../src/core/metrics.js';
import { evaluate, validateTarget } from '../../src/core/evaluate.js';
import { planEdits } from '../../src/core/validate-edits.js';
import { GradeError } from '../../src/core/errors.js';
import { canonicalize, revisionOf } from '../../src/core/canonical.js';
import { diffControls, validateRecipe, RECIPE_SCHEMA } from '../../src/core/recipe.js';

function syntheticWaveform() {
  // levels=3, columns=1, rows top-down (value 1, 0.5, 0): counts 1, 2, 1 => total 4.
  const mk = (a, b, c, extra = {}) => ({ counts: [a, b, c], ...extra });
  return {
    total: 4, levels: 3, columns: 1,
    counts: [1, 2, 1],
    clippedWhite: 1, clippedBlack: 1,
    red: mk(1, 2, 1, { clippedHigh: 1, clippedLow: 1 }),
    green: mk(1, 2, 1, { clippedHigh: 0, clippedLow: 0 }),
    blue: mk(1, 2, 1, { clippedHigh: 0, clippedLow: 0 }),
  };
}

test('computeMetrics derives luma percentiles, clipping and channel statistics', () => {
  const m = computeMetrics(syntheticWaveform(), { skinShare: 0.25, reach: 0.6 });
  assert.equal(m.lumaMean, 0.5);
  assert.equal(m.lumaMedian, 0.5);
  assert.equal(m.lumaP5, 0);
  assert.equal(m.lumaP95, 1);
  assert.equal(m.lumaSpread, 1);
  assert.equal(m.shadowClip, 0.25);
  assert.equal(m.highlightClip, 0.25);
  assert.equal(m.clippedWhite, 0.25);
  assert.equal(m.clippedBlack, 0.25);
  assert.equal(m.rMean, 0.5);
  assert.equal(m.gMean, 0.5);
  assert.equal(m.bMean, 0.5);
  assert.equal(m.colorCastRB, 0);
  assert.equal(m.colorCastGM, 0);
  assert.equal(m.rClipHigh, 0.25);
  assert.equal(m.skinShare, 0.25);
  assert.equal(m.vectorscopeReach, 0.6);
});

test('computeMetrics rejects malformed waveform matrices', () => {
  assert.throws(() => computeMetrics({ total: 4, levels: 3, columns: 2, counts: [1, 2, 1] }, {}), /levels × columns/);
});

test('validateTarget accepts documented fields and rejects unknown or malformed ones', () => {
  const t = validateTarget({ medianLuma: [0.4, 0.5], highlightClipMax: 0.01, warmth: 0.02 });
  assert.deepEqual(t.medianLuma, [0.4, 0.5]);
  assert.equal(t.warmth[0], 0);
  assert.equal(t.warmth[1], 0.04);
  assert.throws(() => validateTarget({ nope: 1 }), (e) => e instanceof GradeError && e.code === 'EVAL_TARGET_INVALID');
  assert.throws(() => validateTarget({ medianLuma: [0.6, 0.4] }), /min <= max/);
  assert.throws(() => validateTarget({}), /at least one/);
  assert.throws(() => validateTarget({ highlightClipMax: -1 }), /non-negative/);
});

test('evaluate passes when metrics are inside targets and iterates with suggestions when not', () => {
  const metrics = { lumaMedian: 0.45, lumaMean: 0.45, lumaSpread: 0.4, colorCastRB: 0, colorCastGM: 0, skinShare: 0.2, shadowClip: 0.001, highlightClip: 0.002, clippedWhite: 0, clippedBlack: 0 };
  const pass = evaluate(metrics, { medianLuma: [0.4, 0.5], highlightClipMax: 0.01 });
  assert.equal(pass.verdict, 'pass');
  assert.equal(pass.loss, 0);
  assert.equal(pass.recommendations.length, 0);

  const iterate = evaluate({ ...metrics, lumaMedian: 0.3, highlightClip: 0.05 }, { medianLuma: [0.4, 0.5], highlightClipMax: 0.01 });
  assert.equal(iterate.verdict, 'iterate');
  assert.ok(iterate.loss > 0);
  assert.ok(iterate.recommendations.some((r) => r.control === 'light.exposure' && r.direction === 'increase'));
  assert.ok(iterate.recommendations.some((r) => r.control === 'light.highlights' && r.suggestedDelta < 0));
});

function fakeControls() {
  return [
    { id: 'light.exposure', min: -5, max: 5, decimals: 2, step: 0.01, value: 0.25 },
    { id: 'light.shadows', min: -100, max: 100, decimals: 0, step: 1, value: 0 },
  ];
}

test('planEdits validates, rounds and rejects out-of-range instead of clamping', () => {
  const { plan, values } = planEdits([{ control: 'light.exposure', delta: 0.104 }, { control: 'light.shadows', value: 15.4 }], fakeControls());
  assert.deepEqual(values, { 'light.exposure': 0.35, 'light.shadows': 15 });
  assert.equal(plan.length, 2);
  const err = (() => { try { planEdits([{ control: 'light.exposure', value: 999 }], fakeControls()); } catch (e) { return e; } })();
  assert.equal(err.code, 'VALUE_OUT_OF_RANGE');
  const unknown = (() => { try { planEdits([{ control: 'x.y', value: 1 }], fakeControls()); } catch (e) { return e; } })();
  assert.equal(unknown.code, 'UNKNOWN_CONTROL');
  const dup = (() => { try { planEdits([{ control: 'light.shadows', value: 1 }, { control: 'light.shadows', value: 2 }], fakeControls()); } catch (e) { return e; } })();
  assert.equal(dup.code, 'DUPLICATE_CONTROL');
  const nonfinite = (() => { try { planEdits([{ control: 'light.shadows', value: Number.NaN }], fakeControls()); } catch (e) { return e; } })();
  assert.equal(nonfinite.code, 'NON_FINITE_NUMBER');
  const noop = planEdits([{ control: 'light.shadows', value: 0 }], fakeControls());
  assert.equal(noop.plan[0].noop, true);
});

test('canonicalize and revisionOf are key-order independent and state sensitive', () => {
  assert.equal(canonicalize({ b: 1, a: [2, { d: 3, c: 4 }] }), canonicalize({ a: [2, { c: 4, d: 3 }], b: 1 }));
  const p1 = { id: 1, develop: { process: 19, light: { exposure: 0 } }, history: [], edited: false };
  const p2 = { id: 1, develop: { light: { exposure: 0 }, process: 19 }, history: [], edited: false };
  const p3 = { id: 1, develop: { process: 19, light: { exposure: 0.1 } }, history: [], edited: true };
  assert.equal(revisionOf(p1), revisionOf(p2));
  assert.notEqual(revisionOf(p1), revisionOf(p3));
  assert.match(revisionOf(p1), /^sha256:[0-9a-f]{64}$/);
});

test('recipe validation and control diff', () => {
  const recipe = { schema: RECIPE_SCHEMA, name: 'demo', engine: { version: '0.23.0' }, final: { develop: { process: 19 } } };
  assert.equal(validateRecipe(recipe), recipe);
  assert.throws(() => validateRecipe({ ...recipe, schema: 'other' }), (e) => e.code === 'RECIPE_INVALID');
  const diff = diffControls([{ id: 'a', value: 0 }, { id: 'b', value: 1 }], [{ id: 'a', value: 2, label: 'A' }, { id: 'b', value: 1 }]);
  assert.deepEqual(diff, [{ control: 'a', before: 0, after: 2, label: 'A' }]);
});
