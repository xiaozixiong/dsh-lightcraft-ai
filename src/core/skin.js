import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { hueDistance } from './skin-sampler.js';

const SKIN_TONES_PATH = fileURLToPath(new URL('../../resources/skin-tones.json', import.meta.url));
const round = (x, d) => { const f = 10 ** d; return Math.round(x * f) / f; };

let _lib;
export function loadSkinToneLibrary() {
  if (!_lib) _lib = JSON.parse(fs.readFileSync(SKIN_TONES_PATH, 'utf8'));
  return _lib;
}

export function bandForScore(score, lib = loadSkinToneLibrary()) {
  for (const b of lib.scoring.bands) if (score >= b.min) return b;
  return lib.scoring.bands[lib.scoring.bands.length - 1];
}

/** Circular distance from hue to the nearest edge of a non-wrapping range [lo, hi] in degrees. */
export function hueRangeDeviation(hue, range) {
  const [lo, hi] = range;
  if (hue >= lo && hue <= hi) return 0;
  return Math.min(hueDistance(hue, lo), hueDistance(hue, hi));
}

/**
 * Naturalness score (0..100) for a skin reading from the sampler. Closeness to the Monk Skin Tone swatches is judged
 * by luma + chroma (weighted, with generous tolerances for lighting); hue contributes through a plausible skin-hue band.
 * Returns status 'unavailable' with a reason when the sampler could not produce a reliable reading.
 */
export function computeSkinTone(skin) {
  const lib = loadSkinToneLibrary();
  if (!skin || skin.status !== 'ok') {
    const reason = skin?.reason ?? 'no_skin_measurement';
    return {
      status: 'unavailable',
      reason,
      score: null,
      band: null,
      bandLabel: null,
      luma: null,
      hue: null,
      chroma: null,
      note: skinToneUnavailableNote(reason),
    };
  }
  const s = lib.scoring;
  let best = null;
  for (const sw of lib.swatches) {
    const dl = (skin.luma - sw.luma) / s.lumaTolerance;
    const dc = (skin.chroma - sw.chroma) / s.chromaTolerance;
    const d2 = (s.lumaWeight * dl) ** 2 + (s.chromaWeight * dc) ** 2;
    if (!best || d2 < best.d2) best = { sw, d2 };
  }
  const hueDeviation = hueRangeDeviation(skin.hue, s.plausibleHueRange);
  const dh = hueDeviation / s.hueTolerance;
  const d2 = best.d2 + (s.hueWeight * dh) ** 2;
  const score = Math.max(0, Math.min(100, Math.round(100 * Math.exp(-s.curve * d2))));
  const band = bandForScore(score, lib);
  return {
    status: 'ok',
    score,
    band: band.id,
    bandLabel: band.label,
    luma: skin.luma,
    hue: skin.hue,
    chroma: skin.chroma,
    spread: skin.spread ?? null,
    validCount: skin.validCount ?? null,
    nearest: { id: best.sw.id, hex: best.sw.hex, luma: best.sw.luma, chroma: best.sw.chroma },
    hueInPlausibleRange: hueDeviation === 0,
    hueDeviationDegrees: round(hueDeviation, 1),
    distance: round(Math.sqrt(d2), 4),
    source: lib.source.name,
    note: 'Soft reference only: common skin tones vary widely across complexions and lighting. Judge with the user; the score describes distance from a broad common range, not beauty or correctness.',
  };
}

export function skinToneUnavailableNote(reason) {
  switch (reason) {
    case 'overexposed': return 'Overexposed: sampled skin pixels are clipped to pure white, so skin tone cannot be judged. Recover highlights or lower exposure and measure again.';
    case 'underexposed': return 'Underexposed: sampled skin pixels are clipped to pure black, so skin tone cannot be judged.';
    case 'clipped_white': return 'Not enough unclipped sample points (some points are clipped white); skin tone cannot be judged.';
    case 'clipped_black': return 'Not enough unclipped sample points (some points are clipped black); skin tone cannot be judged.';
    case 'insufficient_points': return 'Fewer than 2 valid sample points; skin tone cannot be judged.';
    case 'outliers_removed': return 'Too many sample points were outliers after consistency filtering; skin tone cannot be judged.';
    case 'no_face': return 'No face is known for this photo: call grade_face_detect, grade_face_set with a face rectangle, or pass explicit points to grade_skin_measure.';
    case 'no-faces-detected': return 'No face was detected: call grade_face_set with the face rectangle, or pass explicit points to grade_skin_measure.';
    case 'face-model-missing': return 'The YuNet face detector model is not installed: call grade_face_set with a face rectangle, or pass explicit points to grade_skin_measure.';
    case 'crop-rotated': return 'The crop is rotated, so face landmarks cannot be mapped to the preview: pass explicit preview-frame points to grade_skin_measure.';
    case 'face-outside-crop': return 'The face is outside the current crop: adjust the crop, or pass explicit preview-frame points to grade_skin_measure.';
    case 'no_valid_points': return 'No valid sample points: every sampled patch was clipped. Adjust exposure or choose other points.';
    case 'clipped': return 'Some sample points were clipped and fewer than 2 valid points remain; skin tone cannot be judged.';
    case 'no_skin_measurement': return 'No skin measurement was provided.';
    default: return `Skin tone cannot be judged (${reason}).`;
  }
}
