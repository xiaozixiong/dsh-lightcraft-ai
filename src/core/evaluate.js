import { GradeError } from './errors.js';

const RANGE_FIELDS = {
  medianLuma: { metric: 'lumaMedian', scale: 0.1, weight: 1, control: 'light.exposure' },
  meanLuma: { metric: 'lumaMean', scale: 0.1, weight: 0.5, control: 'light.exposure' },
  contrastSpread: { metric: 'lumaSpread', scale: 0.1, weight: 0.5, control: 'light.contrast' },
  warmth: { metric: 'colorCastRB', scale: 0.1, weight: 1, control: 'wb.temp' },
  greenMagenta: { metric: 'colorCastGM', scale: 0.05, weight: 1, control: 'wb.tint' },
  skinShare: { metric: 'skinShare', scale: 0.1, weight: 0.4, control: null },
};

const MAX_FIELDS = {
  shadowClipMax: { metric: 'shadowClip', scale: 0.01, weight: 5 },
  highlightClipMax: { metric: 'highlightClip', scale: 0.01, weight: 5 },
  clippedWhiteMax: { metric: 'clippedWhite', scale: 0.01, weight: 5 },
  clippedBlackMax: { metric: 'clippedBlack', scale: 0.01, weight: 5 },
};

export const SKIN_TARGET_KEYS = ['luma', 'hue', 'chroma', 'minScore'];
const SKIN_FIELDS = {
  luma: { metric: 'luma', tolerance: 5, scale: 15, weight: 1, arrival: 0.5, min: 0, max: 255 },
  hue: { metric: 'hue', tolerance: 3, scale: 8, weight: 1, arrival: 0.3, min: 0, max: 360 },
  chroma: { metric: 'chroma', tolerance: 0.02, scale: 0.05, weight: 1, arrival: 0.004, min: 0, max: 1 },
};

export const TARGET_KEYS = [...Object.keys(RANGE_FIELDS), ...Object.keys(MAX_FIELDS), 'skinTone'];
const NUMBER_TOLERANCE = 0.02;
// Metrics are quantised by the 8-bit preview render; a gap smaller than this cannot be closed by any control step.
const ARRIVAL_TOLERANCE = 0.002;

function parseRange(value, field) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new GradeError('EVAL_TARGET_INVALID', `${field} must be finite`);
    return [value - NUMBER_TOLERANCE, value + NUMBER_TOLERANCE];
  }
  if (Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === 'number' && Number.isFinite(v))) {
    if (value[0] > value[1]) throw new GradeError('EVAL_TARGET_INVALID', `${field} range must be [min, max] with min <= max`);
    return [value[0], value[1]];
  }
  throw new GradeError('EVAL_TARGET_INVALID', `${field} must be a number or [min, max]`, { details: { field } });
}

function parseSkinTone(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new GradeError('EVAL_TARGET_INVALID', 'skinTone must be an object such as {"minScore":80,"hue":[0,40]}', { details: { field: 'skinTone' } });
  }
  const unknown = Object.keys(value).filter((k) => !SKIN_TARGET_KEYS.includes(k));
  if (unknown.length) {
    throw new GradeError('EVAL_TARGET_INVALID', `unknown skinTone field(s): ${unknown.join(', ')}`, { remediation: `Allowed skinTone fields: ${SKIN_TARGET_KEYS.join(', ')}` });
  }
  if (Object.keys(value).length === 0) throw new GradeError('EVAL_TARGET_INVALID', 'skinTone needs at least one field');
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === 'minScore') {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100) throw new GradeError('EVAL_TARGET_INVALID', 'skinTone.minScore must be a number in [0, 100]');
      out.minScore = v;
      continue;
    }
    const spec = SKIN_FIELDS[k];
    let range;
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) throw new GradeError('EVAL_TARGET_INVALID', `skinTone.${k} must be finite`);
      range = [v - spec.tolerance, v + spec.tolerance];
    } else if (Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number' && Number.isFinite(n))) {
      if (v[0] > v[1]) throw new GradeError('EVAL_TARGET_INVALID', `skinTone.${k} range must be [min, max] with min <= max`);
      range = [v[0], v[1]];
    } else {
      throw new GradeError('EVAL_TARGET_INVALID', `skinTone.${k} must be a number or [min, max]`, { details: { field: `skinTone.${k}` } });
    }
    if (range[0] < spec.min - 1e-9 || range[1] > spec.max + 1e-9) {
      throw new GradeError('EVAL_TARGET_INVALID', `skinTone.${k} range must lie inside [${spec.min}, ${spec.max}]`, { details: { field: `skinTone.${k}`, range } });
    }
    out[k] = range;
  }
  return out;
}

