import fs from 'node:fs';
import path from 'node:path';

export const CALIBRATION_SCHEMA = 'dsh-color.calibration/v1';
const MIN_SAMPLES = 2;
const MAX_RELATIVE_VARIANCE = 0.5;

export function emptyCalibration(profile) {
  return { schema: CALIBRATION_SCHEMA, profile, updatedAt: null, entries: {} };
}

/** Fold one observed gain into an entry using a running weighted mean and variance. */
export function mergeGain(entry, gain) {
  if (typeof gain !== 'number' || !Number.isFinite(gain) || Math.abs(gain) < 1e-7) return entry;
  if (!entry || typeof entry.gain !== 'number' || !Number.isFinite(entry.gain)) {
    return { gain, samples: 1, variance: 0 };
  }
  const n = entry.samples;
  if (!Number.isInteger(n) || n < 1) return { gain, samples: 1, variance: 0 };
  const nextGain = (n * entry.gain + gain) / (n + 1);
  const prevVar = Number.isFinite(entry.variance) && entry.variance >= 0 ? entry.variance : 0;
  const mean = entry.gain;
  const variance = ((n - 1) * prevVar + (gain - mean) * (gain - nextGain)) / n;
  return { gain: nextGain, samples: n + 1, variance: Math.max(0, variance) };
}

export function isReliable(entry) {
  if (!entry || typeof entry.gain !== 'number' || !Number.isFinite(entry.gain)) return false;
  if (Math.abs(entry.gain) < 1e-6) return false;
  if (!Number.isInteger(entry.samples) || entry.samples < MIN_SAMPLES) return false;
  const variance = Number.isFinite(entry.variance) ? entry.variance : 0;
  return variance <= MAX_RELATIVE_VARIANCE * Math.abs(entry.gain);
}

/** Map of "control:metric" -> gain, containing only entries reliable enough to steer the first step. */
export function reliableGains(calibration) {
  const out = {};
  for (const [key, entry] of Object.entries(calibration?.entries ?? {})) {
    if (isReliable(entry)) out[key] = entry.gain;
  }
  return out;
}

export function calibrationPath(dir, profile) {
  return path.join(dir, `${String(profile).replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
}

/** A missing or corrupt file degrades to an empty table instead of failing the optimization. */
export function loadCalibration(file, profile) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed?.schema === CALIBRATION_SCHEMA && parsed.entries && typeof parsed.entries === 'object' && !Array.isArray(parsed.entries)) {
      return { schema: CALIBRATION_SCHEMA, profile: parsed.profile ?? profile, updatedAt: parsed.updatedAt ?? null, entries: { ...parsed.entries } };
    }
  } catch {}
  return emptyCalibration(profile);
}

export function saveCalibration(file, calibration) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...calibration, updatedAt: new Date().toISOString() }, null, 2) + '\n');
  fs.renameSync(tmp, file);
}
