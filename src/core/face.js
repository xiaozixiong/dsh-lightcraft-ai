import { GradeError } from './errors.js';

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const round = (x, d) => { const f = 10 ** d; return Math.round(x * f) / f; };

/** Normalize and validate a face rectangle {x0,y0,x1,y1} or [x0,y0,x1,y1] in normalized frame coordinates. */
export function normalizeRect(rect) {
  let r;
  if (Array.isArray(rect) && rect.length === 4) r = { x0: rect[0], y0: rect[1], x1: rect[2], y1: rect[3] };
  else if (rect && typeof rect === 'object') r = { x0: rect.x0, y0: rect.y0, x1: rect.x1, y1: rect.y1 };
  else throw new GradeError('TYPE_INVALID', 'rect must be {x0,y0,x1,y1} or [x0,y0,x1,y1]');
  for (const [k, v] of Object.entries(r)) {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new GradeError('TYPE_INVALID', `rect.${k} must be a finite number`);
  }
  if (r.x0 < 0 || r.y0 < 0 || r.x1 > 1 || r.y1 > 1) {
    throw new GradeError('VALUE_OUT_OF_RANGE', 'rect coordinates must be normalized to [0,1]', { details: { rect: r } });
  }
  if (r.x1 - r.x0 < 0.01 || r.y1 - r.y0 < 0.01) {
    throw new GradeError('VALUE_OUT_OF_RANGE', 'rect must span at least 1% of the frame in each direction', { details: { rect: r } });
  }
  return { x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1 };
}

/** Validate and clamp a face returned by LightCraft faces.detect. */
export function normalizeDetectedFace(raw, detector = 'YuNet 2023mar') {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw.rect;
  if (!r || typeof r !== 'object') return null;
  const nums = [r.x0, r.y0, r.x1, r.y1];
  if (!nums.every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
  const x0 = clamp(r.x0, 0, 1);
  const y0 = clamp(r.y0, 0, 1);
  const x1 = clamp(r.x1, 0, 1);
  const y1 = clamp(r.y1, 0, 1);
  if (x1 - x0 < 0.005 || y1 - y0 < 0.005) return null;
  let landmarks = null;
  if (Array.isArray(raw.landmarks) && raw.landmarks.length === 5) {
    const pts = raw.landmarks.map((p) => (Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]) ? [p[0], p[1]] : null));
    if (pts.every(Boolean)) landmarks = pts;
  }
  return {
    rect: { x0, y0, x1, y1 },
    score: typeof raw.score === 'number' && Number.isFinite(raw.score) ? round(raw.score, 4) : null,
    landmarks,
    detector: detector ?? null,
  };
}

export function manualFace(rect) {
  return { rect: normalizeRect(rect), score: null, landmarks: null, detector: null };
}

export function hasLandmarks(face) {
  return Array.isArray(face?.landmarks) && face.landmarks.length === 5;
}

/**
 * Skin sample points for one face. With YuNet landmarks: forehead above the eye midpoint and both cheeks at the midpoint
 * between each eye centre and the mouth corner on the same side (no outward offset; an outward offset landed in hair
 * during research). Without landmarks (manual rectangle) the points are estimated from the box.
 */
export function deriveSamplePoints(face) {
  const r = normalizeRect(face.rect);
  const w = r.x1 - r.x0;
  const h = r.y1 - r.y0;
  let points;
  let method;
  if (hasLandmarks(face)) {
    const [L, R, N, ML, MR] = face.landmarks;
    const eyeSpan = Math.abs(R[0] - L[0]);
    points = [
      { x: (L[0] + R[0]) / 2, y: L[1] - eyeSpan * 0.45, label: 'forehead' },
      { x: (L[0] + ML[0]) / 2, y: (L[1] + ML[1]) / 2, label: 'cheekLeft' },
      { x: (R[0] + MR[0]) / 2, y: (R[1] + MR[1]) / 2, label: 'cheekRight' },
    ];
    method = 'landmarks';
  } else {
    points = [
      { x: (r.x0 + r.x1) / 2, y: r.y0 + h * 0.25, label: 'forehead' },
      { x: r.x0 + w * 0.3, y: r.y0 + h * 0.62, label: 'cheekLeft' },
      { x: r.x0 + w * 0.7, y: r.y0 + h * 0.62, label: 'cheekRight' },
    ];
    method = 'rect-estimate';
  }
  const inside = (p) => p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1;
  const clamped = points.map((p) => ({
    ...p,
    x: round(clamp(p.x, r.x0 + w * 0.06, r.x1 - w * 0.06), 4),
    y: round(clamp(p.y, r.y0 + h * 0.06, r.y1 - h * 0.06), 4),
  }));
  return clamped.map((p, i) => ({ ...p, withinRect: inside(points[i]) }));
}

