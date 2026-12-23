const round6 = (x) => Math.round(x * 1e6) / 1e6;

export const DEFAULT_THRESHOLDS = Object.freeze({
  lumaShadow: 0.02,
  lumaHighlight: 0.98,
});

function histogramStats(countsByValue, total) {
  // countsByValue: ascending value order in [0,1] with equal spacing (levels-1 intervals).
  const levels = countsByValue.length;
  const denom = countsByValue.reduce((a, b) => a + b, 0) || total || 1;
  const valueAt = (i) => (levels <= 1 ? 0 : i / (levels - 1));
  let mean = 0;
  for (let i = 0; i < levels; i++) mean += (countsByValue[i] / denom) * valueAt(i);
  const pick = (q) => {
    const target = q * denom;
    let acc = 0;
    for (let i = 0; i < levels; i++) {
      acc += countsByValue[i];
      if (acc >= target - 1e-9) return valueAt(i);
    }
    return valueAt(levels - 1);
  };
  return { mean, pick };
}

/**
 * Derive deterministic appearance metrics from LightCraft v0.23.0 `photo.waveform` + `photo.vectorscope`.
 *
 * Waveform `counts` is row-major, levels × columns, row 0 at the top (luma 1) and row levels-1 at the
 * bottom (luma 0). Lab histogram is NOT available in v0.23.0 (verified against the shipped command catalog).
 */
export function computeMetrics(waveform, vectorscope, thresholds = {}) {
  if (!waveform || typeof waveform !== 'object') throw new TypeError('waveform result required');
  const levels = waveform.levels;
  const columns = waveform.columns;
  const counts = waveform.counts;
  if (!Number.isInteger(levels) || !Number.isInteger(columns) || !Array.isArray(counts) || counts.length !== levels * columns) {
    throw new TypeError('waveform counts must be a levels × columns matrix');
  }
  const t = { ...DEFAULT_THRESHOLDS, ...thresholds };
  const total = Number.isFinite(waveform.total) && waveform.total > 0 ? waveform.total : counts.reduce((a, b) => a + b, 0);
  if (!(total > 0)) throw new TypeError('waveform total must be positive');

  const rowSums = (matrix) => {
    const rows = new Array(levels).fill(0);
    for (let row = 0; row < levels; row++) {
      let s = 0;
      const base = row * columns;
      for (let col = 0; col < columns; col++) s += matrix[base + col] || 0;
      rows[row] = s;
    }
    return rows;
  };
  // Engine rows are top-down (row 0 = value 1). Reverse to ascending value order for histogramStats.
  const ascending = (topDownRows) => topDownRows.slice().reverse();
  const lumaAsc = ascending(rowSums(counts));
  const luma = histogramStats(lumaAsc, total);
  const denom = lumaAsc.reduce((a, b) => a + b, 0) || total;
  const valueAt = (i) => i / (levels - 1);
  let shadowClip = 0;
  let highlightClip = 0;
  for (let i = 0; i < levels; i++) {
    const v = valueAt(i);
    if (v <= t.lumaShadow + 1e-9) shadowClip += lumaAsc[i] / denom;
    if (v >= t.lumaHighlight - 1e-9) highlightClip += lumaAsc[i] / denom;
  }
  const p5 = luma.pick(0.05);
  const p95 = luma.pick(0.95);
  const median = luma.pick(0.5);

  const channelMean = (channel) => {
    const ch = waveform[channel];
    if (!ch || !Array.isArray(ch.counts) || ch.counts.length !== levels * columns) throw new TypeError(`waveform.${channel}.counts missing`);
    return histogramStats(ascending(rowSums(ch.counts)), total).mean;
  };
  const rMean = channelMean('red');
  const gMean = channelMean('green');
  const bMean = channelMean('blue');
  const clip = (v) => (Number.isFinite(v) ? v / total : null);
  const vscope = vectorscope && typeof vectorscope === 'object' ? vectorscope : {};

  return {
    lumaMean: round6(luma.mean),
    lumaMedian: round6(median),
    lumaP5: round6(p5),
    lumaP95: round6(p95),
    lumaSpread: round6(p95 - p5),
    shadowClip: round6(shadowClip),
    highlightClip: round6(highlightClip),
    clippedWhite: round6(clip(waveform.clippedWhite) ?? 0),
    clippedBlack: round6(clip(waveform.clippedBlack) ?? 0),
    rMean: round6(rMean),
    gMean: round6(gMean),
    bMean: round6(bMean),
    colorCastRB: round6(rMean - bMean),
    colorCastGM: round6(gMean - (rMean + bMean) / 2),
    rClipHigh: round6(clip(waveform.red?.clippedHigh) ?? 0),
    gClipHigh: round6(clip(waveform.green?.clippedHigh) ?? 0),
    bClipHigh: round6(clip(waveform.blue?.clippedHigh) ?? 0),
    rClipLow: round6(clip(waveform.red?.clippedLow) ?? 0),
    gClipLow: round6(clip(waveform.green?.clippedLow) ?? 0),
    bClipLow: round6(clip(waveform.blue?.clippedLow) ?? 0),
    skinShare: Number.isFinite(vscope.skinShare) ? round6(vscope.skinShare) : null,
    vectorscopeReach: Number.isFinite(vscope.reach) ? round6(vscope.reach) : null,
  };
}