export function validateTarget(target) {
  if (!target || typeof target !== 'object' || Array.isArray(target)) {
    throw new GradeError('EVAL_TARGET_INVALID', 'target must be an object; e.g. {"medianLuma":[0.4,0.5],"highlightClipMax":0.01}');
  }
  const unknown = Object.keys(target).filter((k) => !TARGET_KEYS.includes(k));
  if (unknown.length) {
    throw new GradeError('EVAL_TARGET_INVALID', `unknown target field(s): ${unknown.join(', ')}`, { remediation: `Allowed fields: ${TARGET_KEYS.join(', ')}` });
  }
  if (Object.keys(target).length === 0) {
    throw new GradeError('EVAL_TARGET_INVALID', 'target needs at least one field');
  }
  const parsed = {};
  for (const [k, v] of Object.entries(target)) {
    if (k === 'skinTone') parsed.skinTone = parseSkinTone(v);
    else if (k in RANGE_FIELDS) parsed[k] = parseRange(v, k);
    else {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new GradeError('EVAL_TARGET_INVALID', `${k} must be a non-negative finite number`);
      parsed[k] = v;
    }
  }
  return parsed;
}

function directionHint(field, dir) {
  switch (field) {
    case 'medianLuma':
    case 'meanLuma':
      return { control: 'light.exposure', suggestedDelta: dir * 0.25, note: 'EV; re-measure after applying' };
    case 'contrastSpread':
      return { control: 'light.contrast', suggestedDelta: dir * 10, note: 'slider units; re-measure after applying' };
    case 'warmth':
      return { control: 'wb.temp', suggestedDelta: dir * 250, note: 'verify direction on this photo: wb.temp is Kelvin on raws with matrices, relative elsewhere' };
    case 'greenMagenta':
      return { control: 'wb.tint', suggestedDelta: dir * 5, note: 'verify direction on this photo; positive usually moves toward magenta' };
    case 'skinShare':
      return { control: 'color.vibrance', suggestedDelta: dir * 5, note: 'weak proxy; prefer style judgement' };
    case 'skinTone.luma':
      return { control: 'mixer.red.lum', suggestedDelta: dir * 12, note: 'color mixer red luminance (measured lever for skin luma); re-measure skin after applying' };
    case 'skinTone.chroma':
      return { control: 'mixer.red.sat', suggestedDelta: dir * 10, note: 'color mixer red saturation (measured lever for skin chroma); re-measure skin after applying' };
    case 'skinTone.hue':
      return { control: 'mixer.red.hue', suggestedDelta: -dir * 8, note: 'color mixer red hue (a positive delta lowers skin hue on measured portraits); re-measure skin after applying' };
    case 'skinTone.minScore':
      return { control: 'mixer.red.sat', suggestedDelta: -6, note: 'naturalness below target: inspect skin hue/chroma/luma; the optimizer chooses which mixer control to move' };
    case 'shadowClipMax':
      return { control: 'light.shadows', suggestedDelta: 10, note: 'lift shadows or raise exposure; re-measure clipping' };
    case 'highlightClipMax':
      return { control: 'light.highlights', suggestedDelta: -10, note: 'recover highlights or lower exposure; re-measure clipping' };
    case 'clippedWhiteMax':
      return { control: 'light.highlights', suggestedDelta: -10, note: 'recover highlights; re-measure clipping' };
    case 'clippedBlackMax':
      return { control: 'light.shadows', suggestedDelta: 10, note: 'open shadows; re-measure clipping' };
    default:
      return null;
  }
}

