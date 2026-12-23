import { GradeError } from './errors.js';
import { signedHueDelta } from './skin-sampler.js';
import { loadSkinToneLibrary } from './skin.js';

const FIELD_TO_CONTROL = {
  medianLuma: { control: 'light.exposure', metric: 'lumaMedian', defaultStep: 0.25, maxStep: 0.5 },
  meanLuma: { control: 'light.exposure', metric: 'lumaMean', defaultStep: 0.2, maxStep: 0.4 },
  contrastSpread: { control: 'light.contrast', metric: 'lumaSpread', defaultStep: 12, maxStep: 25 },
  warmth: { control: 'wb.temp', metric: 'colorCastRB', defaultStep: 300, maxStep: 1200 },
  greenMagenta: { control: 'wb.tint', metric: 'colorCastGM', defaultStep: 6, maxStep: 12 },
};

const CAP_TO_CONTROL = {
  highlightClipMax: { control: 'light.highlights', metric: 'highlightClip', defaultStep: 15, maxStep: 30 },
  clippedWhiteMax: { control: 'light.highlights', metric: 'clippedWhite', defaultStep: 15, maxStep: 30 },
  shadowClipMax: { control: 'light.shadows', metric: 'shadowClip', defaultStep: 15, maxStep: 30 },
  clippedBlackMax: { control: 'light.shadows', metric: 'clippedBlack', defaultStep: 15, maxStep: 30 },
};

// Levers measured on isolated portrait copies: mixer.orange.* had no effect; the red mixer carries skin luma/chroma/hue.
const SKIN_TO_CONTROL = {
  'skinTone.luma': { metric: 'skin.luma', options: [{ control: 'mixer.red.lum', defaultStep: 12, maxStep: 25 }, { control: 'light.exposure', defaultStep: 0.15, maxStep: 0.3 }] },
  'skinTone.chroma': { metric: 'skin.chroma', options: [{ control: 'mixer.red.sat', defaultStep: 10, maxStep: 25 }, { control: 'color.saturation', defaultStep: 8, maxStep: 20 }, { control: 'color.vibrance', defaultStep: 8, maxStep: 20 }] },
  // Positive mixer.red.hue lowers skin hue on the measured portraits, so its default step is inverted.
  'skinTone.hue': { metric: 'skin.hue', options: [{ control: 'mixer.red.hue', defaultStep: 15, maxStep: 30, defaultSign: -1 }] },
};

/** Priority of soft fields when several are failing. Hard clip limits always win. */
const SOFT_PRIORITY = ['medianLuma', 'warmth', 'greenMagenta', 'contrastSpread', 'meanLuma'];

/** Read a flat metric or a nested skin reading (skin.luma, skin.hue, skin.chroma, skin.score). */
export function metricValue(metrics, key) {
  if (typeof key === 'string' && key.startsWith('skin.')) {
    const skin = metrics?.skin;
    if (!skin || skin.status !== 'ok') return undefined;
    const v = skin[key.slice(5)];
    return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  }
  return metrics?.[key];
}

function controlValue(controls, id) {
  return controls.find((c) => c.id === id) ?? null;
}

function makeCandidate(controls, controlId, delta, maxStep) {
  const c = controlValue(controls, controlId);
  if (!c) return null;
  if (!Number.isFinite(delta) || Math.abs(delta) < 1e-9) return null;
  const clamped = Math.max(-maxStep, Math.min(maxStep, delta));
  const target = c.value + clamped;
  const bounded = Math.max(c.min, Math.min(c.max, target));
  const effective = Number((bounded - c.value).toFixed(c.decimals ?? 4));
  if (!Number.isFinite(effective) || Math.abs(effective) < 1e-9) return null;
  return { control: controlId, delta: effective, maxStep, current: c.value };
}

function responseDelta({ controls, controlId, metric, desiredMetricDelta, responses, maxStep, defaultStep, defaultSign = 1 }) {
  const c = controlValue(controls, controlId);
  if (!c) return null;
  const gain = responses[`${controlId}:${metric}`];
  let delta = null;
  let fromStoredGain = false;
  if (typeof gain === 'number' && Number.isFinite(gain) && Math.abs(gain) > 1e-6) {
    const ideal = desiredMetricDelta / gain;
    if (Number.isFinite(ideal) && Math.abs(ideal) > 1e-9) {
      delta = ideal;
      fromStoredGain = true;
    }
  }
  if (delta === null) delta = Math.sign(desiredMetricDelta || 1) * defaultSign * defaultStep;
  // Never let the learned gain flip the intended direction.
  if (delta !== 0 && Math.sign(delta) !== Math.sign(desiredMetricDelta || delta) * defaultSign) {
    delta = Math.sign(desiredMetricDelta || 1) * defaultSign * defaultStep;
    fromStoredGain = false;
  }
  const candidate = makeCandidate(controls, controlId, delta, maxStep);
  return candidate && { ...candidate, fromStoredGain };
}