export function metricsMeta() {
  return {
    schema: 'dsh-color.metrics/v1',
    source: 'lightcraft v0.23.0 photo.waveform(cells=true) + photo.vectorscope',
    space: 'sRGB-encoded appearance (D65), stored edits applied',
    units: 'luma and channel means are fractions of 1 (0 dark .. 1 bright); colorCastRB = rMean-bMean; colorCastGM = gMean-(rMean+bMean)/2; clips are fractions of pixels',
  };
}

/**
 * Column-band statistics from photo.waveform {cells:true}. The waveform is one-dimensional per column (no vertical
 * information), so a band of columns cannot isolate a face rectangle: it includes everything above and below it.
 * Only the horizontal range [left, right] (normalized 0..1, left < right) is honoured.
 */
export function computeColumnMetrics(waveform, left, right, thresholds = {}) {
  if (!waveform || typeof waveform !== 'object') throw new TypeError('waveform result required');
  if (typeof left !== 'number' || !Number.isFinite(left) || typeof right !== 'number' || !Number.isFinite(right)) {
    throw new TypeError('column band left/right must be finite numbers');
  }
  if (left < 0 || right > 1 || !(left < right)) throw new TypeError('column band must satisfy 0 <= left < right <= 1');
  const levels = waveform.levels;
  const columns = waveform.columns;
  const counts = waveform.counts;
  if (!Number.isInteger(levels) || !Number.isInteger(columns) || !Array.isArray(counts) || counts.length !== levels * columns) {
    throw new TypeError('waveform counts must be a levels × columns matrix');
  }
  const t = { ...DEFAULT_THRESHOLDS, ...thresholds };
  const total = Number.isFinite(waveform.total) && waveform.total > 0 ? waveform.total : counts.reduce((a, b) => a + b, 0);
  if (!(total > 0)) throw new TypeError('waveform total must be positive');
  const start = Math.max(0, Math.min(columns - 1, Math.floor(left * columns)));
  const end = Math.max(start, Math.min(columns - 1, Math.ceil(right * columns) - 1));
  const topDown = new Array(levels).fill(0);
  for (let row = 0; row < levels; row++) {
    let s = 0;
    const base = row * columns;
    for (let col = start; col <= end; col++) s += counts[base + col] || 0;
    topDown[row] = s;
  }
  const bandTotal = topDown.reduce((a, b) => a + b, 0);
  if (!(bandTotal > 0)) throw new TypeError('selected columns contain no pixels');
  const asc = topDown.slice().reverse();
  const stats = histogramStats(asc, bandTotal);
  const valueAt = (i) => i / (levels - 1);
  let shadowClip = 0;
  let highlightClip = 0;
  for (let i = 0; i < levels; i++) {
    const v = valueAt(i);
    if (v <= t.lumaShadow + 1e-9) shadowClip += asc[i] / bandTotal;
    if (v >= t.lumaHighlight - 1e-9) highlightClip += asc[i] / bandTotal;
  }
  const p5 = stats.pick(0.05);
  const p95 = stats.pick(0.95);
  return {
    left,
    right,
    columns: { start, end, count: end - start + 1, total: columns },
    pixels: bandTotal,
    pixelShare: round6(bandTotal / total),
    lumaMean: round6(stats.mean),
    lumaMedian: round6(stats.pick(0.5)),
    lumaP5: round6(p5),
    lumaP95: round6(p95),
    lumaSpread: round6(p95 - p5),
    shadowClip: round6(shadowClip),
    highlightClip: round6(highlightClip),
    note: 'column-band statistics only: the waveform has no vertical axis, so pixels above and below the face inside these columns are included',
  };
}
