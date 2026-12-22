import crypto from 'node:crypto';

function normalize(value) {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return null;
      return Object.is(value, -0) ? 0 : value;
    }
    if (typeof value === 'undefined') return undefined;
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => normalize(item));
  const out = {};
  for (const key of Object.keys(value).sort()) {
    const v = normalize(value[key]);
    if (v !== undefined) out[key] = v;
  }
  return out;
}

export function canonicalize(value) {
  return JSON.stringify(normalize(value));
}

export function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

/** Content fingerprint of a photo's editable state, bound to photo identity, develop settings, process and history. */
export function revisionOf(photo) {
  if (!photo || typeof photo !== 'object' || typeof photo.id !== 'number') {
    throw new TypeError('revisionOf requires a photo.inspect result');
  }
  const payload = {
    photoId: photo.id,
    develop: photo.develop ?? null,
    process: photo.develop?.process ?? null,
    history: photo.history ?? null,
    edited: photo.edited ?? null,
  };
  return 'sha256:' + sha256Hex(canonicalize(payload));
}