/** Eye centres and red-eye circle radius (fraction of the long edge) derived from face landmarks. */
export function eyeTargetsFromFace(face, imageWidth, imageHeight) {
  if (!hasLandmarks(face)) return null;
  if (!(imageWidth > 0) || !(imageHeight > 0)) return null;
  const [L, R] = face.landmarks;
  const eyeDistPx = Math.hypot((R[0] - L[0]) * imageWidth, (R[1] - L[1]) * imageHeight);
  const longEdge = Math.max(imageWidth, imageHeight);
  const radius = round(clamp((eyeDistPx * 0.13) / longEdge, 0.004, 0.2), 4);
  return [
    { label: 'leftEye', center: [round(L[0], 4), round(L[1], 4)], rx: radius, ry: radius },
    { label: 'rightEye', center: [round(R[0], 4), round(R[1], 4)], rx: radius, ry: radius },
  ];
}

export function facePixelWidth(rect, imageWidth) {
  return (rect.x1 - rect.x0) * imageWidth;
}

export function faceNeedsUpscale(rect, previewWidth, minWidth = 120) {
  return facePixelWidth(rect, previewWidth) < minWidth;
}

/** Half-size of the square patch used around each sample point, derived from the eye distance in preview pixels. */
export function computePatchRadius(face, previewWidth, previewHeight) {
  if (hasLandmarks(face)) {
    const [L, R] = face.landmarks;
    const eyeDistPx = Math.hypot((R[0] - L[0]) * previewWidth, (R[1] - L[1]) * previewHeight);
    return Math.max(2, Math.round(eyeDistPx * 0.025));
  }
  const w = (face.rect.x1 - face.rect.x0) * previewWidth;
  const h = (face.rect.y1 - face.rect.y0) * previewHeight;
  return Math.max(2, Math.round(Math.min(w, h) * 0.03));
}

function mapPointToCrop(p, crop) {
  let x = p[0];
  let y = p[1];
  if (crop?.flip_h) x = 1 - x;
  if (crop?.flip_v) y = 1 - y;
  const r = crop?.geometry?.rect ?? { x0: 0, y0: 0, x1: 1, y1: 1 };
  const w = r.x1 - r.x0;
  const h = r.y1 - r.y0;
  return [(x - r.x0) / w, (y - r.y0) / h];
}

/**
 * Map a face (upright-frame coordinates from faces.detect or a manual rectangle) into the cropped preview frame.
 * Axis-aligned crops and flips are mapped directly; a non-zero straightening angle is not mapped (unverified) and the
 * caller must ask for explicit preview coordinates instead.
 */
export function mapFaceToPreview(face, crop) {
  const angle = crop?.geometry?.angle ?? 0;
  if (typeof angle === 'number' && Math.abs(angle) > 1e-6) {
    return { mapped: false, reason: 'crop-rotated', face: null };
  }
  const r = normalizeRect(face.rect);
  const corners = [
    mapPointToCrop([r.x0, r.y0], crop),
    mapPointToCrop([r.x1, r.y0], crop),
    mapPointToCrop([r.x0, r.y1], crop),
    mapPointToCrop([r.x1, r.y1], crop),
  ];
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  const rect = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
  const inside = rect.x1 > 0 && rect.y1 > 0 && rect.x0 < 1 && rect.y0 < 1;
  if (!inside) return { mapped: false, reason: 'face-outside-crop', face: null };
  const clamped = { x0: clamp(rect.x0, 0, 1), y0: clamp(rect.y0, 0, 1), x1: clamp(rect.x1, 0, 1), y1: clamp(rect.y1, 0, 1) };
  const landmarks = hasLandmarks(face) ? face.landmarks.map((p) => mapPointToCrop(p, crop)) : null;
  return {
    mapped: true,
    reason: null,
    clippedByCrop: clamped.x0 !== rect.x0 || clamped.y0 !== rect.y0 || clamped.x1 !== rect.x1 || clamped.y1 !== rect.y1,
    face: { rect: clamped, landmarks, score: face.score ?? null, detector: face.detector ?? null },
  };
}

/** Estimate the preview pixel size for a crop at a given max side, and pick the smallest side giving minFaceWidth. */
export function planPreviewSide({ face, crop, photoWidth, photoHeight, startSide = 1024, minFaceWidth = 120, maxSide = 4096 }) {
  const geo = crop?.geometry?.rect ?? { x0: 0, y0: 0, x1: 1, y1: 1 };
  const cropW = Math.max(1, (geo.x1 - geo.x0) * photoWidth);
  const cropH = Math.max(1, (geo.y1 - geo.y0) * photoHeight);
  const longCrop = Math.max(cropW, cropH);
  const faceW = Math.max(0, (face.rect.x1 - face.rect.x0) * cropW);
  const previewWAt = (side) => {
    const scale = Math.min(1, side / longCrop);
    return cropW * scale;
  };
  let side = Math.max(64, Math.min(maxSide, Math.round(startSide)));
  const attempts = [];
  for (const candidate of [side, 2048, 4096]) {
    if (candidate < side || candidate > maxSide) continue;
    side = candidate;
    const pw = previewWAt(side);
    attempts.push({ side, facePixelWidth: round(faceW * (pw / cropW), 1) });
    if (faceW * (pw / cropW) >= minFaceWidth || pw >= cropW - 0.5) break;
  }
  return { side, facePixelWidth: attempts[attempts.length - 1].facePixelWidth, attempts };
}

