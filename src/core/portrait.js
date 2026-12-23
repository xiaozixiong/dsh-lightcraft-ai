import { GradeError } from './errors.js';
import { signedHueDelta } from './skin-sampler.js';
import { loadSkinToneLibrary } from './skin.js';

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const round = (x, d) => { const f = 10 ** d; return Math.round(x * f) / f; };

export const EXPORT_PRESETS = Object.freeze({
  avatar: { id: 'avatar', label: '头像 1:1', aspect: [1, 1], orientation: 'given', longEdge: 1024, format: 'jpeg', quality: 92 },
  social: { id: 'social', label: '社交媒体竖图 4:5', aspect: [4, 5], orientation: 'given', longEdge: 1350, format: 'jpeg', quality: 92 },
  idphoto: { id: 'idphoto', label: '证件照 5:7', aspect: [5, 7], orientation: 'given', longEdge: 1500, format: 'jpeg', quality: 95 },
  print6: { id: 'print6', label: '冲印 6 寸 3:2', aspect: [3, 2], orientation: 'auto', longEdge: 1800, format: 'jpeg', quality: 95 },
});

export function resolveExportPreset({ preset, aspect, longEdge, format, quality } = {}) {
  const base = preset ? EXPORT_PRESETS[preset] : null;
  if (preset && !base) {
    throw new GradeError('TYPE_INVALID', `unknown export preset "${preset}"`, { remediation: `Use one of: ${Object.keys(EXPORT_PRESETS).join(', ')}` });
  }
  if (!base && aspect === undefined) throw new GradeError('TYPE_INVALID', 'provide preset or aspect');
  const out = {
    id: base?.id ?? 'custom',
    label: base?.label ?? '自定义比例',
    aspect: aspect !== undefined ? aspect : base.aspect,
    orientation: base?.orientation ?? 'given',
    longEdge: longEdge !== undefined ? longEdge : (base?.longEdge ?? 0),
    format: format ?? base?.format ?? 'jpeg',
    quality: quality !== undefined ? quality : (base?.quality ?? 92),
  };
  if (!Number.isInteger(out.longEdge) || out.longEdge < 0) throw new GradeError('TYPE_INVALID', 'longEdge must be an integer >= 0');
  if (!Number.isInteger(out.quality) || out.quality < 1 || out.quality > 100) throw new GradeError('TYPE_INVALID', 'quality must be an integer in [1, 100]');
  return out;
}

function point(value, name) {
  let x;
  let y;
  if (Array.isArray(value) && value.length === 2) [x, y] = value;
  else if (value && typeof value === 'object') ({ x, y } = value);
  else throw new GradeError('TYPE_INVALID', `${name} must be [x,y]`);
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new GradeError('NON_FINITE_NUMBER', `${name} coordinates must be finite numbers`);
  return [x, y];
}

function bounded(value, name, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new GradeError('NON_FINITE_NUMBER', `${name} must be a finite number`);
  if (value < min || value > max) {
    throw new GradeError('VALUE_OUT_OF_RANGE', `${name}: ${value} is outside [${min}, ${max}]`, { details: { field: name, value, min, max } });
  }
  return value;
}

const SPOT_MODES = ['remove', 'heal', 'clone', 'fill'];
const SPOT_ADD_KEYS = ['mode', 'points', 'size', 'feather', 'opacity', 'source'];
const SPOT_CHANGE_KEYS = ['move', 'source', 'moveSource', 'size', 'feather', 'opacity', 'mode'];