function naturalnessMove(skin, controls) {
  if (!skin || skin.status !== 'ok') return null;
  const lib = loadSkinToneLibrary();
  const [lo, hi] = lib.scoring.plausibleHueRange;
  const tryMove = (field, desired) => {
    if (!desired || Math.abs(desired) < 1e-9) return null;
    const spec = SKIN_TO_CONTROL[field];
    for (const opt of spec.options) {
      if (!controlValue(controls, opt.control)) continue;
      const candidate = makeCandidate(controls, opt.control, Math.sign(desired) * (opt.defaultSign ?? 1) * opt.defaultStep, opt.maxStep);
      if (candidate) return { ...candidate, field, metric: spec.metric };
    }
    return null;
  };
  if (skin.hueInPlausibleRange === false) {
    const toLo = signedHueDelta(skin.hue, lo);
    const toHi = signedHueDelta(skin.hue, hi);
    const move = tryMove('skinTone.hue', Math.abs(toLo) <= Math.abs(toHi) ? toLo : toHi);
    if (move) return move;
  }
  const nearest = skin.nearest;
  if (nearest) {
    const dChroma = nearest.chroma - skin.chroma;
    if (Math.abs(dChroma) > 0.08) {
      const move = tryMove('skinTone.chroma', dChroma);
      if (move) return move;
    }
    const dLuma = nearest.luma - skin.luma;
    if (Math.abs(dLuma) > 30) {
      const move = tryMove('skinTone.luma', dLuma);
      if (move) return move;
    }
  }
  return null;
}

/**
 * Deterministic next move for grade_optimize. One control per step keeps attribution clean and lets
 * the caller learn the engine's response gain (responses is a map "control:metric" -> metric per unit).
 */
export function planNextStep({ metrics = {}, evaluation, controls = [], responses = {} } = {}) {
  if (!evaluation || !Array.isArray(evaluation.checks)) throw new GradeError('EVAL_TARGET_INVALID', 'evaluation.checks required');
  // 1) hard clipping constraints
  for (const check of evaluation.checks) {
    if (!check.hard || check.ok) continue;
    const spec = CAP_TO_CONTROL[check.field];
    if (!spec) continue;
    const actual = metricValue(metrics, spec.metric);
    if (typeof actual !== 'number') continue;
    const desiredMetricDelta = Number(check.max) - actual; // both clip types must go down
    const candidate = responseDelta({ controls, controlId: spec.control, metric: spec.metric, desiredMetricDelta, responses, maxStep: spec.maxStep, defaultStep: spec.defaultStep });
    if (candidate) return { ...candidate, field: check.field, metric: spec.metric, reason: `${check.field} ${actual.toFixed(4)} above limit ${check.max}` };
  }
  // 2) soft ranges in priority order
  for (const field of SOFT_PRIORITY) {
    const check = evaluation.checks.find((c) => c.field === field);
    if (!check || check.ok) continue;
    const spec = FIELD_TO_CONTROL[field];
    if (!spec) continue;
    const actual = metricValue(metrics, spec.metric);
    if (typeof actual !== 'number') continue;
    const desiredMetricDelta = check.actual < check.min ? check.min - actual : check.max - actual;
    const candidate = responseDelta({ controls, controlId: spec.control, metric: spec.metric, desiredMetricDelta, responses, maxStep: spec.maxStep, defaultStep: spec.defaultStep });
    if (candidate) return { ...candidate, field, metric: spec.metric, reason: `${field} ${actual.toFixed(4)} outside [${check.min}, ${check.max}]` };
  }
  // 3) soft skin-tone ranges (unavailable readings are skipped: never push exposure on a clipped skin reading)
  for (const field of ['skinTone.hue', 'skinTone.chroma', 'skinTone.luma']) {
    const check = evaluation.checks.find((c) => c.field === field);
    if (!check || check.ok || check.direction === 'none' || check.actual === null) continue;
    const spec = SKIN_TO_CONTROL[field];
    if (!spec) continue;
    const actual = metricValue(metrics, spec.metric);
    if (typeof actual !== 'number') continue;
    const desiredMetricDelta = check.actual < check.min ? check.min - actual : check.max - actual;
    for (const opt of spec.options) {
      if (!controlValue(controls, opt.control)) continue;
      const candidate = responseDelta({ controls, controlId: opt.control, metric: spec.metric, desiredMetricDelta, responses, maxStep: opt.maxStep, defaultStep: opt.defaultStep, defaultSign: opt.defaultSign ?? 1 });
      if (candidate) return { ...candidate, field, metric: spec.metric, reason: `${field} ${actual} outside [${check.min}, ${check.max}]` };
    }
  }
  const scoreCheck = evaluation.checks.find((c) => c.field === 'skinTone.minScore');
  if (scoreCheck && !scoreCheck.ok && scoreCheck.actual !== null) {
    const move = naturalnessMove(metrics.skin, controls);
    if (move) return { ...move, reason: `skin naturalness score ${metrics.skin.score} below target ${scoreCheck.min}` };
  }
  return null;
}

export function optimizerLimits(config = {}) {
  const maxIterations = Number.isInteger(config.maxIterations) ? config.maxIterations : 6;
  return { maxIterations: Math.max(1, Math.min(12, maxIterations)) };
}