export function validateAspect(aspect) {
  let w;
  let h;
  if (Array.isArray(aspect) && aspect.length === 2) [w, h] = aspect;
  else if (typeof aspect === 'string') {
    const m = aspect.trim().match(/^(\d+(?:\.\d+)?)\s*[:xX/]\s*(\d+(?:\.\d+)?)$/);
    if (m) [w, h] = [Number(m[1]), Number(m[2])];
  }
  if (!(typeof w === 'number' && Number.isFinite(w) && w > 0 && typeof h === 'number' && Number.isFinite(h) && h > 0)) {
    throw new GradeError('TYPE_INVALID', 'aspect must be [w,h] or a string like "4:5"');
  }
  const ratio = w / h;
  if (ratio < 0.2 || ratio > 5) throw new GradeError('VALUE_OUT_OF_RANGE', 'aspect ratio must be between 1:5 and 5:1');
  return [w, h];
}

export function applyOrientation([w, h], orientation, imageWidth, imageHeight) {
  if (orientation === 'auto') {
    const wantPortrait = imageHeight >= imageWidth;
    if (wantPortrait && w > h) return [h, w];
    if (!wantPortrait && h > w) return [h, w];
    return [w, h];
  }
  if (orientation === 'portrait') return w > h ? [h, w] : [w, h];
  if (orientation === 'landscape') return h > w ? [h, w] : [w, h];
  if (orientation === 'given' || orientation === undefined) return [w, h];
  throw new GradeError('TYPE_INVALID', 'orientation must be "auto", "portrait", "landscape" or "given"');
}

/**
 * Suggest a crop rectangle of the requested aspect around a face. The face centre is placed at about one third from the
 * top when the frame allows; tight frames relax that toward 46% so the whole face stays inside with a margin.
 */
export function suggestCrop(rect, aspect, { width, height, orientation = 'auto' } = {}) {
  const r = normalizeRect(rect);
  if (!(width > 0) || !(height > 0)) throw new GradeError('TYPE_INVALID', 'image width and height are required');
  const rawAspect = validateAspect(aspect);
  const [aw, ah] = applyOrientation(rawAspect, orientation, width, height);
  const a = aw / ah;
  const fx0 = r.x0 * width;
  const fx1 = r.x1 * width;
  const fy0 = r.y0 * height;
  const fy1 = r.y1 * height;
  const fw = fx1 - fx0;
  const fh = fy1 - fy0;
  const faceCx = (fx0 + fx1) / 2;
  const faceCy = (fy0 + fy1) / 2;
  const maxH = Math.min(height, width / a);
  let H = Math.min(fh * 3.0, maxH);
  H = Math.max(H, Math.min(fh * 1.05, maxH));
  const W = a * H;
  const margin = Math.min(68, fh * 0.12);
  const neededRatio = (faceCy - (fy0 - margin)) / H;
  const centerYRatioTarget = clamp(Math.max(1 / 3, neededRatio), 1 / 3, 0.5);
  let top = faceCy - centerYRatioTarget * H;
  top = clamp(top, 0, height - H);
  let left = faceCx - W / 2;
  left = clamp(left, 0, width - W);
  const crop = { x0: left / width, y0: top / height, x1: (left + W) / width, y1: (top + H) / height };
  const eps = 0.5;
  const containsFace = fx0 >= left - eps && fx1 <= left + W + eps && fy0 >= top - eps && fy1 <= top + H + eps;
  const warnings = [];
  if (!containsFace) warnings.push('The face does not fit completely inside this aspect ratio at the requested crop; consider a taller aspect or a wider crop.');
  const centerYRatio = (faceCy - top) / H;
  const centerXRatio = (faceCx - left) / W;
  return {
    rect: [round(crop.x0, 6), round(crop.y0, 6), round(crop.x1, 6), round(crop.y1, 6)],
    aspect: [aw, ah],
    requestedAspect: rawAspect,
    orientation,
    pixel: { cropWidth: Math.round(W), cropHeight: Math.round(H), cropLeft: Math.round(left), cropTop: Math.round(top), faceWidth: Math.round(fw), faceHeight: Math.round(fh) },
    faceCenterYRatio: round(centerYRatio, 3),
    faceCenterXRatio: round(centerXRatio, 3),
    containsFace,
    warnings,
  };
}