/** Validate one spot.add payload. points are normalized full-frame coordinates; size is a fraction of the long edge. */
export function validateSpotSpec(raw, name = 'spot') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new GradeError('TYPE_INVALID', `${name} must be an object`);
  const extra = Object.keys(raw).filter((k) => !SPOT_ADD_KEYS.includes(k));
  if (extra.length) throw new GradeError('TYPE_INVALID', `${name} has unknown field(s): ${extra.join(', ')}`, { remediation: `Allowed fields: ${SPOT_ADD_KEYS.join(', ')}` });
  if (!Array.isArray(raw.points) || raw.points.length === 0) throw new GradeError('TYPE_INVALID', `${name}.points must be a non-empty array of [x,y]`);
  if (raw.points.length > 16) throw new GradeError('VALUE_OUT_OF_RANGE', `${name}.points accepts at most 16 points`);
  const points = raw.points.map((p, i) => {
    const [x, y] = point(p, `${name}.points[${i}]`);
    bounded(x, `${name}.points[${i}][0]`, 0, 1);
    bounded(y, `${name}.points[${i}][1]`, 0, 1);
    return [x, y];
  });
  const out = { points };
  const mode = raw.mode ?? 'heal';
  if (!SPOT_MODES.includes(mode)) throw new GradeError('TYPE_INVALID', `${name}.mode must be one of: ${SPOT_MODES.join(', ')}`);
  out.mode = mode;
  if (raw.size !== undefined) out.size = bounded(raw.size, `${name}.size`, 0.0005, 0.5);
  if (raw.feather !== undefined) out.feather = bounded(raw.feather, `${name}.feather`, 0, 100);
  if (raw.opacity !== undefined) out.opacity = bounded(raw.opacity, `${name}.opacity`, 0, 100);
  if (raw.source !== undefined) {
    const [dx, dy] = point(raw.source, `${name}.source`);
    bounded(dx, `${name}.source[0]`, -1, 1);
    bounded(dy, `${name}.source[1]`, -1, 1);
    out.source = [dx, dy];
  }
  return out;
}

/** Validate spot.update changes. LightCraft ignores points on update, so moving is expressed as a delta via move. */
export function validateSpotChanges(raw, name = 'changes') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new GradeError('TYPE_INVALID', `${name} must be an object`);
  if (raw.points !== undefined) {
    throw new GradeError('TYPE_INVALID', `${name}.points is not supported: LightCraft spot.update silently ignores points; use move:[dx,dy] to shift the target`, {
      remediation: 'Pass move as a normalized delta added to the current target, or delete the spot and add a new one at the new location.',
    });
  }
  const extra = Object.keys(raw).filter((k) => !SPOT_CHANGE_KEYS.includes(k));
  if (extra.length) throw new GradeError('TYPE_INVALID', `${name} has unknown field(s): ${extra.join(', ')}`, { remediation: `Allowed fields: ${SPOT_CHANGE_KEYS.join(', ')}` });
  const keys = Object.keys(raw);
  if (!keys.length) throw new GradeError('TYPE_INVALID', `${name} needs at least one of: ${SPOT_CHANGE_KEYS.join(', ')}`);
  const out = {};
  if (raw.move !== undefined) {
    const [dx, dy] = point(raw.move, `${name}.move`);
    bounded(dx, `${name}.move[0]`, -1, 1);
    bounded(dy, `${name}.move[1]`, -1, 1);
    out.move = [dx, dy];
  }
  if (raw.moveSource !== undefined) {
    const [dx, dy] = point(raw.moveSource, `${name}.moveSource`);
    bounded(dx, `${name}.moveSource[0]`, -1, 1);
    bounded(dy, `${name}.moveSource[1]`, -1, 1);
    out.moveSource = [dx, dy];
  }
  if (raw.source !== undefined) {
    const [dx, dy] = point(raw.source, `${name}.source`);
    bounded(dx, `${name}.source[0]`, -1, 1);
    bounded(dy, `${name}.source[1]`, -1, 1);
    out.source = [dx, dy];
  }
  if (raw.size !== undefined) out.size = bounded(raw.size, `${name}.size`, 0.0005, 0.5);
  if (raw.feather !== undefined) out.feather = bounded(raw.feather, `${name}.feather`, 0, 100);
  if (raw.opacity !== undefined) out.opacity = bounded(raw.opacity, `${name}.opacity`, 0, 100);
  if (raw.mode !== undefined) {
    if (!SPOT_MODES.includes(raw.mode)) throw new GradeError('TYPE_INVALID', `${name}.mode must be one of: ${SPOT_MODES.join(', ')}`);
    out.mode = raw.mode;
  }
  return out;
}