export function evaluate(metrics, target) {
  const parsed = validateTarget(target);
  const checks = [];
  let loss = 0;
  for (const [field, spec] of Object.entries(RANGE_FIELDS)) {
    if (!(field in parsed)) continue;
    const [min, max] = parsed[field];
    const actual = metrics[spec.metric];
    if (typeof actual !== 'number') {
      checks.push({ field, metric: spec.metric, actual: null, min, max, ok: false, violation: 0, note: 'metric unavailable' });
      continue;
    }
    let violation = 0;
    let dir = 0;
    if (actual < min - ARRIVAL_TOLERANCE) { violation = min - actual; dir = 1; }
    else if (actual > max + ARRIVAL_TOLERANCE) { violation = actual - max; dir = -1; }
    const ok = violation === 0;
    if (!ok) loss += spec.weight * (violation / spec.scale) ** 2;
    checks.push({ field, metric: spec.metric, actual, min, max, ok, violation: Number(violation.toFixed(6)), direction: dir > 0 ? 'increase' : dir < 0 ? 'decrease' : 'none' });
  }
  for (const [field, spec] of Object.entries(MAX_FIELDS)) {
    if (!(field in parsed)) continue;
    const max = parsed[field];
    const actual = metrics[spec.metric];
    if (typeof actual !== 'number') {
      checks.push({ field, metric: spec.metric, actual: null, max, ok: false, violation: 0, hard: true, note: 'metric unavailable' });
      continue;
    }
    const violation = Math.max(0, actual - max);
    const ok = violation === 0;
    if (!ok) loss += spec.weight * (violation / spec.scale) ** 2;
    checks.push({ field, metric: spec.metric, actual, max, ok, violation: Number(violation.toFixed(6)), hard: true, direction: ok ? 'none' : 'decrease' });
  }
  if (parsed.skinTone) {
    const skin = metrics.skin ?? null;
    const usable = Boolean(skin && skin.status === 'ok');
    const unavailableNote = `skin measurement unavailable${skin?.reason ? `: ${skin.reason}` : ''}`;
    for (const [k, spec] of Object.entries(SKIN_FIELDS)) {
      if (!(k in parsed.skinTone)) continue;
      const [min, max] = parsed.skinTone[k];
      const field = `skinTone.${k}`;
      const actual = usable && typeof skin[k] === 'number' ? skin[k] : null;
      if (actual === null) {
        checks.push({ field, metric: `skin.${k}`, actual: null, min, max, ok: false, violation: 0, soft: true, direction: 'none', note: unavailableNote });
        continue;
      }
      let violation = 0;
      let dir = 0;
      if (actual < min - spec.arrival) { violation = min - actual; dir = 1; }
      else if (actual > max + spec.arrival) { violation = actual - max; dir = -1; }
      const ok = violation === 0;
      if (!ok) loss += spec.weight * (violation / spec.scale) ** 2;
      checks.push({ field, metric: `skin.${k}`, actual, min, max, ok, violation: Number(violation.toFixed(4)), soft: true, direction: dir > 0 ? 'increase' : dir < 0 ? 'decrease' : 'none' });
    }
    if ('minScore' in parsed.skinTone) {
      const min = parsed.skinTone.minScore;
      const actual = usable && typeof skin.score === 'number' ? skin.score : null;
      if (actual === null) {
        checks.push({ field: 'skinTone.minScore', metric: 'skin.score', actual: null, min, max: 100, ok: false, violation: 0, soft: true, direction: 'none', note: unavailableNote });
      } else {
        const violation = Math.max(0, min - actual);
        const ok = violation <= 1;
        if (!ok) loss += 1.5 * (violation / 10) ** 2;
        checks.push({ field: 'skinTone.minScore', metric: 'skin.score', actual, min, max: 100, ok, violation: Number(violation.toFixed(2)), soft: true, direction: ok ? 'none' : 'increase' });
      }
    }
  }
  const recommendations = [];
  for (const c of checks) {
    if (c.ok || !c.direction || c.direction === 'none') continue;
    const dir = c.direction === 'increase' ? 1 : -1;
    const hint = directionHint(c.field, dir);
    if (!hint) continue;
    recommendations.push({
      metric: c.metric,
      field: c.field,
      direction: c.direction,
      control: hint.control,
      suggestedDelta: hint.suggestedDelta,
      reason: c.max !== undefined ? `actual ${c.actual} exceeds limit ${c.max}` : `actual ${c.actual} outside [${c.min}, ${c.max}]`,
      note: hint.note,
    });
  }
  const pass = checks.every((c) => c.ok);
  const unavailable = checks.some((c) => c.actual === null);
  return {
    verdict: pass ? 'pass' : 'iterate',
    pass,
    unavailable,
    loss: Number(loss.toFixed(6)),
    checks,
    recommendations,
    target: parsed,
  };
}
