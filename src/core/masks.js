import { GradeError } from './errors.js';

export const MASK_KINDS = ['radial', 'linear', 'luminanceRange', 'colorRange'];

export const MASK_ADJUST_RANGES = Object.freeze({
  exposure: { min: -4, max: 4 },
  contrast: { min: -100, max: 100 },
  highlights: { min: -100, max: 100 },
  shadows: { min: -100, max: 100 },
  whites: { min: -100, max: 100 },
  blacks: { min: -100, max: 100 },
  temp: { min: -100, max: 100 },
  tint: { min: -100, max: 100 },
  texture: { min: -100, max: 100 },
  clarity: { min: -100, max: 100 },
  dehaze: { min: -100, max: 100 },
  hue: { min: -100, max: 100 },
  saturation: { min: -100, max: 100 },
  sharpness: { min: -100, max: 100 },
  noise: { min: -100, max: 100 },
  moire: { min: -100, max: 100 },
  defringe: { min: -100, max: 100 },
  color_hue: { min: 0, max: 360 },
  color_sat: { min: 0, max: 100 },
  amount: { min: 0, max: 200 },
});

function needNumber(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new GradeError('TYPE_INVALID', `${name} must be a finite number`);
  return value;
}

function needRange(value, name, min, max) {
  needNumber(value, name);
  if (value < min || value > max) {
    throw new GradeError('VALUE_OUT_OF_RANGE', `${name}: ${value} is outside [${min}, ${max}]`, { details: { field: name, value, min, max } });
  }
  return value;
}

export function maskPoint(value, name) {
  let x;
  let y;
  if (Array.isArray(value) && value.length === 2) [x, y] = value;
  else if (value && typeof value === 'object') ({ x, y } = value);
  else throw new GradeError('TYPE_INVALID', `${name} must be [x,y]`);
  needRange(x, `${name}[0]`, 0, 1);
  needRange(y, `${name}[1]`, 0, 1);
  return [x, y];
}

const ALLOWED_SPEC_KEYS = {
  radial: ['name', 'center', 'rx', 'ry', 'angle', 'feather'],
  linear: ['name', 'start', 'end', 'feather'],
  luminanceRange: ['name', 'lo', 'hi', 'loFeather', 'hiFeather'],
  colorRange: ['name', 'samples'],
};

/** Validate a mask shape spec and return the params passed to LightCraft mask.add plus colorRange sample points. */
export function validateMaskSpec(kind, spec = {}) {
  if (!MASK_KINDS.includes(kind)) {
    throw new GradeError('TYPE_INVALID', `unsupported mask kind "${kind}"`, { remediation: `Supported kinds: ${MASK_KINDS.join(', ')}` });
  }
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new GradeError('TYPE_INVALID', 'mask parameters must be an object');
  const extra = Object.keys(spec).filter((k) => !ALLOWED_SPEC_KEYS[kind].includes(k));
  if (extra.length) {
    throw new GradeError('TYPE_INVALID', `mask kind ${kind} does not accept: ${extra.join(', ')}`, { remediation: `Allowed fields for ${kind}: ${ALLOWED_SPEC_KEYS[kind].join(', ')}` });
  }
  const name = typeof spec.name === 'string' && spec.name.trim() ? spec.name.trim().slice(0, 80) : undefined;
  const base = name ? { name } : {};
  if (kind === 'radial') {
    const center = maskPoint(spec.center, 'center');
    const rx = needRange(spec.rx, 'rx', 0.001, 1);
    const ry = needRange(spec.ry, 'ry', 0.001, 1);
    const angle = spec.angle === undefined ? 0 : needRange(spec.angle, 'angle', -180, 180);
    const feather = spec.feather === undefined ? 50 : needRange(spec.feather, 'feather', 0, 100);
    return { addParams: { ...base, kind: 'radial', center, rx, ry, angle, feather } };
  }
  if (kind === 'linear') {
    const start = maskPoint(spec.start, 'start');
    const end = maskPoint(spec.end, 'end');
    if (start[0] === end[0] && start[1] === end[1]) throw new GradeError('TYPE_INVALID', 'linear mask start and end must differ');
    const feather = spec.feather === undefined ? 50 : needRange(spec.feather, 'feather', 0, 100);
    return { addParams: { ...base, kind: 'linear', start, end, feather } };
  }
  if (kind === 'luminanceRange') {
    const lo = needRange(spec.lo, 'lo', 0, 1);
    const hi = needRange(spec.hi, 'hi', 0, 1);
    if (!(lo < hi)) throw new GradeError('VALUE_OUT_OF_RANGE', 'lo must be smaller than hi', { details: { lo, hi } });
    const loFeather = spec.loFeather === undefined ? 0.1 : needRange(spec.loFeather, 'loFeather', 0, 1);
    const hiFeather = spec.hiFeather === undefined ? 0.1 : needRange(spec.hiFeather, 'hiFeather', 0, 1);
    return { addParams: { ...base, kind: 'luminanceRange', lo, hi, loFeather, hiFeather } };
  }
  // colorRange: LightCraft stores colour samples on the mask, so the adapter adds the mask and then samples each point.
  if (!Array.isArray(spec.samples) || spec.samples.length === 0) {
    throw new GradeError('TYPE_INVALID', 'colorRange mask needs samples: [[x,y], ...] with 1..5 normalized points');
  }
  if (spec.samples.length > 5) throw new GradeError('VALUE_OUT_OF_RANGE', 'colorRange accepts at most 5 sample points');
  const samples = spec.samples.map((p, i) => maskPoint(p, `samples[${i}]`));
  return { addParams: { ...base, kind: 'colorRange' }, samples };
}

/** Validate mask adjustment values against the ranges measured on LightCraft v0.23.0 (the engine silently clamps). */
export function validateMaskAdjust(values) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new GradeError('TYPE_INVALID', 'values must be an object of mask adjustments');
  const keys = Object.keys(values);
  if (!keys.length) throw new GradeError('TYPE_INVALID', 'values needs at least one adjustment');
  const out = {};
  for (const k of keys) {
    const range = MASK_ADJUST_RANGES[k];
    if (!range) throw new GradeError('UNKNOWN_CONTROL', `unknown mask adjustment "${k}"`, { remediation: `Allowed: ${Object.keys(MASK_ADJUST_RANGES).join(', ')}` });
    const v = values[k];
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new GradeError('NON_FINITE_NUMBER', `values.${k} must be a finite number`);
    if (v < range.min || v > range.max) {
      throw new GradeError('VALUE_OUT_OF_RANGE', `mask adjustment ${k}: ${v} is outside [${range.min}, ${range.max}]`, { remediation: 'Values are rejected rather than clamped by the plugin.', details: { key: k, value: v, min: range.min, max: range.max } });
    }
    out[k] = v;
  }
  return out;
}