const REDEYE_KEYS = ['center', 'rx', 'ry', 'pet', 'pupilSize', 'darken'];

/** Validate one redeye.add payload. center is normalized full-frame; rx/ry are fractions of the long edge. */
export function validateRedeyeSpec(raw, name = 'eye') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new GradeError('TYPE_INVALID', `${name} must be an object`);
  const extra = Object.keys(raw).filter((k) => !REDEYE_KEYS.includes(k));
  if (extra.length) throw new GradeError('TYPE_INVALID', `${name} has unknown field(s): ${extra.join(', ')}`, { remediation: `Allowed fields: ${REDEYE_KEYS.join(', ')}` });
  const [cx, cy] = point(raw.center, `${name}.center`);
  bounded(cx, `${name}.center[0]`, 0, 1);
  bounded(cy, `${name}.center[1]`, 0, 1);
  const rx = bounded(raw.rx, `${name}.rx`, 0.0005, 1);
  const ry = bounded(raw.ry, `${name}.ry`, 0.0005, 1);
  const out = { center: [cx, cy], rx, ry };
  if (raw.pet !== undefined) {
    if (typeof raw.pet !== 'boolean') throw new GradeError('TYPE_INVALID', `${name}.pet must be a boolean`);
    out.pet = raw.pet;
  }
  if (raw.pupilSize !== undefined) out.pupilSize = bounded(raw.pupilSize, `${name}.pupilSize`, 0, 100);
  if (raw.darken !== undefined) out.darken = bounded(raw.darken, `${name}.darken`, 0, 100);
  return out;
}

/** Tolerance for "skin has not drifted" when protectSkin is on. */
export const SKIN_TOLERANCE = Object.freeze({ luma: 6, hue: 4, chroma: 0.025 });

// Measured on isolated real portraits: +80 mixer.red.lum moved skin luma about +9..+16; +80 mixer.red.sat moved
// chroma +0.078..+0.137; +80 mixer.red.hue moved hue about -4..-6 degrees (a positive delta lowers skin hue).
// The per-unit gains are deliberately conservative here.
const LUMA_GAIN_PER_UNIT = 0.15;
const CHROMA_GAIN_PER_UNIT = 0.0013;
const HUE_GAIN_PER_UNIT = 0.06;

/** Signed drift of an "after" skin reading relative to a "before" reading. */
export function skinDeviation(before, after) {
  if (!before || before.status !== 'ok' || !after || after.status !== 'ok') return null;
  return {
    luma: round(after.luma - before.luma, 1),
    hue: round(signedHueDelta(before.hue, after.hue), 1),
    chroma: round(after.chroma - before.chroma, 3),
  };
}

export function withinSkinTolerance(deviation, tolerance = SKIN_TOLERANCE) {
  if (!deviation) return false;
  return Math.abs(deviation.luma) <= tolerance.luma && Math.abs(deviation.hue) <= tolerance.hue && Math.abs(deviation.chroma) <= tolerance.chroma;
}

/**
 * Compute color-mixer corrections that pull the skin reading back toward its pre-grade values.
 * Returns an empty ops list when the drift is inside tolerance, or available:false when a reading is missing.
 */
