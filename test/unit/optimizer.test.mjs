import test from 'node:test';
import assert from 'node:assert/strict';
import { planNextStep } from '../../src/core/optimizer.js';
import { evaluate } from '../../src/core/evaluate.js';

function controls(overrides = {}) {
  const base = {
    'light.exposure': { id: 'light.exposure', value: 0, min: -5, max: 5, decimals: 2 },
    'light.contrast': { id: 'light.contrast', value: 0, min: -100, max: 100, decimals: 0 },
    'wb.temp': { id: 'wb.temp', value: 6500, min: 2000, max: 50000, decimals: 0 },
    'wb.tint': { id: 'wb.tint', value: 0, min: -150, max: 150, decimals: 0 },
    'light.highlights': { id: 'light.highlights', value: 0, min: -100, max: 100, decimals: 0 },
    'light.shadows': { id: 'light.shadows', value: 0, min: -100, max: 100, decimals: 0 },
  };
  for (const [k, v] of Object.entries(overrides)) Object.assign(base[k], v);
  return Object.values(base);
}

const metrics = { lumaMedian: 0.4, lumaMean: 0.4, lumaSpread: 0.3, colorCastRB: 0, colorCastGM: 0, shadowClip: 0.001, highlightClip: 0.02, clippedWhite: 0.02, clippedBlack: 0.001 };

test('optimizer prioritizes hard clipping limits and decreases highlights', () => {
  const evaluation = evaluate(metrics, { highlightClipMax: 0.005 });
  const step = planNextStep({ metrics, evaluation, controls: controls() });
  assert.equal(step.control, 'light.highlights');
  assert.ok(step.delta < 0);
});

test('optimizer increases exposure when median luma is below range', () => {
  const evaluation = evaluate(metrics, { medianLuma: [0.45, 0.5] });
  const step = planNextStep({ metrics, evaluation, controls: controls() });
  assert.equal(step.control, 'light.exposure');
  assert.ok(step.delta > 0);
});

test('optimizer uses learned response gain and respects control bounds', () => {
  const evaluation = evaluate(metrics, { medianLuma: [0.45, 0.5] });
  const step = planNextStep({ metrics, evaluation, controls: controls({ 'light.exposure': { value: 4.9 } }), responses: { 'light.exposure:lumaMedian': 0.5 } });
  // desired +0.05 metric / 0.5 gain = +0.1 EV, but only 0.1 room before max 5; rounded step is 0.1
  assert.equal(step.control, 'light.exposure');
  assert.ok(step.delta > 0 && step.delta <= 0.1);
});

test('optimizer returns null when nothing applicable', () => {
  const okMetrics = { ...metrics };
  const evaluation = evaluate(okMetrics, { medianLuma: [0.3, 0.5] });
  assert.equal(evaluation.pass, true);
  assert.equal(planNextStep({ metrics: okMetrics, evaluation, controls: controls() }), null);
});
