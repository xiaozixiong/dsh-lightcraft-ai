import { GradeError } from './errors.js';

const round = (x, d) => { const f = 10 ** d; return Math.round(x * f) / f; };

/** HSV hue in degrees, Rec.709 luma (0..255) and (max-min)/255 chroma for one sRGB triple. */
export function srgbStats(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let hue = 0;
  if (delta > 0) {
    if (max === r) hue = ((g - b) / delta) % 6;
    else if (max === g) hue = (b - r) / delta + 2;
    else hue = (r - g) / delta + 4;
    hue *= 60;
    if (hue < 0) hue += 360;
  }
  return { luma: 0.2126 * r + 0.7152 * g + 0.0722 * b, hue, chroma: delta / 255 };
}

export function hueDistance(a, b) {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/** Signed shortest rotation from a to b in degrees, result in (-180, 180]. */
export function signedHueDelta(from, to) {
  let d = (to - from) % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

export function median(values) {
  if (!values.length) return null;
  const s = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function medianHue(hues) {
  if (!hues.length) return null;
  const ref = circularMean(hues);
  const unwrapped = hues.map((h) => ref + signedHueDelta(ref, h));
  const med = median(unwrapped);
  return ((med % 360) + 360) % 360;
}

function circularMean(hues) {
  let x = 0;
  let y = 0;
  for (const h of hues) {
    const r = (h * Math.PI) / 180;
    x += Math.cos(r);
    y += Math.sin(r);
  }
  if (Math.abs(x) < 1e-12 && Math.abs(y) < 1e-12) return hues[0];
  const deg = (Math.atan2(y, x) * 180) / Math.PI;
  return ((deg % 360) + 360) % 360;
}

/** Accept [{x,y,label?}] or [[x,y]]; rejects empty input and out-of-frame coordinates. */
export function normalizePoints(points) {
  if (!Array.isArray(points) || points.length === 0) {
    throw new GradeError('TYPE_INVALID', 'at least one sample point is required');
  }
  if (points.length > 32) throw new GradeError('TYPE_INVALID', 'at most 32 sample points per call');
  return points.map((p, i) => {
    let x;
    let y;
    let label;
    if (Array.isArray(p)) {
      if (p.length !== 2) throw new GradeError('TYPE_INVALID', `points[${i}] must be [x,y] or {x,y,label?}`);
      [x, y] = p;
    } else if (p && typeof p === 'object') {
      ({ x, y, label } = p);
    } else {
      throw new GradeError('TYPE_INVALID', `points[${i}] must be [x,y] or {x,y,label?}`);
    }
    if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
      throw new GradeError('TYPE_INVALID', `points[${i}] coordinates must be finite numbers`);
    }
    if (x < 0 || x > 1 || y < 0 || y > 1) {
      throw new GradeError('POINT_OUT_OF_BOUNDS', `points[${i}] (${x}, ${y}) is outside the normalized frame [0,1]`, {
        remediation: 'Coordinates are normalized (0..1) in the preview frame: x right, y down. Top-left is (0,0).',
      });
    }
    if (label !== undefined && typeof label !== 'string') throw new GradeError('TYPE_INVALID', `points[${i}].label must be a string`);
    return { x, y, label: label && label.trim() ? label.trim().slice(0, 40) : `point-${i + 1}` };
  });
}

/** Median RGB over a square pixel patch around a normalized point, plus clipping diagnostics. */
export function samplePatch(image, point, radius = 2) {
  const { width, height, channels, data } = image;
  if (!Number.isInteger(width) || !Number.isInteger(height) || !(width > 0 && height > 0) || !(channels === 3 || channels === 4) || !Buffer.isBuffer(data)) {
    throw new GradeError('TYPE_INVALID', 'decoded image required ({width,height,channels,data})');
  }
  const rad = Math.max(0, Math.min(20, Math.round(Number.isFinite(radius) ? radius : 2)));
  const cx = Math.min(width - 1, Math.max(0, Math.floor(point.x * width)));
  const cy = Math.min(height - 1, Math.max(0, Math.floor(point.y * height)));
  const rs = [];
  const gs = [];
  const bs = [];
  let white = 0;
  let black = 0;
  for (let dy = -rad; dy <= rad; dy++) {
    const yy = Math.min(height - 1, Math.max(0, cy + dy));
    for (let dx = -rad; dx <= rad; dx++) {
      const xx = Math.min(width - 1, Math.max(0, cx + dx));
      const i = (yy * width + xx) * channels;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      rs.push(r);
      gs.push(g);
      bs.push(b);
      if (r === 255 && g === 255 && b === 255) white++;
      if (r === 0 && g === 0 && b === 0) black++;
    }
  }
  const total = rs.length;
  const R = Math.round(median(rs));
  const G = Math.round(median(gs));
  const B = Math.round(median(bs));
  const stats = srgbStats(R, G, B);
  const clippedWhite = white / total;
  const clippedBlack = black / total;
  let reason = null;
  if (clippedWhite >= 0.6) reason = 'clipped_white';
  else if (clippedBlack >= 0.6) reason = 'clipped_black';
  return {
    label: point.label ?? null,
    x: point.x,
    y: point.y,
    pixel: { x: cx, y: cy },
    radius: rad,
    rgb: [R, G, B],
    luma: round(stats.luma, 1),
    hue: round(stats.hue, 1),
    chroma: round(stats.chroma, 3),
    clippedWhite: round(clippedWhite, 3),
    clippedBlack: round(clippedBlack, 3),
    valid: reason === null,
    ...(reason ? { reason } : {}),
  };
}

/**
 * Combine patch samples into one skin reading. Clipped points are invalid; with 3+ valid points, points far from the
 * median are flagged as outliers and excluded. Fewer than 2 remaining points yields status 'unavailable'.
 */
export function aggregateSamples(samples, { minValid = 2 } = {}) {
  if (!Array.isArray(samples) || samples.length === 0) {
    return { status: 'unavailable', reason: 'no_points', validCount: 0, totalCount: 0, luma: null, hue: null, chroma: null, spread: null, points: [] };
  }
  const points = samples.map((s) => ({ ...s }));
  const base = { totalCount: points.length };
  const clippedWhite = points.filter((p) => p.reason === 'clipped_white' || p.clippedWhite >= 0.6).length;
  const clippedBlack = points.filter((p) => p.reason === 'clipped_black' || p.clippedBlack >= 0.6).length;
  const usable = points.filter((p) => p.valid);
  if (usable.length === 0) {
    let reason = 'no_valid_points';
    if (clippedWhite === points.length) reason = 'overexposed';
    else if (clippedBlack === points.length) reason = 'underexposed';
    else if (clippedWhite > 0 || clippedBlack > 0) reason = 'clipped';
    return { status: 'unavailable', reason, validCount: 0, ...base, luma: null, hue: null, chroma: null, spread: null, points };
  }
  if (usable.length < minValid) {
    return {
      status: 'unavailable',
      reason: clippedWhite > 0 ? 'clipped_white' : clippedBlack > 0 ? 'clipped_black' : 'insufficient_points',
      validCount: usable.length,
      ...base,
      luma: null,
      hue: null,
      chroma: null,
      spread: null,
      points,
    };
  }
  let kept = usable;
  if (usable.length >= 3) {
    const medLuma = median(usable.map((p) => p.luma));
    const medHue = medianHue(usable.map((p) => p.hue));
    const medChroma = median(usable.map((p) => p.chroma));
    kept = usable.filter((p) => {
      const outlier = Math.abs(p.luma - medLuma) > 55 || hueDistance(p.hue, medHue) > 70 || Math.abs(p.chroma - medChroma) > 0.3;
      if (outlier) {
        p.valid = false;
        p.reason = 'outlier';
      }
      return !outlier;
    });
    if (kept.length < minValid) {
      return { status: 'unavailable', reason: 'outliers_removed', validCount: kept.length, ...base, luma: null, hue: null, chroma: null, spread: null, points };
    }
  }
  const lumas = kept.map((p) => p.luma);
  const hues = kept.map((p) => p.hue);
  const chromas = kept.map((p) => p.chroma);
  const luma = median(lumas);
  const hue = medianHue(hues);
  const chroma = median(chromas);
  return {
    status: 'ok',
    validCount: kept.length,
    ...base,
    luma: round(luma, 1),
    hue: round(hue, 1),
    chroma: round(chroma, 3),
    spread: {
      luma: round(Math.max(...lumas) - Math.min(...lumas), 1),
      hue: round(Math.max(...hues.map((h) => hueDistance(h, hue))), 1),
      chroma: round(Math.max(...chromas) - Math.min(...chromas), 3),
    },
    points,
  };
}