export function skinCorrectionOps(before, after, tolerance = SKIN_TOLERANCE) {
  const deviation = skinDeviation(before, after);
  if (!deviation) return { available: false, withinTolerance: false, deviation: null, ops: [] };
  if (withinSkinTolerance(deviation, tolerance)) return { available: true, withinTolerance: true, deviation, ops: [] };
  const ops = [];
  const dLum = Math.round(clamp(-deviation.luma / LUMA_GAIN_PER_UNIT, -25, 25));
  if (Math.abs(dLum) >= 1) ops.push({ control: 'mixer.red.lum', delta: dLum });
  // A positive mixer.red.hue delta lowers hue, so a positive hue drift is pulled back with a positive delta.
  const dHue = Math.round(clamp(deviation.hue / HUE_GAIN_PER_UNIT, -20, 20));
  if (Math.abs(dHue) >= 1) ops.push({ control: 'mixer.red.hue', delta: dHue });
  const dSat = Math.round(clamp(-deviation.chroma / CHROMA_GAIN_PER_UNIT, -25, 25));
  if (Math.abs(dSat) >= 1) ops.push({ control: 'mixer.red.sat', delta: dSat });
  return { available: true, withinTolerance: false, deviation, desiredDelta: { luma: round(-deviation.luma, 1), hue: round(-deviation.hue, 1), chroma: round(-deviation.chroma, 3) }, ops };
}

/**
 * Corrections that move a skin reading toward the natural range: hue back inside the plausible band and chroma
 * toward the nearest Monk swatch when it is clearly off. Skin depth (luma) is left alone; exposure handles clipping.
 */
export function naturalSkinOps(skin) {
  if (!skin || skin.status !== 'ok') {
    return { available: false, reason: skin?.reason ?? 'no_skin_measurement', withinTolerance: false, desiredDelta: null, ops: [] };
  }
  const lib = loadSkinToneLibrary();
  const [lo, hi] = lib.scoring.plausibleHueRange;
  let desiredHue = 0;
  if (skin.hue < lo || skin.hue > hi) {
    const toLo = signedHueDelta(skin.hue, lo);
    const toHi = signedHueDelta(skin.hue, hi);
    desiredHue = Math.abs(toLo) <= Math.abs(toHi) ? toLo : toHi;
  }
  let desiredChroma = 0;
  if (skin.nearest && Math.abs(skin.nearest.chroma - skin.chroma) > 0.06) {
    desiredChroma = skin.nearest.chroma - skin.chroma;
  }
  const ops = [];
  if (Math.abs(desiredHue) > 0.5) {
    const delta = Math.round(clamp(-desiredHue / HUE_GAIN_PER_UNIT, -30, 30));
    if (Math.abs(delta) >= 1) ops.push({ control: 'mixer.red.hue', delta });
  }
  if (Math.abs(desiredChroma) > 0.008) {
    const delta = Math.round(clamp(desiredChroma / CHROMA_GAIN_PER_UNIT, -25, 25));
    if (Math.abs(delta) >= 1) ops.push({ control: 'mixer.red.sat', delta });
  }
  return {
    available: true,
    withinTolerance: ops.length === 0,
    desiredDelta: { luma: 0, hue: round(desiredHue, 1), chroma: round(desiredChroma, 3) },
    ops,
  };
}

/** Classify what the current skin reading says needs attention (for workflow reporting, not a verdict on the person). */
export function classifySkinProblem(skin) {
  if (!skin || skin.status !== 'ok') {
    const reason = skin?.reason ?? 'no_skin_measurement';
    if (reason === 'overexposed' || reason === 'clipped_white' || reason === 'clipped') return { kind: 'overexposed', reason };
    if (reason === 'underexposed' || reason === 'clipped_black') return { kind: 'underexposed', reason };
    return { kind: 'unavailable', reason };
  }
  const problems = [];
  if (skin.hueInPlausibleRange === false) problems.push('hue-cast');
  if (skin.score < 60) problems.push('score-low');
  else if (skin.score < 80) problems.push('score-moderate');
  if (skin.luma < 80) problems.push('dark');
  if (skin.luma > 236) problems.push('bright');
  return { kind: problems[0] ?? 'natural', problems, reason: null };
}

export const WORKFLOW_STAGE_IDS = ['measure', 'whiteBalance', 'exposure', 'skinTone', 'look', 'texture', 'summary'];

/**
 * Pure plan of the portrait workflow: which stages run and why others are skipped.
 * options: { correctWhiteBalance?, correctExposure?, correctSkinTone?, lookId?, softenSkin? }
 */
export function planPortraitWorkflow({ hasFace = false, options = {} } = {}) {
  const steps = [];
  steps.push({ id: 'measure', label: '只读测量肤色与整图曝光', run: true });
  if (hasFace) {
    const wb = options.correctWhiteBalance !== false;
    steps.push({ id: 'whiteBalance', label: '白平衡（以肤色色相与整体色偏为依据）', run: wb, mode: 'skin-aware', ...(wb ? {} : { skipReason: 'disabled' }) });
    const ex = options.correctExposure !== false;
    steps.push({ id: 'exposure', label: '曝光与高光/阴影（过曝先恢复高光）', run: ex, mode: 'skin-and-clipping', ...(ex ? {} : { skipReason: 'disabled' }) });
    const st = options.correctSkinTone !== false;
    steps.push({ id: 'skinTone', label: '色彩混合器修正肤色到自然范围', run: st, mode: 'mixer-red', ...(st ? {} : { skipReason: 'disabled' }) });
  } else {
    steps.push({ id: 'whiteBalance', label: '白平衡（仅整体明显色偏时）', run: true, mode: 'overall-cast' });
    steps.push({ id: 'exposure', label: '曝光与高光/阴影（仅整体裁剪）', run: true, mode: 'overall-clipping' });
    steps.push({ id: 'skinTone', label: '色彩混合器修正肤色', run: false, skipReason: 'no-face' });
  }
  if (options.lookId) steps.push({ id: 'look', label: `套用人像风格 ${options.lookId}（开启肤色保护）`, run: true, mode: 'look-with-protect' });
  else steps.push({ id: 'look', label: '套用人像风格', run: false, skipReason: 'no-look-requested' });
  if (options.softenSkin === true) {
    if (hasFace) steps.push({ id: 'texture', label: '轻微柔化皮肤纹理', run: true, mode: 'texture' });
    else steps.push({ id: 'texture', label: '轻微柔化皮肤纹理', run: false, skipReason: 'no-face' });
  } else steps.push({ id: 'texture', label: '轻微柔化皮肤纹理', run: false, skipReason: 'not-requested' });
  steps.push({ id: 'summary', label: '前后对比与读数', run: true });
  return steps;
}

/** Face pixel width in the finished export after cropping and optional resizing. */
export function finalFacePixelWidth({ cropPixel, longEdge = 0 }) {
  if (!cropPixel) return null;
  const longCrop = Math.max(cropPixel.cropWidth, cropPixel.cropHeight);
  const scale = longEdge > 0 ? longEdge / longCrop : 1;
  return Math.round(cropPixel.faceWidth * scale);
}

export function portraitWarnings({ facePixelWidth, cropContainsFace = true, cropWarnings = [] } = {}) {
  const warnings = [...(cropWarnings ?? [])];
  if (!cropContainsFace) warnings.push('裁剪框没有完整包含人脸，请调整比例或确认构图。');
  if (typeof facePixelWidth === 'number' && facePixelWidth < 200) {
    warnings.push(`脸部偏小，可能不适合放大查看（成品中人脸宽约 ${facePixelWidth} 像素，建议至少 200 像素）。`);
  }
  return warnings;
}

/** Automatic blemish detection needs a reasonably large face; a 96 px wide face returned no candidates in research. */
export function faceTooSmallForBlemishes(rect, imageWidth, minWidth = 160) {
  if (!rect || !(imageWidth > 0)) return false;
  return (rect.x1 - rect.x0) * imageWidth < minWidth;
}
