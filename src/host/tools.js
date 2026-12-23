import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { GradeError, formatError, assertFiniteNumber } from '../core/errors.js';
import { canonicalize, revisionOf, sha256Hex } from '../core/canonical.js';
import { evaluate, validateTarget, TARGET_KEYS } from '../core/evaluate.js';
import { planNextStep, metricValue } from '../core/optimizer.js';
import { listLooks, getLook, lookTarget, recommendLooks, listDirectorPalettes, scoreLook, loadLookLibrary } from '../core/aesthetics.js';
import { diffControls, validateRecipe, recipeIdFor, recipeSummary, RECIPE_SCHEMA } from '../core/recipe.js';
import { loadCalibration, saveCalibration, calibrationPath, reliableGains, mergeGain, emptyCalibration } from '../core/calibration.js';
import { hasLandmarks, mapFaceToPreview, planPreviewSide, deriveSamplePoints, computePatchRadius, manualFace, suggestCrop, facePixelWidth, eyeTargetsFromFace, validateAspect, applyOrientation } from '../core/face.js';
import { normalizePoints, samplePatch, aggregateSamples, signedHueDelta } from '../core/skin-sampler.js';
import { computeSkinTone, loadSkinToneLibrary, skinToneUnavailableNote } from '../core/skin.js';
import { MASK_KINDS } from '../core/masks.js';
import { resolveExportPreset, SKIN_TOLERANCE, skinDeviation, withinSkinTolerance, skinCorrectionOps, naturalSkinOps, classifySkinProblem, planPortraitWorkflow, finalFacePixelWidth, portraitWarnings, faceTooSmallForBlemishes } from '../core/portrait.js';
import { PLUGIN_VERSION } from '../runtime.js';
import { validateReview, buildReviewInstructions, reviewLogCounts } from '../core/review.js';
import { rollbackTo, summarizeMetrics } from './panel-service.js';

const clampNum = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const EXPORT_FORMATS = ['jpeg', 'jpg', 'png', 'tiff', 'tif', 'webp', 'avif', 'jxl'];
const SPOT_MODE_ENUM = ['remove', 'heal', 'clone', 'fill'];

const S = {
  str: (description, extra = {}) => ({ type: 'string', description, ...extra }),
  num: (description) => ({ type: 'number', description }),
  int: (description) => ({ type: 'integer', description }),
  bool: (description) => ({ type: 'boolean', description }),
  obj: (description, properties = {}, required = [], additionalProperties = true) => ({ type: 'object', description, properties, required, additionalProperties }),
};

function params(properties, required = []) {
  return { type: 'object', properties, required, additionalProperties: false };
}

const OUTPUT_SCHEMA = { type: 'object', additionalProperties: true };

function render(_args, value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return [{ type: 'text', text: text ?? 'null' }];
}

function tool(name, description, parameters, handler) {
  return {
    name,
    description,
    parameters,
    output: { schema: OUTPUT_SCHEMA, render },
    async execute(args, exec) {
      try {
        return await handler(args && typeof args === 'object' ? args : {}, exec);
      } catch (error) {
        throw new Error(formatError(error));
      }
    },
  };
}

function needString(args, key, { optional = false } = {}) {
  const v = args[key];
  if (v === undefined && optional) return undefined;
  if (typeof v !== 'string' || !v.trim()) throw new GradeError('TYPE_INVALID', `${key} must be a non-empty string`);
  return v;
}

function needInt(args, key, { optional = false } = {}) {
  const v = args[key];
  if (v === undefined && optional) return undefined;
  if (!Number.isInteger(v)) throw new GradeError('TYPE_INVALID', `${key} must be an integer`);
  return v;
}

function needObject(args, key, { optional = false } = {}) {
  const v = args[key];
  if (v === undefined && optional) return undefined;
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new GradeError('TYPE_INVALID', `${key} must be an object`);
  return v;
}

function optNumber(args, key) {
  const v = args[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new GradeError('TYPE_INVALID', `${key} must be a finite number`);
  return v;
}

function parseCropRect(value) {
  if (!Array.isArray(value) || value.length !== 4 || !value.every((v) => typeof v === 'number' && Number.isFinite(v))) {
    throw new GradeError('TYPE_INVALID', 'cropRect must be [x0,y0,x1,y1] normalized to [0,1]');
  }
  const [x0, y0, x1, y1] = value;
  if (x0 < 0 || y0 < 0 || x1 > 1 || y1 > 1 || !(x1 > x0) || !(y1 > y0)) {
    throw new GradeError('VALUE_OUT_OF_RANGE', 'cropRect must satisfy 0 <= x0 < x1 <= 1 and 0 <= y0 < y1 <= 1', { details: { cropRect: value } });
  }
  return [x0, y0, x1, y1];
}

export function createTools(runtime) {
  const adapter = () => runtime.ensureAdapter();

  function calibrationFile() {
    return calibrationPath(runtime.dirs.calibration, runtime.config.engineVersion || '0.23.0');
  }

  function writeCalibration(learned) {
    const file = calibrationFile();
    const table = loadCalibration(file, runtime.config.engineVersion || '0.23.0');
    for (const [key, gain] of Object.entries(learned)) table.entries[key] = mergeGain(table.entries[key], gain);
    try {
      saveCalibration(file, table);
    } catch (error) {
      runtime.log({ tool: 'calibration', ok: false, message: String(error.message) });
    }
  }

  function compactSkin(skin) {
    if (!skin) return null;
    return {
      status: skin.status,
      luma: skin.luma ?? null,
      hue: skin.hue ?? null,
      chroma: skin.chroma ?? null,
      score: skin.score ?? null,
      band: skin.band ?? null,
      bandLabel: skin.bandLabel ?? null,
      ...(skin.reason ? { reason: skin.reason } : {}),
    };
  }

  function unavailableSkinReading({ photoId, revision, reason, faceSource = 'none', detectedNow = false }) {
    const tone = computeSkinTone({ status: 'unavailable', reason });
    return {
      photoId,
      revision,
      preview: null,
      face: { source: faceSource, faceIndex: null, detectedNow, mapped: false, clippedByCrop: false, method: null },
      radius: null,
      points: [],
      skin: { ...tone, spread: null, validCount: 0, totalCount: 0 },
      note: tone.note,
    };
  }

  /**
   * Read-only skin sampling: render_preview PNG -> local decode -> patch medians -> aggregate -> naturalness.
   * Face data, sample coordinates and readings stay in memory (session.lastSkin); never written to disk or logs.
   */
  async function readSkin({ a, sess, photoId, expectedRevision, points, faceIndex = 0, autoDetect = false } = {}) {
    const snap = await a.ensurePhoto({ photoId, expectedRevision });
    const photo = snap.photo;
    const crop = photo.develop?.crop ?? null;
    const explicit = points !== undefined && points !== null;
    const normalizedExplicit = explicit ? normalizePoints(points) : null;
    const knownFaces = Array.isArray(sess.faces) ? sess.faces : [];
    let face = null;
    let faceSource = 'none';
    let detectedNow = false;
    if (knownFaces.length) {
      faceSource = sess.faceSource ?? 'session';
      if (!Number.isInteger(faceIndex) || faceIndex < 0 || faceIndex >= knownFaces.length) {
        throw new GradeError('VALUE_OUT_OF_RANGE', `faceIndex ${faceIndex} does not exist; ${knownFaces.length} face(s) are known for this photo`, { remediation: 'Call grade_face_detect or grade_face_set, or omit faceIndex to use the first face.' });
      }
      face = knownFaces[faceIndex];
    } else if (!explicit && autoDetect) {
      if (sess.faceDetectError === 'FACE_MODEL_MISSING') {
        return unavailableSkinReading({ photoId: photo.id, revision: snap.revision, reason: 'face-model-missing' });
      }
      if (sess.faceDetectDone === true) {
        return unavailableSkinReading({ photoId: photo.id, revision: snap.revision, reason: 'no-faces-detected', faceSource: 'detected' });
      }
      try {
        const detected = await a.detectFaces({ photoId: photo.id, expectedRevision: snap.revision });
        sess.faces = detected.faces;
        sess.faceSource = 'detected';
        sess.faceDetectDone = true;
        delete sess.faceDetectError;
        detectedNow = true;
        faceSource = 'detected';
        if (detected.faces.length) face = detected.faces[0];
      } catch (error) {
        if (error instanceof GradeError && error.code === 'FACE_MODEL_MISSING') {
          sess.faceDetectError = 'FACE_MODEL_MISSING';
          return unavailableSkinReading({ photoId: photo.id, revision: snap.revision, reason: 'face-model-missing' });
        }
        throw error;
      }
    }
    const mappedResult = face ? mapFaceToPreview(face, crop) : null;
    const mappedFace = mappedResult?.mapped ? mappedResult.face : null;
    if (!explicit && !face) {
      return unavailableSkinReading({ photoId: photo.id, revision: snap.revision, reason: detectedNow || sess.faceDetectDone === true ? 'no-faces-detected' : 'no_face', faceSource, detectedNow });
    }
    if (!explicit && face && !mappedFace) {
      return unavailableSkinReading({ photoId: photo.id, revision: snap.revision, reason: mappedResult.reason, faceSource, detectedNow });
    }
    let side = 1024;
    let previewPlan = null;
    if (mappedFace) {
      previewPlan = planPreviewSide({ face: mappedFace, crop, photoWidth: photo.width, photoHeight: photo.height, startSide: 1024, minFaceWidth: 120, maxSide: 4096 });
      side = previewPlan.side;
    }
    const pixels = await a.renderPreviewPixels({ photoId: photo.id, expectedRevision: snap.revision, maxSide: side });
    const pointList = explicit ? normalizedExplicit : deriveSamplePoints(mappedFace);
    const method = explicit ? 'explicit' : (hasLandmarks(mappedFace) ? 'landmarks' : 'rect-estimate');
    const radius = mappedFace ? computePatchRadius(mappedFace, pixels.width, pixels.height) : 2;
    const samples = pointList.map((p) => samplePatch(pixels.image, p, radius));
    const aggregate = aggregateSamples(samples);
    const tone = computeSkinTone(aggregate);
    const skin = { ...tone, spread: aggregate.spread ?? null, validCount: aggregate.validCount ?? null, totalCount: aggregate.totalCount ?? samples.length };
    const notes = [];
    if (previewPlan && previewPlan.side > 1024) notes.push(`preview rendered at max side ${previewPlan.side} so the face is at least about 120 px wide`);
    if (explicit && face && !mappedFace) notes.push(`the known face could not be mapped to the preview (${mappedResult.reason}); explicit points were sampled directly in preview-frame coordinates`);
    const reading = {
      photoId: photo.id,
      revision: pixels.revision,
      preview: { width: pixels.width, height: pixels.height, maxSide: pixels.requestedMaxSide, facePixelWidth: previewPlan?.facePixelWidth ?? null },
      face: { source: faceSource, faceIndex: face ? faceIndex : null, detectedNow, mapped: Boolean(mappedFace), clippedByCrop: mappedResult?.clippedByCrop === true, method },
      radius,
      points: samples,
      skin,
      ...(notes.length ? { note: notes.join('; ') } : {}),
    };
    sess.lastSkin = reading;
    return reading;
  }

  /** Re-measure skin at the exact same preview size, points and radius as a previous reading. */
  async function resampleSkin({ a, sess, photoId, expectedRevision, previous }) {
    const pixels = await a.renderPreviewPixels({ photoId, expectedRevision, maxSide: previous.preview.maxSide });
    const samples = previous.points.map((p) => samplePatch(pixels.image, { x: p.x, y: p.y, label: p.label }, previous.radius));
    const aggregate = aggregateSamples(samples);
    const tone = computeSkinTone(aggregate);
    const skin = { ...tone, spread: aggregate.spread ?? null, validCount: aggregate.validCount ?? null, totalCount: aggregate.totalCount ?? samples.length };
    if (sess) sess.lastSkin = { ...previous, revision: pixels.revision, points: samples, skin };
    return skin;
  }

  function deviationMagnitude(dev, tol = SKIN_TOLERANCE) {
    if (!dev) return Infinity;
    return Math.abs(dev.luma) / tol.luma + Math.abs(dev.hue) / tol.hue + Math.abs(dev.chroma) / tol.chroma;
  }

  /** Resolve a face from session memory or, optionally, read-only YuNet detection (never persisted). */
  async function resolveFace({ a, sess, photoId, expectedRevision, faceIndex = 0, autoDetect = true } = {}) {
    const snap = await a.ensurePhoto({ photoId, expectedRevision });
    let faces = Array.isArray(sess.faces) ? sess.faces : [];
    let source = faces.length ? (sess.faceSource ?? 'session') : 'none';
    let detectedNow = false;
    let detectError = null;
    if (!faces.length && autoDetect) {
      if (sess.faceDetectError === 'FACE_MODEL_MISSING') detectError = 'FACE_MODEL_MISSING';
      else if (sess.faceDetectDone === true) source = 'detected';
      else {
        try {
          const detected = await a.detectFaces({ photoId: snap.photo.id, expectedRevision: snap.revision });
          faces = detected.faces;
          sess.faces = faces;
          sess.faceSource = 'detected';
          sess.faceDetectDone = true;
          delete sess.faceDetectError;
          detectedNow = true;
          source = 'detected';
        } catch (error) {
          if (error instanceof GradeError && error.code === 'FACE_MODEL_MISSING') {
            sess.faceDetectError = 'FACE_MODEL_MISSING';
            detectError = 'FACE_MODEL_MISSING';
          } else throw error;
        }
      }
    }
    if (!faces.length) return { snap, face: null, faces, faceIndex: null, source, detectedNow, detectError };
    if (!Number.isInteger(faceIndex) || faceIndex < 0 || faceIndex >= faces.length) {
      throw new GradeError('VALUE_OUT_OF_RANGE', `faceIndex ${faceIndex} does not exist; ${faces.length} face(s) are known for this photo`, { remediation: 'Call grade_face_detect or grade_face_set, or omit faceIndex to use the first face.' });
    }
    return { snap, face: faces[faceIndex], faces, faceIndex, source, detectedNow, detectError: null };
  }

  /**
   * Pull skin back toward the pre-edit reading with bounded atomic color-mixer correction passes.
   * Each pass is one undoable interaction; stops when within tolerance, no progress, or after 3 passes.
   */
  async function protectSkinTone({ a, sess, photoId, expectedRevision, baseline, label = 'AI grading: protect skin tone' }) {
    const before = compactSkin(baseline.skin);
    let current = await resampleSkin({ a, sess, photoId, expectedRevision, previous: baseline });
    const initialDeviation = skinDeviation(baseline.skin, current);
    const base = { requested: true, before, after: compactSkin(current), deviation: initialDeviation, correctionOps: [], passes: [] };
    if (!initialDeviation) {
      return { revision: expectedRevision, protection: { ...base, applied: false, withinTolerance: false, skippedReason: `skin could not be re-measured after the edit (${current.reason ?? 'unavailable'})`, residual: compactSkin(current), residualDeviation: null } };
    }
    if (withinSkinTolerance(initialDeviation, SKIN_TOLERANCE)) {
      return { revision: expectedRevision, protection: { ...base, applied: false, withinTolerance: true, skippedReason: null, residual: compactSkin(current), residualDeviation: initialDeviation, note: 'skin stayed within tolerance; no correction was needed' } };
    }
    let revision = expectedRevision;
    let prevMag = deviationMagnitude(initialDeviation);
    let correctionError = null;
    const allOps = [];
    const passes = [];
    for (let pass = 1; pass <= 3; pass++) {
      const plan = skinCorrectionOps(baseline.skin, current, SKIN_TOLERANCE);
      if (!plan.available || plan.withinTolerance || !plan.ops.length) break;
      let appliedResult;
      try {
        appliedResult = await a.applyEdits({ photoId, expectedRevision: revision, ops: plan.ops, label: `${label} ${pass}` });
      } catch (error) {
        correctionError = formatError(error);
        break;
      }
      if (appliedResult.revision === revision) break;
      revision = appliedResult.revision;
      allOps.push(...plan.ops);
      current = await resampleSkin({ a, sess, photoId, expectedRevision: revision, previous: baseline });
      const dev = skinDeviation(baseline.skin, current);
      passes.push({ pass, ops: plan.ops, deviationAfter: dev });
      if (!dev) break;
      if (withinSkinTolerance(dev, SKIN_TOLERANCE)) break;
      const mag = deviationMagnitude(dev);
      if (mag >= prevMag - 1e-9) break;
      prevMag = mag;
    }
    const residualDeviation = skinDeviation(baseline.skin, current);
    const within = withinSkinTolerance(residualDeviation, SKIN_TOLERANCE);
    const applied = passes.length > 0;
    return {
      revision,
      protection: {
        ...base,
        applied,
        withinTolerance: within,
        skippedReason: applied ? null : (correctionError ? 'correction failed' : 'no effective correction'),
        ...(correctionError ? { correctionError } : {}),
        correctionOps: allOps,
        passes,
        residual: compactSkin(current),
        residualDeviation,
        note: within
          ? 'skin tone was pulled back within tolerance after the edit'
          : applied ? 'skin tone was corrected but residual drift remains outside tolerance; review visually or adjust manually' : 'skin tone drifted outside tolerance and no correction could be applied',
      },
    };
  }

  async function runOptimize({ photoId, expectedRevision, target, maxIterations, toolName, labelPrefix, logExtra = {}, protectSkin = false }) {
    const a = adapter();
    const startSnap = await a.ensurePhoto({ photoId, expectedRevision });
    const sess = runtime.session(startSnap.photo.id);
    let skinBaseline = null;
    let skinSkipReason = null;
    if (protectSkin) {
      const reading = await readSkin({ a, sess, photoId: startSnap.photo.id, expectedRevision: startSnap.revision, autoDetect: true });
      if (reading.skin.status === 'ok') skinBaseline = reading;
      else skinSkipReason = reading.skin.reason ?? 'skin-unavailable';
    }
    const targetHasSkin = Boolean(target && typeof target === 'object' && target.skinTone);
    const attachSkin = targetHasSkin || (Array.isArray(sess.faces) && sess.faces.length > 0);
    const measureNow = async () => {
      const m = await a.measure({ photoId: startSnap.photo.id });
      if (attachSkin) {
        const reading = await readSkin({ a, sess, photoId: startSnap.photo.id, expectedRevision: m.revision, autoDetect: targetHasSkin });
        m.metrics.skin = reading.skin;
      }
      return m;
    };
    let current = await measureNow();
    const startMetrics = current.metrics;
    let evaluation = evaluate(current.metrics, target);
    if (!sess.baseline) {
      sess.baseline = { revision: current.revision, develop: structuredClone(startSnap.photo.develop), controls: await a.controls(), metrics: current.metrics, recordedAt: new Date().toISOString() };
    }
    let best = { loss: evaluation.loss, revision: current.revision, metrics: current.metrics, develop: structuredClone(startSnap.photo.develop) };
    const steps = [];
    let responses;
    try {
      responses = reliableGains(loadCalibration(calibrationFile(), runtime.config.engineVersion || '0.23.0'));
    } catch {
      responses = {};
    }
    const learned = {};
    const storedKeys = new Set(Object.keys(responses));
    let usedStored = 0;
    let noImprove = 0;
    let stoppedReason = evaluation.pass ? 'target_met' : 'max_iterations';
    if (!evaluation.pass) {
      for (let i = 1; i <= maxIterations; i++) {
        const controls = await a.controls();
        const next = planNextStep({ metrics: current.metrics, evaluation, controls, responses });
        if (!next) { stoppedReason = 'no_applicable_step'; break; }
        if (next.fromStoredGain && storedKeys.has(`${next.control}:${next.metric}`)) usedStored++;
        const previousMetrics = current.metrics;
        const previousLoss = evaluation.loss;
        await a.applyEdits({ photoId: startSnap.photo.id, expectedRevision: current.revision, ops: [{ control: next.control, delta: next.delta }], label: `${labelPrefix} ${i}: ${next.field}` });
        current = await measureNow();
        evaluation = evaluate(current.metrics, target);
        const metricAfter = metricValue(current.metrics, next.metric);
        const metricBefore = metricValue(previousMetrics, next.metric);
        if (typeof metricAfter === 'number' && typeof metricBefore === 'number' && Math.abs(next.delta) > 1e-9) {
          const gain = (metricAfter - metricBefore) / next.delta;
          if (Number.isFinite(gain) && Math.abs(gain) > 1e-7) {
            responses[`${next.control}:${next.metric}`] = gain;
            learned[`${next.control}:${next.metric}`] = gain;
          }
        }
        steps.push({ iteration: i, control: next.control, delta: next.delta, field: next.field, fromStoredGain: next.fromStoredGain === true, metricBefore, metricAfter, lossBefore: previousLoss, lossAfter: evaluation.loss, revision: current.revision });
        if (evaluation.loss < best.loss - 1e-9) {
          const snap = await a.ensurePhoto({ photoId: startSnap.photo.id, expectedRevision: current.revision });
          best = { loss: evaluation.loss, revision: current.revision, metrics: current.metrics, develop: structuredClone(snap.photo.develop) };
        }
        if (evaluation.pass) { stoppedReason = 'target_met'; break; }
        if (evaluation.loss >= previousLoss - 1e-6) noImprove++; else noImprove = 0;
        if (noImprove >= 2) { stoppedReason = 'no_improvement'; break; }
      }
    }
    let bestRestored = false;
    if (!evaluation.pass && best.loss < evaluation.loss - 1e-9 && best.revision !== current.revision) {
      await a.applyDevelop({ photoId: startSnap.photo.id, expectedRevision: current.revision, develop: best.develop, label: `${labelPrefix}: restore best` });
      current = await measureNow();
      evaluation = evaluate(current.metrics, target);
      bestRestored = true;
    }
    let skinProtection = null;
    if (protectSkin) {
      if (!skinBaseline) {
        skinProtection = { requested: true, applied: false, skippedReason: skinSkipReason ?? 'skin-unavailable', note: 'skin protection skipped: no usable skin reading at the start' };
      } else {
        const protectedResult = await protectSkinTone({ a, sess, photoId: startSnap.photo.id, expectedRevision: current.revision, baseline: skinBaseline, label: `${labelPrefix}: protect skin tone` });
        skinProtection = protectedResult.protection;
        if (protectedResult.revision !== current.revision) {
          current = await measureNow();
          evaluation = evaluate(current.metrics, target);
        }
      }
    }
    const finalSnap = await a.ensurePhoto({ photoId: startSnap.photo.id, expectedRevision: current.revision });
    const candidate = { revision: current.revision, loss: evaluation.loss, metrics: current.metrics, evaluation: { verdict: evaluation.verdict, pass: evaluation.pass, loss: evaluation.loss }, develop: structuredClone(finalSnap.photo.develop), at: new Date().toISOString() };
    if (!sess.best || evaluation.loss < sess.best.loss) sess.best = candidate;
    sess.lastEvaluation = candidate;
    if (Object.keys(learned).length) writeCalibration(learned);
    runtime.log({ tool: toolName, ...logExtra, photoId: startSnap.photo.id, label: labelPrefix, startRevision: expectedRevision, finalRevision: current.revision, iterations: steps.length, stoppedReason, pass: evaluation.pass, bestRestored, calibrationEntries: Object.keys(learned).length, protectSkin, skinProtectionApplied: skinProtection?.applied === true });
    return { photoId: startSnap.photo.id, startRevision: expectedRevision, finalRevision: current.revision, startMetrics, finalMetrics: current.metrics, evaluation, steps, iterations: steps.length, maxIterations, stoppedReason, bestRestored, bestLoss: best.loss, calibration: { usedEntries: usedStored, learnedEntries: Object.keys(learned).length }, ...(protectSkin ? { skinProtection } : {}) };
  }

  async function buildPreview({ photoId, expectedRevision, compareWith = 'baseline', longEdge }) {
    const a = adapter();
    const snap = await a.ensurePhoto({ photoId, expectedRevision });
    const sess = runtime.session(snap.photo.id);
    const edge = Number.isInteger(longEdge) ? longEdge : runtime.config.previewLongEdge;
    const afterPath = await a.renderPreview({ photo: snap.photo, revision: snap.revision, longEdge: edge });
    const result = { photoId: snap.photo.id, revision: snap.revision, after: { path: afterPath } };
    let beforeDevelop = null;
    let beforeMetrics = null;
    if (compareWith === 'baseline' && sess.baseline) {
      beforeDevelop = sess.baseline.develop;
      beforeMetrics = sess.baseline.metrics;
    } else if (compareWith === 'best' && sess.best) {
      beforeDevelop = sess.best.develop;
      beforeMetrics = sess.best.metrics;
    } else if (compareWith && typeof compareWith === 'object' && compareWith.develop) {
      beforeDevelop = compareWith.develop;
    }
    if (beforeDevelop && canonicalize(beforeDevelop) !== canonicalize(snap.photo.develop)) {
      const beforePath = await a.withTemporaryDevelop({ photoId: snap.photo.id, expectedRevision: snap.revision, develop: beforeDevelop, fn: () => a.renderPreview({ photo: snap.photo, revision: snap.revision, longEdge: edge }) });
      result.before = { path: beforePath, ...(beforeMetrics ? { metrics: beforeMetrics } : {}) };
    } else {
      result.before = null;
      result.note = beforeDevelop ? 'the comparison state is identical to the current state' : `no ${compareWith} recorded for this photo yet; call grade_measure before editing to record a baseline`;
    }
    return result;
  }

  const tools = [];

  tools.push(tool(
    'grade_status',
    'Check the LightCraft connection and the active photo. Returns engine version, active photo id/filename/process, the current revision token, selection, and whether it is safe to edit. Always call this first or after any error.',
    params({}),
    async () => {
      try {
        const a = adapter();
        const s = await a.status();
        runtime.log({ tool: 'grade_status', ok: true, photoId: s.photo.id, revision: s.revision });
        return s;
      } catch (error) {
        if (error instanceof GradeError) {
          return { reachable: false, code: error.code, message: error.message, remediation: error.remediation ?? null };
        }
        throw error;
      }
    },
  ));

  tools.push(tool(
    'grade_catalog',
    'List every available LightCraft develop control for the active photo with its id, label, section, min, max, default, step, decimals and current value. Control ids and ranges are photo- and version-specific; never invent control ids or values outside the ranges.',
    params({ section: S.str('Optional section filter, e.g. light, color, effects, detail.') }),
    async (args) => {
      const section = needString(args, 'section', { optional: true });
      const r = await adapter().catalog({ section });
      runtime.log({ tool: 'grade_catalog', photoId: r.photoId, revision: r.revision, section: section ?? null });
      return r;
    },
  ));

  tools.push(tool(
    'grade_look_list',
    'List the built-in aesthetic look library (26 curated looks across cinematic, film, portrait, landscape, mood, experimental, minimal, documentary and seasonal families, including 6 portrait-specific looks with skin-tone targets, suitable skin ranges and avoidFor hints). Return compact previews with id, names, family, tags, summary, palette name, monochrome and portrait suitability. Use grade_look_get for one full entry and grade_look_recommend to rank looks for the active photo.',
    params({
      family: S.str('Optional family id filter, e.g. cinematic, film, portrait, landscape, mood, experimental, minimal, documentary, seasonal.'),
      query: S.str('Optional text search over name, tags and summary (English or Chinese).'),
      limit: S.int('Optional max results (default 100).'),
    }),
    async (args) => {
      const r = listLooks({ family: args.family, query: args.query, limit: args.limit });
      runtime.log({ tool: 'grade_look_list', count: r.count });
      return r;
    },
  ));

  tools.push(tool(
    'grade_look_get',
    'Return one full look from the built-in aesthetic look library: palette swatches, soft measurable target ranges, strategy notes, subject hints and source references. Use its targets with grade_evaluate/grade_optimize, or call grade_look_apply to run the optimization loop toward it.',
    params({ lookId: S.str('Look id (or exact name) from grade_look_list, e.g. cinematic-teal-orange.') }, ['lookId']),
    async (args) => {
      const look = getLook(needString(args, 'lookId'));
      runtime.log({ tool: 'grade_look_get', lookId: look.id });
      return { schema: 'dsh-color.look/v1', look };
    },
  ));

  tools.push(tool(
    'grade_look_palette',
    'Browse the 30 director-inspired 6-colour palette sample across 10 cinema schools (MIT, from the awesome-director-color-palettes GitHub sample). Filter by school or search a colour/name. These palettes are creative reference/colour scripts, not LightCraft controls or accuracy claims.',
    params({
      school: S.str('Optional cinema-school slug: noir, neon, earth, min, baroque, surreal, epic, anime, romantic, eastern.'),
      query: S.str('Optional text query over director name, school or hex.'),
      limit: S.int('Optional max palettes (default 100).'),
    }),
    async (args) => {
      const r = listDirectorPalettes({ school: args.school, query: args.query, limit: args.limit });
      runtime.log({ tool: 'grade_look_palette', count: r.count });
      return r;
    },
  ));

  tools.push(tool(
    'grade_look_recommend',
    'Aesthetic recommendation for the active photo: measure its current metrics, score all built-in looks by how close its tonality/colour cast is to each look target (matchScore 0-100 with gap explanations), and return a ranked shortlist. Optional intent words (e.g. "日系 清透", "moody night") add relevance. Read-only. Use grade_look_apply on the chosen id.',
    params({
      photoId: S.int('Optional: require this to be the active photo id.'),
      intent: S.str('Optional natural-language intent or subject words to bias the ranking.'),
      family: S.str('Optional family id filter.'),
      limit: S.int('Optional number of recommendations (default 5, max 20).'),
      size: S.int('Optional measurement render size (default 256).'),
    }),
    async (args) => {
      const photoId = needInt(args, 'photoId', { optional: true });
      const size = needInt(args, 'size', { optional: true });
      const intent = needString(args, 'intent', { optional: true }) ?? '';
      const family = needString(args, 'family', { optional: true });
      const limit = needInt(args, 'limit', { optional: true });
      const a = adapter();
      const measured = await a.measure({ photoId, size });
      const sess = runtime.session(measured.photoId);
      let portrait = false;
      try {
        const resolved = await resolveFace({ a, sess, photoId: measured.photoId, expectedRevision: measured.revision, autoDetect: true });
        portrait = Boolean(resolved.face);
        if (portrait) {
          const reading = await readSkin({ a, sess, photoId: measured.photoId, expectedRevision: measured.revision });
          measured.metrics.skin = reading.skin;
        }
      } catch {}
      let recorded = false;
      if (!sess.baseline) {
        const snap = await a.ensurePhoto({ photoId: measured.photoId, expectedRevision: measured.revision });
        const controls = await a.controls();
        sess.baseline = { revision: measured.revision, develop: structuredClone(snap.photo.develop), controls, metrics: measured.metrics, recordedAt: new Date().toISOString() };
        recorded = true;
      }
      let context = intent;
      try {
        const all = await a.queryPhotos({});
        const meta = (all?.photos ?? []).find((p) => p.id === measured.photoId);
        if (meta) context = [intent, meta.title, ...(meta.keywords ?? [])].filter(Boolean).join(' ').trim();
      } catch {}
      const recommendations = recommendLooks(measured.metrics, { intent: context, family, limit: limit ?? 5, portrait });
      runtime.log({ tool: 'grade_look_recommend', photoId: measured.photoId, revision: measured.revision, top: recommendations[0]?.id ?? null, portrait });
      return {
        photoId: measured.photoId, revision: measured.revision, currentMetrics: measured.metrics,
        intent: intent || null, context, portrait, recommendations,
        note: portrait
          ? '这张图是人像，推荐以下风格（优先列出适合人像的方向，并参考肤色读数）。matchScore = closeness of current metrics to the look guidance (0-100), not a judgment of photographic quality. Targets are soft; measure and review the result.'
          : 'matchScore = closeness of current metrics to the look guidance (0-100), not a judgment of photographic quality. Targets are soft; measure and review the result.',
        baselineRecorded: recorded,
      };
    },
  ));

  tools.push(tool(
    'grade_measure',
    'Measure the active photo: renders the stored edits and returns deterministic appearance metrics (luma mean/median/P5/P95/spread, shadow/highlight clipping, white/black clipping, R/G/B means, color casts, channel clip fractions, skinShare) bound to a revision. The first measurement of a photo also records the baseline used by grade_rollback and recipes. Optionally saves a preview image to previews/ and returns previewPath. Read-only: does not edit or change selection.',
    params({
      photoId: S.int('Optional: require this to be the active photo id.'),
      size: S.int('Render size for measurement in pixels, 64..2048 (default 256).'),
      includePreview: S.bool('If true, also render a JPEG preview to previews/ and return previewPath.'),
    }),
    async (args) => {
      const photoId = needInt(args, 'photoId', { optional: true });
      const size = needInt(args, 'size', { optional: true });
      const includePreview = args.includePreview === undefined ? false : Boolean(args.includePreview);
      const a = adapter();
      const result = await a.measure({ photoId, size, includePreview });
      const sess = runtime.session(result.photoId);
      let skinAttached = false;
      if (Array.isArray(sess.faces) && sess.faces.length > 0) {
        const reading = await readSkin({ a, sess, photoId: result.photoId, expectedRevision: result.revision });
        result.metrics.skin = reading.skin;
        result.skin = reading.skin;
        skinAttached = true;
      }
      let recorded = false;
      if (!sess.baseline) {
        const snap = await a.ensurePhoto({ photoId: result.photoId, expectedRevision: result.revision });
        const controls = await a.controls();
        sess.baseline = {
          revision: result.revision,
          develop: structuredClone(snap.photo.develop),
          controls,
          metrics: result.metrics,
          recordedAt: new Date().toISOString(),
        };
        recorded = true;
      }
      runtime.log({ tool: 'grade_measure', photoId: result.photoId, revision: result.revision, size: result.size, baselineRecorded: recorded, skinAttached });
      return { ...result, baselineRecorded: recorded, hasBaseline: true, skinAttached };
    },
  ));

  tools.push(tool(
    'grade_evaluate',
    `Deterministically evaluate the active photo against a numeric target. target fields (all optional, at least one): ${TARGET_KEYS.join(', ')}. Range fields accept [min,max] or a number (tolerance ±0.02): medianLuma, meanLuma, contrastSpread, warmth (rMean-bMean), greenMagenta (gMean-(rMean+bMean)/2), skinShare. Cap fields accept a non-negative number: shadowClipMax, highlightClipMax, clippedWhiteMax, clippedBlackMax. Returns pass/iterate, per-field checks, loss, and suggestions. Uses a fresh measurement; also records the best candidate of this session.`,
    params({
      photoId: S.int('Optional: require this to be the active photo id.'),
      target: S.obj('Numeric target object, e.g. {"medianLuma":[0.42,0.5],"highlightClipMax":0.01,"warmth":0.01}.'),
      size: S.int('Optional measurement render size (default 256).'),
    }, ['target']),
    async (args) => {
      const photoId = needInt(args, 'photoId', { optional: true });
      const target = needObject(args, 'target');
      validateTarget(target);
      const size = needInt(args, 'size', { optional: true });
      const a = adapter();
      const measured = await a.measure({ photoId, size });
      const sess = runtime.session(measured.photoId);
      const targetHasSkin = Boolean(target && typeof target === 'object' && target.skinTone);
      const attachSkin = targetHasSkin || (Array.isArray(sess.faces) && sess.faces.length > 0);
      if (attachSkin) {
        const reading = await readSkin({ a, sess, photoId: measured.photoId, expectedRevision: measured.revision, autoDetect: targetHasSkin });
        measured.metrics.skin = reading.skin;
      }
      const evaluation = evaluate(measured.metrics, target);
      const snap = await a.ensurePhoto({ photoId: measured.photoId, expectedRevision: measured.revision });
      const controls = await a.controls();
      if (!sess.baseline) {
        sess.baseline = { revision: measured.revision, develop: structuredClone(snap.photo.develop), controls, metrics: measured.metrics, recordedAt: new Date().toISOString() };
      }
      const candidate = {
        revision: measured.revision,
        loss: evaluation.loss,
        metrics: measured.metrics,
        evaluation: { verdict: evaluation.verdict, pass: evaluation.pass, loss: evaluation.loss },
        develop: structuredClone(snap.photo.develop),
        at: new Date().toISOString(),
      };
      let bestUpdated = false;
      if (!sess.best || evaluation.loss < sess.best.loss) {
        sess.best = candidate;
        bestUpdated = true;
      }
      sess.lastEvaluation = { ...candidate, evaluation };
      runtime.log({ tool: 'grade_evaluate', photoId: measured.photoId, revision: measured.revision, verdict: evaluation.verdict, loss: evaluation.loss, bestUpdated });
      return { photoId: measured.photoId, revision: measured.revision, metrics: measured.metrics, evaluation, best: sess.best ? { loss: sess.best.loss, revision: sess.best.revision, updated: bestUpdated } : null };
    },
  ));

  const editOpsSchema = {
    type: 'array',
    description: 'Edits to apply atomically: each item has a control id (from grade_catalog) and exactly one of value (absolute) or delta (relative). Up to 32 items.',
    items: {
      type: 'object',
      additionalProperties: false,
      properties: {
        control: { type: 'string', description: 'Control id from grade_catalog, e.g. light.exposure' },
        value: { type: 'number', description: 'New absolute value within the control range' },
        delta: { type: 'number', description: 'Signed change added to the current value; result must stay within range' },
      },
      required: ['control'],
    },
  };

  tools.push(tool(
    'grade_preview',
    'Render the active photo as it looks now to previews/ and return the file path. When a session baseline (or another recorded state) exists and differs from the current edits, it is temporarily applied, rendered as the "before" image, and the current edits are restored, leaving no entry in LightCraft history. Show the returned images to the user with read_image so they can compare before and after and decide whether to keep the grade.',
    params({
      photoId: S.int('Optional: require this to be the active photo id.'),
      expectedRevision: S.str('Revision token from the latest read; rejects if the photo changed.'),
      compareWith: S.str('Which state to render as "before": "baseline" (default, the state recorded by the first grade_measure), "best", "none", or an object with a develop snapshot.'),
      longEdge: S.int('Optional longest edge in pixels, 64..2048 (default from plugin config, usually 1024).'),
    }, ['expectedRevision']),
    async (args) => {
      const expectedRevision = needString(args, 'expectedRevision');
      const photoId = needInt(args, 'photoId', { optional: true });
      const longEdge = needInt(args, 'longEdge', { optional: true });
      const compareWith = args.compareWith === undefined ? 'baseline' : (typeof args.compareWith === 'string' ? needString(args, 'compareWith') : needObject(args, 'compareWith'));
      if (typeof compareWith === 'string' && !['baseline', 'best', 'none'].includes(compareWith)) throw new GradeError('TYPE_INVALID', 'compareWith must be "baseline", "best", "none" or an object with a develop snapshot');
      const r = await buildPreview({ photoId, expectedRevision, compareWith: compareWith === 'none' ? null : compareWith, longEdge });
      runtime.log({ tool: 'grade_preview', photoId: r.photoId, revision: r.revision, hasBefore: Boolean(r.before) });
      runtime.prunePreviews();
      return r;
    },
  ));

  tools.push(tool(
    'grade_plan_check',
    'Dry-run an edit plan: validates control ids, finite numbers, ranges and duplicates against the live catalog and returns exactly what would change, without writing to LightCraft. Use before grade_apply when unsure.',
    params({
      photoId: S.int('Optional: require this to be the active photo id.'),
      expectedRevision: S.str('Revision token from grade_measure/grade_status/grade_apply.'),
      ops: editOpsSchema,
    }, ['expectedRevision', 'ops']),
    async (args) => {
      const expectedRevision = needString(args, 'expectedRevision');
      const ops = args.ops;
      const photoId = needInt(args, 'photoId', { optional: true });
      return adapter().applyEdits({ photoId, expectedRevision, ops, dryRun: true });
    },
  ));

  tools.push(tool(
    'grade_apply',
    'Atomically apply validated develop edits to the active photo as ONE undoable interaction step (beginInteraction -> set -> endInteraction), then read back and verify the result. All-or-nothing: any unknown control, non-finite number, out-of-range value or non-single selection rejects the whole batch before writing. Returns the new revision and the actual control diff. Re-read state with grade_measure after applying.',
    params({
      photoId: S.int('Optional: require this to be the active photo id.'),
      expectedRevision: S.str('Revision token from the latest read; rejects on any user or external change.'),
      ops: editOpsSchema,
      label: S.str('Optional history label for this edit step (visible in LightCraft Undo/History).'),
      dryRun: S.bool('Optional: validate and plan only, never write.'),
      preview: S.bool('Optional: also render before/after preview images and return their paths (see grade_preview).'),
      previewLongEdge: S.int('Optional longest edge for the preview images, 64..2048 (default from plugin config).'),
      protectSkin: S.bool('Optional (portrait): read skin before the edit, then pull skin luma/hue/chroma back toward the pre-edit reading with bounded atomic color-mixer corrections. Requires a face (session face or read-only YuNet detection); skipped with a reason when no usable skin reading exists.'),
    }, ['expectedRevision', 'ops']),
    async (args) => {
      const expectedRevision = needString(args, 'expectedRevision');
      const ops = args.ops;
      const photoId = needInt(args, 'photoId', { optional: true });
      const label = needString(args, 'label', { optional: true });
      const dryRun = args.dryRun === true;
      const protectSkin = args.protectSkin === true;
      const a = adapter();
      let skinBaseline = null;
      let skinSkipReason = null;
      let sess = null;
      if (protectSkin && !dryRun) {
        const snap = await a.ensurePhoto({ photoId, expectedRevision });
        sess = runtime.session(snap.photo.id);
        const reading = await readSkin({ a, sess, photoId: snap.photo.id, expectedRevision: snap.revision, autoDetect: true });
        if (reading.skin.status === 'ok') skinBaseline = reading;
        else skinSkipReason = reading.skin.reason ?? 'skin-unavailable';
      }
      const r = await a.applyEdits({ photoId, expectedRevision, ops, label, dryRun });
      if (protectSkin && !dryRun) {
        if (!skinBaseline) {
          r.skinProtection = { requested: true, applied: false, skippedReason: skinSkipReason ?? 'skin-unavailable', note: 'skin protection skipped: no usable skin reading before the edit' };
        } else if (r.revision === expectedRevision) {
          r.skinProtection = { requested: true, applied: false, skippedReason: 'no-change', before: compactSkin(skinBaseline.skin), note: 'no edit was written, so skin did not change' };
        } else {
          const protectedResult = await protectSkinTone({ a, sess, photoId: r.photoId, expectedRevision: r.revision, baseline: skinBaseline, label: 'AI grading: protect skin tone' });
          r.skinProtection = protectedResult.protection;
          r.revision = protectedResult.revision;
        }
      }
      runtime.log({ tool: 'grade_apply', photoId: r.photoId, label: r.label ?? label ?? null, revisionBefore: expectedRevision, revisionAfter: r.revision, dryRun, protectSkin, skinProtectionApplied: r.skinProtection?.applied === true, diff: r.diff ?? r.plan });
      if (args.preview === true && !dryRun && r.revision !== expectedRevision) r.preview = await buildPreview({ photoId: r.photoId, expectedRevision: r.revision, longEdge: needInt(args, 'previewLongEdge', { optional: true }) });
      return r;
    },
  ));

  tools.push(tool(
    'grade_auto',
    'Apply LightCraft built-in Auto settings (develop.auto) to the active photo as a starting candidate, then return the new revision and changed controls. Use grade_measure/grade_evaluate afterwards to judge and refine.',
    params({
      photoId: S.int('Optional: require this to be the active photo id.'),
      expectedRevision: S.str('Revision token from the latest read.'),
    }, ['expectedRevision']),
    async (args) => {
      const expectedRevision = needString(args, 'expectedRevision');
      const photoId = needInt(args, 'photoId', { optional: true });
      const r = await adapter().auto({ photoId, expectedRevision });
      runtime.log({ tool: 'grade_auto', photoId: r.photoId, label: r.label ?? 'Auto', revisionBefore: expectedRevision, revisionAfter: r.revision, changed: r.changed });
      return r;
    },
  ));

  tools.push(tool(
    'grade_rollback',
    'Restore the active photo to the session baseline (first grade_measure of this photo) or to the best candidate recorded by grade_evaluate. Explicit restore from a stored develop snapshot with read-back verification, not a blind undo; creates its own undoable step.',
    params({
      photoId: S.int('Optional: require this to be the active photo id.'),
      expectedRevision: S.str('Revision token from the latest read.'),
      to: S.str('Restore target: baseline or best.', { enum: ['baseline', 'best'] }),
    }, ['expectedRevision', 'to']),
    async (args) => {
      const expectedRevision = needString(args, 'expectedRevision');
      const to = needString(args, 'to');
      if (!['baseline', 'best'].includes(to)) throw new GradeError('TYPE_INVALID', 'to must be "baseline" or "best"');
      const photoId = needInt(args, 'photoId', { optional: true });
      return rollbackTo(runtime, { photoId, expectedRevision, to });
    },
  ));

  tools.push(tool(
    'grade_export',
    'Export the active photo with its current LightCraft edits to a new file inside the configured output sandbox (exports/). Defaults to full native resolution JPEG quality 92. Never writes outside the sandbox and refuses to overwrite unless overwrite:true. Returns the written file path, dimensions and bytes.',
    params({
      photoId: S.int('Optional: require this to be the active photo id.'),
      expectedRevision: S.str('Revision token from the latest read.'),
      format: S.str('Output format: jpeg (default), png, tiff, webp, avif, jxl.', { enum: ['jpeg', 'png', 'tiff', 'webp', 'avif', 'jxl'], default: 'jpeg' }),
      longEdge: S.int('Long edge in pixels; 0 = full native resolution (default).'),
      quality: S.int('JPEG/AVIF/JXL quality 1..100 (default 92).'),
      colorSpace: S.str('Optional output color space.', { enum: ['srgb', 'displayP3', 'adobeRgb', 'proPhoto', 'rec2020'] }),
      bitDepth: S.int('Optional bit depth: 8, 10, 16 or 32 depending on format.'),
      outName: S.str('Optional plain file name (no directories) inside exports/; a safe generated name is used otherwise.'),
      overwrite: S.bool('Allow replacing an existing output file (default false).'),
    }, ['expectedRevision']),
    async (args) => {
      const expectedRevision = needString(args, 'expectedRevision');
      const photoId = needInt(args, 'photoId', { optional: true });
      const longEdge = needInt(args, 'longEdge', { optional: true });
      const quality = needInt(args, 'quality', { optional: true });
      const format = needString(args, 'format', { optional: true });
      const colorSpace = needString(args, 'colorSpace', { optional: true });
      const bitDepth = needInt(args, 'bitDepth', { optional: true });
      const outName = needString(args, 'outName', { optional: true });
      const overwrite = args.overwrite === true;
      const r = await adapter().exportPhoto({ photoId, expectedRevision, format, longEdge, quality, colorSpace, bitDepth, outName, overwrite });
      runtime.log({ tool: 'grade_export', photoId: r.photoId, files: r.files });
      return r;
    },
  ));

  tools.push(tool(
    'grade_optimize',
    'Run a deterministic, bounded numeric optimizer toward a target on the active photo: repeatedly measures, picks one control, applies it, measures again, learns the actual response gain, and stops on pass / maxIterations / no improvement. Each step is one undoable interaction; if the run ends worse than the best candidate, it restores the best snapshot. Use this for objective targets such as medianLuma, contrastSpread, warmth, greenMagenta and clipping caps; use direct grade_apply for creative/stylistic changes.',
    params({
      photoId: S.int('Optional: require this to be the active photo id.'),
      expectedRevision: S.str('Revision token of the starting state.'),
      target: S.obj('Numeric target object as for grade_evaluate.'),
      maxIterations: S.int('Optional maximum optimizer steps (1..12; default from plugin config, usually 6).'),
      preview: S.bool('Optional: also render before/after preview images and return their paths (see grade_preview).'),
      previewLongEdge: S.int('Optional longest edge for the preview images, 64..2048 (default from plugin config).'),
      protectSkin: S.bool('Optional (portrait): after optimizing, pull skin luma/hue/chroma back toward the pre-run reading with bounded atomic color-mixer corrections. Requires a usable skin reading (session face or read-only YuNet detection); skipped with a reason otherwise.'),
    }, ['expectedRevision', 'target']),
    async (args) => {
      const expectedRevision = needString(args, 'expectedRevision');
      const target = needObject(args, 'target');
      validateTarget(target);
      const photoId = needInt(args, 'photoId', { optional: true });
      const requestedMax = needInt(args, 'maxIterations', { optional: true });
      const maxIterations = Math.max(1, Math.min(12, requestedMax ?? runtime.config.maxIterations ?? 6));
      const protectSkin = args.protectSkin === true;
      const r = await runOptimize({ photoId, expectedRevision, target, maxIterations, toolName: 'grade_optimize', labelPrefix: 'AI optimize', protectSkin });
      if (args.preview === true && r.finalRevision !== expectedRevision) r.preview = await buildPreview({ photoId: r.photoId, expectedRevision: r.finalRevision, longEdge: needInt(args, 'previewLongEdge', { optional: true }) });
      return r;
    },
  ));

  tools.push(tool(
    'grade_look_apply',
    'Apply a built-in aesthetic look to the active photo: reads the look\'s soft target ranges and runs the same deterministic bounded optimizer (measure -> one control per step -> learn response -> stop on pass/budget/no improvement -> restore best snapshot). Returns before/after matchScore and gaps plus every optimization step. One undoable interaction per step. For creative changes outside the look targets use grade_apply.',
    params({
      lookId: S.str('Look id from grade_look_list / grade_look_recommend, e.g. cinematic-teal-orange.'),
      photoId: S.int('Optional: require this to be the active photo id.'),
      expectedRevision: S.str('Revision token of the starting state.'),
      maxIterations: S.int('Optional maximum optimizer steps (1..12; default from plugin config, usually 6).'),
      preview: S.bool('Optional: also render before/after preview images and return their paths (see grade_preview).'),
      previewLongEdge: S.int('Optional longest edge for the preview images, 64..2048 (default from plugin config).'),
      protectSkin: S.bool('Optional (portrait): keep skin luma/hue/chroma near the pre-look reading by adding bounded color-mixer corrections after the look is optimized. Skipped with a reason when no usable skin reading exists or the look is monochrome.'),
    }, ['lookId', 'expectedRevision']),
    async (args) => {
      const lookId = needString(args, 'lookId');
      const look = getLook(lookId);
      const expectedRevision = needString(args, 'expectedRevision');
      const photoId = needInt(args, 'photoId', { optional: true });
      const requestedMax = needInt(args, 'maxIterations', { optional: true });
      const maxIterations = Math.max(1, Math.min(12, requestedMax ?? runtime.config.maxIterations ?? 6));
      const target = lookTarget(look);
      validateTarget(target);
      const protectSkinRequested = args.protectSkin === true;
      const protectSkin = protectSkinRequested && look.monochrome !== true;
      const result = await runOptimize({ photoId, expectedRevision, target, maxIterations, toolName: 'grade_look_apply', labelPrefix: `Look ${look.id}`, logExtra: { lookId: look.id }, protectSkin });
      if (protectSkinRequested && look.monochrome === true) {
        result.skinProtection = { requested: true, applied: false, skippedReason: 'monochrome-look', note: 'skin protection is not applicable to a monochrome look' };
      }
      if (args.preview === true && result.finalRevision !== expectedRevision) result.preview = await buildPreview({ photoId: result.photoId, expectedRevision: result.finalRevision, longEdge: needInt(args, 'previewLongEdge', { optional: true }) });
      const before = scoreLook(result.startMetrics, look);
      const after = scoreLook(result.finalMetrics, look);
      runtime.log({ tool: 'grade_look_apply', lookId: look.id, photoId: result.photoId, before: before.matchScore, after: after.matchScore, pass: result.evaluation.pass });
      return { lookId: look.id, look: { name: look.name, nameEn: look.nameEn, family: look.family, summary: look.summary, palette: look.palette, strategy: look.strategy }, target, ...result, beforeMatchScore: before.matchScore, afterMatchScore: after.matchScore, beforeGaps: before.gaps, afterGaps: after.gaps };
    },
  ));

  tools.push(tool(
    'grade_reference_stats',
    'Measure a reference image in an isolated headless LightCraft session (never touches the active library) and return its appearance metrics plus a suggested numeric target. Put the reference image in the plugin\'s inputs/ directory first; only a plain file name is accepted.',
    params({
      fileName: S.str('Plain file name inside <dataRoot>/inputs, e.g. reference.jpg.'),
      size: S.int('Optional measurement render size (64..2048).'),
    }, ['fileName']),
    async (args) => {
      const fileName = needString(args, 'fileName');
      const size = needInt(args, 'size', { optional: true });
      const result = await runtime.measureReference({ fileName, size });
      const m = result.metrics;
      const round4 = (x) => Math.round(x * 1e4) / 1e4;
      const suggestedTarget = {
        medianLuma: [round4(Math.max(0, m.lumaMedian - 0.02)), round4(Math.min(1, m.lumaMedian + 0.02))],
        contrastSpread: [round4(Math.max(0, m.lumaSpread - 0.03)), round4(Math.min(1, m.lumaSpread + 0.03))],
        warmth: [round4(m.colorCastRB - 0.01), round4(m.colorCastRB + 0.01)],
        greenMagenta: [round4(m.colorCastGM - 0.01), round4(m.colorCastGM + 0.01)],
        highlightClipMax: round4(Math.max(0.005, Math.min(0.2, m.highlightClip * 2 + 0.005))),
        shadowClipMax: round4(Math.max(0.005, Math.min(0.2, m.shadowClip * 2 + 0.005))),
      };
      runtime.log({ tool: 'grade_reference_stats', fileName, size: result.size });
      return { source: result.source, metrics: result.metrics, meta: result.meta, suggestedTarget };
    },
  ));

  tools.push(tool(
    'grade_batch',
    'Apply a saved Recipe v1 (recipeId or inline recipe) to a list of photos in a headless LightCraft session, then measure and optionally export each. Only available when the plugin runs in headless mode; never changes a live desktop selection. Writes a per-photo report to reports/. Maximum 50 photos per call.',
    params({
      recipeId: S.str('Saved recipe id to apply.'),
      recipe: S.obj('Alternatively, an inline Recipe v1 object.'),
      photoIds: { type: 'array', description: 'Photo ids to apply the recipe to (max 50).', items: { type: 'integer' } },
      exportPhotos: S.bool('Also export each photo to exports/ (default true).'),
      outPrefix: S.str('Optional plain file-name prefix for exports.'),
      dryRun: S.bool('Validate the recipe and read each photo without writing.'),
    }, ['photoIds']),
    async (args) => {
      if (runtime.config.mode !== 'headless') throw new GradeError('NOT_SUPPORTED', 'grade_batch requires mode: headless', { remediation: 'Set the plugin config to mode: headless (with a libraryPath or demo: true) for batch work.' });
      const photoIds = args.photoIds;
      if (!Array.isArray(photoIds) || photoIds.length === 0 || photoIds.length > 50 || photoIds.some((v) => !Number.isInteger(v))) {
        throw new GradeError('TYPE_INVALID', 'photoIds must be an array of 1..50 integers');
      }
      const recipeId = needString(args, 'recipeId', { optional: true });
      const inline = needObject(args, 'recipe', { optional: true });
      if (!recipeId && !inline) throw new GradeError('TYPE_INVALID', 'provide recipeId or recipe');
      let recipe;
      if (inline) recipe = validateRecipe(inline);
      else {
        if (!/^rcp_[A-Za-z0-9]+$/.test(recipeId)) throw new GradeError('TYPE_INVALID', 'recipeId must look like rcp_...');
        const file = path.join(runtime.dirs.recipes, `${recipeId}.json`);
        if (!fs.existsSync(file)) throw new GradeError('RECIPE_NOT_FOUND', `recipe ${recipeId} not found`);
        recipe = validateRecipe(JSON.parse(fs.readFileSync(file, 'utf8')));
      }
      const exportPhotos = args.exportPhotos !== false;
      const outPrefix = needString(args, 'outPrefix', { optional: true });
      if (outPrefix && !/^[A-Za-z0-9._ -]+$/.test(outPrefix)) throw new GradeError('OUTPUT_PATH_FORBIDDEN', 'outPrefix contains unsupported characters');
      const a = adapter();
      const dryRun = args.dryRun === true;
      const dryResults = [];
      if (dryRun) {
        for (const id of photoIds) {
          try {
            const develop = await a.develop(id);
            dryResults.push({ photoId: id, ok: true, process: develop?.process ?? null });
          } catch (error) {
            dryResults.push({ photoId: id, ok: false, error: formatError(error) });
          }
        }
        return { dryRun: true, recipe: recipeSummary(recipe), results: dryResults };
      }
      const batchId = `batch_${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}_${Math.random().toString(16).slice(2, 8)}`;
      const results = [];
      for (const id of photoIds) {
        try {
          await a.tool('set_develop', { id, settings: recipe.final.develop, label: `Apply recipe: ${recipe.name}` }, { timeoutMs: 120000 });
          const readBack = await a.develop(id);
          const match = canonicalize(readBack) === canonicalize(recipe.final.develop);
          const measured = await a.measure({ photoId: id });
          let files = null;
          if (exportPhotos) {
            const outName = `${outPrefix || batchId}-${id}.jpg`;
            const exported = await a.exportPhoto({ photoId: id, expectedRevision: measured.revision, format: 'jpeg', quality: 92, outName });
            files = exported.files;
          }
          results.push({ photoId: id, ok: match, revision: measured.revision, metrics: measured.metrics, files });
        } catch (error) {
          results.push({ photoId: id, ok: false, error: formatError(error) });
        }
      }
      const report = { schema: 'dsh-color.batch-report/v1', batchId, createdAt: new Date().toISOString(), recipe: { id: recipe.id ?? null, name: recipe.name }, results, okCount: results.filter((r) => r.ok).length, failCount: results.filter((r) => !r.ok).length };
      const reportPath = path.join(runtime.dirs.reports, `${batchId}.json`);
      fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
      runtime.log({ tool: 'grade_batch', batchId, okCount: report.okCount, failCount: report.failCount });
      return { ...report, reportPath };
    },
  ));

  tools.push(tool(
    'grade_recipe_save',
    'Save the current photo state as a portable Recipe v1 JSON file in recipes/: intent, target, engine/process version, baseline revision, full final develop snapshot, computed control diff, and the last evaluation if it matches the current revision. Enables reproducibility, rollback and batch reuse.',
    params({
      photoId: S.int('Optional: require this to be the active photo id.'),
      expectedRevision: S.str('Revision token of the state to snapshot.'),
      name: S.str('Human-readable recipe name, e.g. "通透日系冷调".'),
      intent: S.str('The natural-language grading intent that produced this state.'),
      target: S.obj('Optional numeric target object used for evaluation.'),
      notes: S.str('Optional notes on the look or adjustments.'),
    }, ['expectedRevision', 'name', 'intent']),
    async (args) => {
      const expectedRevision = needString(args, 'expectedRevision');
      const name = needString(args, 'name');
      const intent = needString(args, 'intent');
      const target = needObject(args, 'target', { optional: true });
      const notes = needString(args, 'notes', { optional: true });
      const photoId = needInt(args, 'photoId', { optional: true });
      const a = adapter();
      const snap = await a.ensurePhoto({ photoId, expectedRevision });
      const sess = runtime.session(snap.photo.id);
      const finalControls = await a.controls();
      const baseline = sess.baseline && sess.baseline.develop
        ? sess.baseline
        : { revision: snap.revision, develop: structuredClone(snap.photo.develop), controls: finalControls, metrics: null };
      const delta = diffControls(baseline.controls, finalControls);
      const createdAt = new Date().toISOString();
      const id = recipeIdFor({ photoId: snap.photo.id, name, createdAt });
      const evaluation = sess.lastEvaluation && sess.lastEvaluation.revision === snap.revision ? sess.lastEvaluation : null;
      const recipe = {
        schema: RECIPE_SCHEMA,
        id,
        name,
        created_at: createdAt,
        engine: { name: 'lightcraft', version: a.connectedInfo?.version ?? runtime.config.engineVersion, process: snap.photo.develop.process, protocol: 'mcp-2025-06-18' },
        source: { photo_id: snap.photo.id, filename: snap.photo.file_name ?? null, format: snap.photo.format ?? null, width: snap.photo.width ?? null, height: snap.photo.height ?? null, sha256: null },
        intent: { text: intent, target: target ?? null },
        baseline: { revision: baseline.revision, develop_hash: 'sha256:' + sha256Hex(canonicalize(baseline.develop)) },
        final: { develop: snap.photo.develop },
        delta,
        evaluation: evaluation ? { verdict: evaluation.evaluation.verdict, loss: evaluation.evaluation.loss, metrics: evaluation.metrics } : null,
        provenance: { created_by: `dsh-lightcraft-ai/${PLUGIN_VERSION}`, license: 'MITNC-1.0' },
        notes: notes ?? null,
      };
      validateRecipe(recipe);
      const file = path.join(runtime.dirs.recipes, `${id}.json`);
      fs.writeFileSync(file, JSON.stringify(recipe, null, 2) + '\n', 'utf8');
      runtime.log({ tool: 'grade_recipe_save', photoId: snap.photo.id, recipeId: id, path: file });
      return { recipeId: id, path: file, summary: recipeSummary(recipe) };
    },
  ));

  tools.push(tool(
    'grade_recipe_list',
    'List saved recipe summaries from recipes/ (id, name, engine, source, intent, delta, evaluation).',
    params({}),
    async () => {
      const entries = [];
      let files = [];
      try { files = fs.readdirSync(runtime.dirs.recipes).filter((f) => f.endsWith('.json')); } catch {}
      for (const f of files) {
        try {
          const recipe = JSON.parse(fs.readFileSync(path.join(runtime.dirs.recipes, f), 'utf8'));
          if (recipe?.schema === RECIPE_SCHEMA) entries.push(recipeSummary(recipe));
        } catch {}
      }
      entries.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
      return { dir: runtime.dirs.recipes, recipes: entries };
    },
  ));

  tools.push(tool(
    'grade_recipe_get',
    'Read one saved recipe by id (full JSON including final develop snapshot).',
    params({ id: S.str('Recipe id, e.g. rcp_xxxxxxx.') }, ['id']),
    async (args) => {
      const id = needString(args, 'id');
      if (!/^rcp_[A-Za-z0-9]+$/.test(id)) throw new GradeError('TYPE_INVALID', 'id must look like rcp_...');
      const file = path.join(runtime.dirs.recipes, `${id}.json`);
      if (!fs.existsSync(file)) throw new GradeError('RECIPE_NOT_FOUND', `recipe ${id} not found`, { remediation: 'Call grade_recipe_list.' });
      const recipe = validateRecipe(JSON.parse(fs.readFileSync(file, 'utf8')));
      return { path: file, recipe };
    },
  ));

  tools.push(tool(
    'grade_recipe_apply',
    'Apply a saved Recipe v1 (by recipeId or inline recipe object) to the active photo: writes the recipe final develop snapshot, reads back and compares canonical develop JSON; on mismatch restores the previous state and fails RECIPE_MISMATCH. Use dryRun:true to only validate and inspect the recipe.',
    params({
      photoId: S.int('Optional: require this to be the active photo id.'),
      expectedRevision: S.str('Revision token of the current state.'),
      recipeId: S.str('Saved recipe id to apply.'),
      recipe: S.obj('Alternatively, an inline Recipe v1 object.'),
      dryRun: S.bool('Only validate the recipe and current state; do not write.'),
    }, ['expectedRevision']),
    async (args) => {
      const expectedRevision = needString(args, 'expectedRevision');
      const photoId = needInt(args, 'photoId', { optional: true });
      const recipeId = needString(args, 'recipeId', { optional: true });
      const inline = needObject(args, 'recipe', { optional: true });
      if (!recipeId && !inline) throw new GradeError('TYPE_INVALID', 'provide recipeId or recipe');
      let recipe;
      if (inline) recipe = validateRecipe(inline);
      else {
        if (!/^rcp_[A-Za-z0-9]+$/.test(recipeId)) throw new GradeError('TYPE_INVALID', 'recipeId must look like rcp_...');
        const file = path.join(runtime.dirs.recipes, `${recipeId}.json`);
        if (!fs.existsSync(file)) throw new GradeError('RECIPE_NOT_FOUND', `recipe ${recipeId} not found`);
        recipe = validateRecipe(JSON.parse(fs.readFileSync(file, 'utf8')));
      }
      const a = adapter();
      const snap = await a.ensurePhoto({ photoId, expectedRevision });
      if (args.dryRun === true) {
        return { dryRun: true, photoId: snap.photo.id, revision: snap.revision, recipe: recipeSummary(recipe), process: { recipe: recipe.final.develop.process ?? null, current: snap.photo.develop.process ?? null } };
      }
      const r = await a.applyDevelop({ photoId: snap.photo.id, expectedRevision, develop: recipe.final.develop, label: `Apply recipe: ${recipe.name}` });
      runtime.log({ tool: 'grade_recipe_apply', photoId: r.photoId, recipeId: recipe.id ?? null, label: r.label ?? `Apply recipe: ${recipe.name}`, revisionBefore: expectedRevision, revisionAfter: r.revision, diff: r.diff ?? [] });
      return { ...r, recipeId: recipe.id ?? null, name: recipe.name };
    },
  ));

  tools.push(tool(
    'grade_session_reset',
    'Clear the plugin in-memory grading session (baseline/best candidates) for one photo or all photos. Does not touch LightCraft edits, history, files or recipes. Pass calibration:true to also delete the stored optimizer response table for the current engine version.',
    params({
      photoId: S.int('Optional photo id; omit to clear all sessions.'),
      calibration: S.bool('Also delete the persisted optimizer calibration table for the current engine version.'),
    }),
    async (args) => {
      const photoId = needInt(args, 'photoId', { optional: true });
      if (photoId === undefined) runtime.sessions.clear();
      else runtime.sessions.delete(photoId);
      let calibrationCleared = false;
      if (args.calibration === true) {
        try {
          fs.rmSync(calibrationFile(), { force: true });
          calibrationCleared = true;
        } catch (error) {
          runtime.log({ tool: 'grade_session_reset', calibrationError: String(error.message) });
        }
      }
      return { cleared: true, photoId: photoId ?? null, calibrationCleared };
    },
  ));

  function boundedOp(controls, id, delta, { step } = {}) {
    const c = (controls ?? []).find((x) => x && x.id === id);
    if (!c) return null;
    const decimals = Number.isInteger(c.decimals) ? c.decimals : 2;
    const wanted = c.value + delta;
    let bounded = Math.max(c.min, Math.min(c.max, wanted));
    if (step && step > 0) bounded = Math.round((bounded - c.value) / step) * step + c.value;
    let value = Number(bounded.toFixed(decimals));
    if (value < c.min) value = c.min;
    if (value > c.max) value = c.max;
    const effective = Number((value - c.value).toFixed(decimals));
    if (!Number.isFinite(effective) || Math.abs(effective) < 1e-9) return null;
    return { op: { control: id, value }, delta: effective, before: c.value, after: value };
  }

  function addDelta(map, id, delta, step) {
    const prev = map.get(id) ?? { delta: 0, step };
    map.set(id, { delta: prev.delta + delta, step: prev.step ?? step });
  }

  function opsFromDeltas(controls, deltas) {
    const plans = [];
    for (const [id, spec] of deltas) {
      const p = boundedOp(controls, id, spec.delta, { step: spec.step });
      if (p) plans.push(p);
    }
    return plans;
  }

  function planExposurePass({ skin, metrics, controls, hasFace }) {
    const deltas = new Map();
    const add = (id, delta, step) => addDelta(deltas, id, delta, step);
    const skinOk = Boolean(hasFace && skin && skin.status === 'ok');
    const reason = skin?.reason ?? null;
    if (skinOk) {
      if (metrics.highlightClip > 0.03 || metrics.clippedWhite > 0.005 || skin.luma > 236) {
        add('light.highlights', metrics.highlightClip > 0.1 ? -30 : -20);
        if (metrics.highlightClip > 0.15 || skin.luma > 238) add('light.exposure', -0.2, 0.05);
      }
      if (metrics.shadowClip > 0.05 || metrics.clippedBlack > 0.005) add('light.shadows', 20);
      if (metrics.lumaMedian < 0.3 && metrics.highlightClip < 0.01) add('light.exposure', 0.2, 0.05);
      if (metrics.lumaMedian > 0.72 && skin.luma > 230) add('light.exposure', -0.15, 0.05);
      if (skin.luma < 30) add('light.exposure', 0.2, 0.05);
      return { plans: opsFromDeltas(controls, deltas), mode: 'clip-and-luma' };
    }
    if (hasFace && ['overexposed', 'clipped_white', 'clipped'].includes(reason)) {
      add('light.highlights', -30);
      add('light.exposure', -0.4, 0.05);
      return { plans: opsFromDeltas(controls, deltas), mode: 'recover-overexposure' };
    }
    if (hasFace && ['underexposed', 'clipped_black'].includes(reason)) {
      add('light.exposure', 0.3, 0.05);
      add('light.shadows', 25);
      return { plans: opsFromDeltas(controls, deltas), mode: 'lift-underexposure' };
    }
    if (metrics.highlightClip > 0.05 || metrics.clippedWhite > 0.01) {
      add('light.highlights', -25);
      if (metrics.highlightClip > 0.15) add('light.exposure', -0.25, 0.05);
    }
    if (metrics.shadowClip > 0.05 || metrics.clippedBlack > 0.01) add('light.shadows', 20);
    if (metrics.lumaMedian < 0.25) add('light.exposure', 0.3, 0.05);
    else if (metrics.lumaMedian > 0.75) add('light.exposure', -0.3, 0.05);
    return { plans: opsFromDeltas(controls, deltas), mode: hasFace ? 'overall-fallback' : 'overall' };
  }

  function nearestPlausibleHueEdge(hue, range) {
    const [lo, hi] = range;
    const dLo = Math.abs(signedHueDelta(hue, lo));
    const dHi = Math.abs(signedHueDelta(hue, hi));
    return dLo <= dHi ? lo : hi;
  }

  function planWhiteBalance({ skin, metrics, controls, hasFace, plausibleRange }) {
    const deltas = new Map();
    const add = (id, delta, step) => addDelta(deltas, id, delta, step);
    const skinOk = Boolean(hasFace && skin && skin.status === 'ok');
    let basis = 'overall';
    if (skinOk) {
      basis = 'skin-and-overall';
      const [lo, hi] = plausibleRange;
      if (skin.hue < lo || skin.hue > hi) {
        const edge = nearestPlausibleHueEdge(skin.hue, plausibleRange);
        const desiredHue = signedHueDelta(skin.hue, edge);
        const rawTemp = Math.max(-900, Math.min(900, desiredHue / 0.008));
        const tempDelta = Math.round(rawTemp / 50) * 50;
        if (tempDelta !== 0) add('wb.temp', tempDelta, 50);
      }
    } else if (!hasFace && metrics) {
      const rb = metrics.colorCastRB;
      if (rb > 0.04 || rb < -0.02) {
        const target = rb > 0.04 ? 0.03 : -0.01;
        const rawTemp = Math.max(-800, Math.min(800, (target - rb) / 0.00003));
        const tempDelta = Math.round(rawTemp / 50) * 50;
        if (tempDelta !== 0) add('wb.temp', tempDelta, 50);
      }
    }
    if (metrics) {
      const gm = metrics.colorCastGM;
      const gmHi = 0.02;
      const gmLo = -0.04;
      if (gm > gmHi) {
        const tintDelta = Math.round(Math.max(-20, Math.min(20, (gmHi - gm) / -0.0013)));
        if (tintDelta !== 0) add('wb.tint', tintDelta, 1);
      } else if (gm < gmLo) {
        const tintDelta = Math.round(Math.max(-20, Math.min(20, (gmLo - gm) / -0.0013)));
        if (tintDelta !== 0) add('wb.tint', tintDelta, 1);
      }
    }
    return { plans: opsFromDeltas(controls, deltas), basis };
  }

  tools.push(tool(
    'grade_skin_measure',
    '【人像】Read-only skin-tone measurement on the active photo. Renders a preview PNG in memory (render_preview), decodes it and samples small median patches: forehead + both cheeks derived from the known face landmarks (YuNet detection or a manual face rectangle), or explicit normalized preview-frame points. Returns per-point coordinates, RGB, luma, hue, chroma, valid/reason; the aggregate median and spread; a 0-100 naturalness score with band and nearest reference swatch; or status "unavailable" with a reason (overexposed, underexposed, clipped, insufficient points, no face). Optional columns {left,right} adds auxiliary waveform column-band statistics for that horizontal range. Never edits the photo; face data and readings stay in memory.',
    params({
      photoId: S.int('Optional: require this to be the active photo id.'),
      expectedRevision: S.str('Optional: reject if the photo changed since this revision.'),
      points: { type: 'array', description: 'Optional explicit sample points in normalized preview-frame coordinates (after crop): [[x,y], ...] or [{x,y,label?}]. Up to 32. When given, no face is needed.', items: {} },
      faceIndex: S.int('Optional index of the known face to sample (default 0).'),
      autoDetect: S.bool('When no face is known in this session, run read-only YuNet detection first (default true).'),
      columns: { type: 'object', description: 'Optional horizontal band for auxiliary waveform column statistics: {left,right}, each 0..1 across the frame.', properties: { left: S.num('Left edge, 0..1'), right: S.num('Right edge, 0..1') }, required: ['left', 'right'], additionalProperties: false },
    }),
    async (args) => {
      const photoId = needInt(args, 'photoId', { optional: true });
      const expectedRevision = needString(args, 'expectedRevision', { optional: true });
      const faceIndex = needInt(args, 'faceIndex', { optional: true }) ?? 0;
      const autoDetect = args.autoDetect !== false;
      if (args.points !== undefined && !Array.isArray(args.points)) throw new GradeError('TYPE_INVALID', 'points must be an array of [x,y] or {x,y,label?}');
      const a = adapter();
      const snap = await a.ensurePhoto({ photoId, expectedRevision });
      const sess = runtime.session(snap.photo.id);
      const reading = await readSkin({ a, sess, photoId: snap.photo.id, expectedRevision: snap.revision, points: args.points, faceIndex, autoDetect });
      let columns = null;
      if (args.columns !== undefined) {
        const c = args.columns;
        if (!c || typeof c !== 'object' || Array.isArray(c)) throw new GradeError('TYPE_INVALID', 'columns must be an object {left,right}');
        const m = await a.measureColumns({ photoId: snap.photo.id, expectedRevision: snap.revision, left: c.left, right: c.right });
        columns = m.columns;
      }
      runtime.log({ tool: 'grade_skin_measure', photoId: reading.photoId, revision: reading.revision ?? snap.revision, status: reading.skin?.status ?? null, reason: reading.skin?.reason ?? null, validCount: reading.skin?.validCount ?? 0 });
      return { ...reading, ...(columns ? { columns: { ...columns, note: 'column-band statistics only: the waveform has no vertical axis, so pixels above and below the face inside these columns are included' } } : {}), readOnly: true };
    },
  ));

  tools.push(tool(
    'grade_face_detect',
    '【人像】Detect faces on the active photo with LightCraft\'s YuNet detector (faces.detect with apply:false — never writes face regions to the library or photo). Stores the result only in this session\'s memory (rect, confidence score, 5 landmarks, detector name) and returns count + faces. When no face is found returns a friendly note with manual alternatives (grade_face_set). When the YuNet model is not installed returns FACE_MODEL_MISSING with the install hint and manual alternative — nothing crashes and other portrait tools still work. Read-only.',
    params({
      photoId: S.int('Optional: require this to be the active photo id.'),
      expectedRevision: S.str('Optional: reject if the photo changed since this revision.'),
      score: S.num('Optional confidence threshold 0..1 (default 0.6).'),
      maxFaces: S.int('Optional maximum faces (1..64).'),
      nmsIou: S.num('Optional NMS IoU threshold (0..1).'),
    }),
    async (args) => {
      const photoId = needInt(args, 'photoId', { optional: true });
      const expectedRevision = needString(args, 'expectedRevision', { optional: true });
      const score = optNumber(args, 'score');
      const maxFaces = needInt(args, 'maxFaces', { optional: true });
      const nmsIou = optNumber(args, 'nmsIou');
      const a = adapter();
      const snap = await a.ensurePhoto({ photoId, expectedRevision });
      const sess = runtime.session(snap.photo.id);
      let r;
      try {
        r = await a.detectFaces({ photoId: snap.photo.id, expectedRevision: snap.revision, score, maxFaces, nmsIou });
      } catch (error) {
        if (error instanceof GradeError && error.code === 'FACE_MODEL_MISSING') {
          sess.faceDetectError = 'FACE_MODEL_MISSING';
          sess.faceDetectDone = true;
          runtime.log({ tool: 'grade_face_detect', photoId: snap.photo.id, revision: snap.revision, unavailable: 'FACE_MODEL_MISSING' });
          return { photoId: snap.photo.id, revision: snap.revision, applied: false, count: 0, faces: [], code: 'FACE_MODEL_MISSING', message: error.message, remediation: error.remediation, manualAlternative: 'grade_face_set' };
        }
        throw error;
      }
      sess.faces = r.faces;
      sess.faceSource = 'detected';
      sess.faceDetectDone = true;
      delete sess.faceDetectError;
      const faces = r.faces.map((f, i) => ({ index: i, rect: f.rect, score: f.score, hasLandmarks: hasLandmarks(f), landmarks: f.landmarks, detector: f.detector }));
      runtime.log({ tool: 'grade_face_detect', photoId: r.photoId, revision: r.revision, count: faces.length });
      const note = faces.length
        ? (faces.some((f) => f.score !== null && f.score < 0.75) ? '置信度偏低：建议人工核对，或改用 grade_face_set 手动给出人脸矩形。' : 'Faces are stored in this plugin session only (memory); nothing was written to LightCraft. Coordinates are normalized upright-frame rects. Use grade_skin_measure / grade_retouch_* / grade_portrait_workflow next.')
        : '未检测到人脸（no face detected）。可以降低 score 阈值重试，或用 grade_face_set 手动指定人脸矩形。';
      return { photoId: r.photoId, revision: r.revision, detector: r.detector, ms: r.ms, applied: false, count: faces.length, faces, note };
    },
  ));

  tools.push(tool(
    'grade_face_set',
    '【人像】Set a manual face rectangle for the active photo in plugin session memory — for photos where YuNet is unavailable or misses the face, or when you know the face position. rect is [x0,y0,x1,y1] normalized to the upright full frame (0..1), or {x0,y0,x1,y1}. Replaces any detected face for this photo in this session; never writes to LightCraft. Manual rectangles have no landmarks: skin sample points are estimated from the rectangle (forehead at 25% height; cheeks at 62% height, 30%/70% width).',
    params({
      photoId: S.int('Optional: require this to be the active photo id.'),
      expectedRevision: S.str('Optional: reject if the photo changed since this revision.'),
      rect: { description: 'Face rectangle [x0,y0,x1,y1] normalized 0..1 (x right, y down), or {x0,y0,x1,y1}. Spans must be at least 0.01 of the frame.' },
    }, ['rect']),
    async (args) => {
      const photoId = needInt(args, 'photoId', { optional: true });
      const expectedRevision = needString(args, 'expectedRevision', { optional: true });
      const a = adapter();
      const snap = await a.ensurePhoto({ photoId, expectedRevision });
      const face = manualFace(args.rect);
      const sess = runtime.session(snap.photo.id);
      sess.faces = [face];
      sess.faceSource = 'manual';
      sess.faceDetectDone = true;
      delete sess.faceDetectError;
      runtime.log({ tool: 'grade_face_set', photoId: snap.photo.id, revision: snap.revision });
      return { photoId: snap.photo.id, revision: snap.revision, source: 'manual', count: 1, faces: [{ index: 0, ...face }], note: '手动人脸矩形只保存在本会话内存（不写入 LightCraft）。无特征点，肤色取样点按矩形位置估算。' };
    },
  ));

  tools.push(tool(
    'grade_mask_add',
    '【人像】Add a local adjustment mask to the active photo as ONE undoable interaction, then read back and verify it. LightCraft v0.23.0 kinds (no model needed): radial = elliptical mask (center, rx, ry, angle, feather) — there is NO rectangle mask kind in this engine version; linear = gradient (start, end); luminanceRange = brightness range (lo, hi, loFeather, hiFeather); colorRange = colour similarity with 1..5 sample points sampled via mask.sampleColor (samples: [[x,y],...]). Coordinates are full-frame normalized 0..1 and are not affected by crop. Use grade_mask_adjust to set per-mask adjustments. Returns the stored mask (id, kind, shape, adjust, nonzeroAdjust) for follow-up.',
    params({
      photoId: S.int('Optional: require this to be the active photo id.'),
      expectedRevision: S.str('Revision token from the latest read; rejects on any change.'),
      kind: S.str('Mask kind: radial (ellipse) | linear | luminanceRange | colorRange.', { enum: MASK_KINDS }),
      spec: S.obj('Mask shape spec: radial {name?,center:[x,y],rx,ry,angle?,feather?}; linear {name?,start:[x,y],end:[x,y],feather?}; luminanceRange {name?,lo,hi,loFeather?,hiFeather?}; colorRange {name?,samples:[[x,y],...] 1..5}.'),
      label: S.str('Optional history label for this edit step.'),
    }, ['expectedRevision', 'kind', 'spec']),
    async (args) => {
      const expectedRevision = needString(args, 'expectedRevision');
      const photoId = needInt(args, 'photoId', { optional: true });
      const kind = needString(args, 'kind');
      if (!MASK_KINDS.includes(kind)) throw new GradeError('TYPE_INVALID', `kind must be one of: ${MASK_KINDS.join(', ')}`);
      const spec = args.spec === undefined ? {} : needObject(args, 'spec');
      const label = needString(args, 'label', { optional: true });
      const r = await adapter().addMask({ photoId, expectedRevision, kind, spec, label });
      runtime.log({ tool: 'grade_mask_add', photoId: r.photoId, revisionBefore: expectedRevision, revisionAfter: r.revision, kind, maskId: r.mask?.id ?? r.activeMask });
      const notes = [];
      if (kind === 'radial') notes.push('radial is an elliptical mask (LightCraft v0.23.0 has no rectangle mask kind).');
      if (kind === 'linear') notes.push('LightCraft does not store the feather value for linear masks; the stored shape is defined by start/end only.');
      if (kind === 'colorRange') notes.push('Colour samples were taken with mask.sampleColor inside the same undoable interaction.');
      notes.push('Mask coordinates are full-frame normalized (0..1) regardless of crop.');
      return { ...r, note: notes.join(' ') };
    },
  ));

  tools.push(tool(
    'grade_mask_adjust',
    '【人像】Set per-mask adjustments for one mask (local exposure, contrast, highlights, shadows, whites, blacks, temp, tint, texture, clarity, dehaze, hue, saturation, sharpness, noise, moire, defringe, color_hue, color_sat, amount) as ONE undoable interaction, then read back and verify every value exactly. Values are validated plugin-side against the ranges LightCraft accepts; unknown keys or out-of-range values are rejected instead of silently clamped. Returns the stored mask and changed {key:{before,after}}.',
    params({
      photoId: S.int('Optional: require this to be the active photo id.'),
      expectedRevision: S.str('Revision token from the latest read; rejects on any change.'),
      maskId: S.int('Mask id from grade_mask_list / grade_mask_add (the stored mask id).'),
      values: S.obj('Adjustment values to set on the mask, e.g. {exposure:0.2, contrast:10, saturation:8, temp:200}. Only the keys you pass are changed.'),
      label: S.str('Optional history label for this edit step.'),
    }, ['expectedRevision', 'maskId', 'values']),
    async (args) => {
      const expectedRevision = needString(args, 'expectedRevision');
      const photoId = needInt(args, 'photoId', { optional: true });
      const maskId = needInt(args, 'maskId');
      const values = needObject(args, 'values');
      const label = needString(args, 'label', { optional: true });
      const r = await adapter().adjustMask({ photoId, expectedRevision, maskId, values, label });
      runtime.log({ tool: 'grade_mask_adjust', photoId: r.photoId, revisionAfter: r.revision, maskId, keys: Object.keys(r.changed ?? {}) });
      return { ...r, verified: true };
    },
  ));

  tools.push(tool(
    'grade_mask_list',
    '【人像】List the masks on the active photo: id, name, kind, visible, invert, shape and all adjust values (with nonzeroAdjust summary). Read-only; never changes the photo. Use the id with grade_mask_adjust or grade_mask_delete.',
    params({
      photoId: S.int('Optional: require this to be the active photo id.'),
      expectedRevision: S.str('Optional: reject if the photo changed since this revision.'),
    }),
    async (args) => {
      const photoId = needInt(args, 'photoId', { optional: true });
      const expectedRevision = needString(args, 'expectedRevision', { optional: true });
      const r = await adapter().listMasks({ photoId, expectedRevision });
      runtime.log({ tool: 'grade_mask_list', photoId: r.photoId, revision: r.revision, count: r.count });
      return r;
    },
  ));

  tools.push(tool(
    'grade_mask_delete',
    '【人像】Delete one mask (maskId) or all masks (all:true) as ONE undoable interaction, verifying removal by reading the masks list back. Returns the remaining masks. Deleting a mask also removes its adjustments.',
    params({
      photoId: S.int('Optional: require this to be the active photo id.'),
      expectedRevision: S.str('Revision token from the latest read; rejects on any change.'),
      maskId: S.int('Id of the mask to delete.'),
      all: S.bool('Set true to delete ALL masks on the photo (instead of maskId).'),
      label: S.str('Optional history label for this edit step.'),
    }, ['expectedRevision']),
    async (args) => {
      const expectedRevision = needString(args, 'expectedRevision');
      const photoId = needInt(args, 'photoId', { optional: true });
      const maskId = needInt(args, 'maskId', { optional: true });
      const all = args.all === true;
      if (maskId === undefined && !all) throw new GradeError('TYPE_INVALID', 'provide maskId (integer) or all:true');
      if (maskId !== undefined && all) throw new GradeError('TYPE_INVALID', 'pass either maskId or all:true, not both');
      const label = needString(args, 'label', { optional: true });
      const r = await adapter().deleteMask({ photoId, expectedRevision, maskId, all, label });
      runtime.log({ tool: 'grade_mask_delete', photoId: r.photoId, revisionAfter: r.revision, deleted: r.deleted, remaining: r.remaining });
      return r;
    },
  ));

  tools.push(tool(
    'grade_retouch_blemishes',
    '【人像】Find blemish candidates on the active photo\'s faces with LightCraft spot.findBlemishes using add:false. REPORT ONLY by default: returns candidate positions/sizes without changing the photo. Candidates are algorithm guesses, not confirmed blemishes — show them to the user first and never auto-remove moles, freckles or other personal features unless the user explicitly asks. Pass apply:true (after confirmation) to add heal spots at the candidates in ONE undoable interaction; the result includes each spot\'s engine-chosen sourceOffset for review. Needs YuNet; very small faces (narrower than ~160 px) are skipped by LightCraft and reported with a clear "这张脸太小，无法自动找瑕疵" message rather than a silent empty list.',
    params({
      photoId: S.int('Optional: require this to be the active photo id.'),
      expectedRevision: S.str('Optional for report-only; required when apply:true.'),
      sensitivity: S.num('Optional blemish sensitivity 0..100 (default 50). Higher finds more candidates.'),
      maxPerFace: S.int('Optional max candidates per face 1..20 (default 6).'),
      apply: S.bool('Default false = report only, no edits. Set true only after the user confirms the candidates: adds heal spots at every candidate in one undoable step.'),
      label: S.str('Optional history label for the add step.'),
    }),
    async (args) => {
      const photoId = needInt(args, 'photoId', { optional: true });
      const expectedRevision = needString(args, 'expectedRevision', { optional: true });
      const sensitivity = optNumber(args, 'sensitivity');
      const maxPerFace = needInt(args, 'maxPerFace', { optional: true });
      const apply = args.apply === true;
      const label = needString(args, 'label', { optional: true });
      if (apply && expectedRevision === undefined) throw new GradeError('TYPE_INVALID', 'expectedRevision is required when apply:true');
      const a = adapter();
      const snap = await a.ensurePhoto({ photoId, expectedRevision });
      const sess = runtime.session(snap.photo.id);
      try {
        await resolveFace({ a, sess, photoId: snap.photo.id, expectedRevision: snap.revision, autoDetect: true });
      } catch {}
      let found;
      try {
        found = await a.findBlemishes({ photoId: snap.photo.id, expectedRevision: snap.revision, sensitivity, maxPerFace });
      } catch (error) {
        if (error instanceof GradeError && error.code === 'FACE_MODEL_MISSING') {
          runtime.log({ tool: 'grade_retouch_blemishes', photoId: snap.photo.id, revision: snap.revision, unavailable: 'FACE_MODEL_MISSING' });
          return { photoId: snap.photo.id, revision: snap.revision, applied: false, count: 0, candidates: [], code: 'FACE_MODEL_MISSING', message: error.message, remediation: error.remediation, manualAlternative: 'grade_retouch_spots' };
        }
        throw error;
      }
      const candidates = found.spots.map((s, i) => ({ index: i, face: s.face, x: s.x, y: s.y, size: s.size, approxDiameterPx: Math.round(s.size * Math.max(snap.photo.width, snap.photo.height)) }));
      const faceWidths = (sess.faces ?? []).map((f, i) => ({ index: i, pixelWidth: Math.round(facePixelWidth(f.rect, snap.photo.width)), tooSmall: faceTooSmallForBlemishes(f.rect, snap.photo.width) }));
      const smallOne = faceWidths.find((f) => f.tooSmall) ?? null;
      let message;
      if (candidates.length === 0) {
        if (found.faces > 0 && smallOne) message = `这张脸太小，无法自动找瑕疵（原图人脸宽约 ${smallOne.pixelWidth} 像素，低于约 160 像素的门槛）。可改用 grade_retouch_spots 手动添加修复点。`;
        else if (found.faces === 0) message = '未检测到人脸，无法自动找瑕疵。可先用 grade_face_set 手动指定人脸，或用 grade_retouch_spots 手动添加修复点。';
        else message = '没有找到明显的瑕疵候选（这不代表皮肤没有瑕疵）。可提高 sensitivity 重试，或用 grade_retouch_spots 手动添加。';
      } else {
        message = '候选只是算法猜测，可能把正常纹理、痣或雀斑当成瑕疵。默认未改动照片：请先把候选给用户确认，再以 apply:true 添加修复点。';
      }
      if (candidates.length && apply) {
        const spots = found.spots.map((s) => ({ mode: 'heal', points: [[s.x, s.y]], size: s.size }));
        const added = await a.addSpots({ photoId: snap.photo.id, expectedRevision: snap.revision, spots, label: label ?? 'AI retouch: blemishes' });
        runtime.log({ tool: 'grade_retouch_blemishes', photoId: added.photoId, revisionAfter: added.revision, candidates: candidates.length, applied: true, addedCount: added.addedCount });
        return { photoId: added.photoId, revision: added.revision, applied: true, addedCount: added.addedCount, total: added.total, candidates, spots: added.spots, label: added.label, message, note: 'All spots were added as ONE undoable interaction. sourceOffset is the engine-chosen sampling offset for each spot — review it (grade_retouch_spots action:update changes.source) before keeping.' };
      }
      runtime.log({ tool: 'grade_retouch_blemishes', photoId: found.photoId, revision: found.revision, candidates: candidates.length, applied: false });
      return { photoId: found.photoId, revision: found.revision, applied: false, mode: 'report-only', sensitivity: sensitivity ?? 50, maxPerFace: maxPerFace ?? 6, faces: found.faces, count: candidates.length, candidates, faceWidths, message, note: 'Report-only: no edit, no history entry. Show the candidates to the user; call again with apply:true only after confirmation.' };
    },
  ));

  tools.push(tool(
    'grade_retouch_spots',
    '【人像】Add, update or delete manual retouch spots on the active photo (heal / clone / remove / fill). action="add": spots[] each {mode?, points:[[x,y],...] normalized full-frame (1..16 points, ≤16 spots), size? fraction of the long edge, feather?, opacity?, source?:[dx,dy]}. All spots are added as ONE undoable interaction. action="update": index + changes {move?:[dx,dy] normalized DELTA added to the target, source?:[dx,dy] offset from the target, moveSource?:[dx,dy] delta, size?, feather?, opacity?, mode?} — points is rejected because LightCraft spot.update silently ignores it. action="delete": index. Returns stored spots including sourceOffset for review. Does not need YuNet.',
    params({
      photoId: S.int('Optional: require this to be the active photo id.'),
      expectedRevision: S.str('Revision token from the latest read; rejects on any change.'),
      action: S.str('add | update | delete', { enum: ['add', 'update', 'delete'] }),
      spots: { type: 'array', description: 'For add: 1..16 spot specs: {mode?: "heal"|"clone"|"remove"|"fill", points:[[x,y],...] 1..16 normalized full-frame, size? fraction of long edge, feather? 0..100, opacity? 0..100, source?:[dx,dy]}', items: { type: 'object', additionalProperties: true } },
      index: S.int('For update/delete: zero-based spot index (indices shift after a deletion).'),
      changes: S.obj('For update: {move?, source?, moveSource?, size?, feather?, opacity?, mode?}. points is NOT accepted (the engine ignores it); use move:[dx,dy] to shift the target.'),
      label: S.str('Optional history label for this edit step.'),
    }, ['expectedRevision', 'action']),
    async (args) => {
      const expectedRevision = needString(args, 'expectedRevision');
      const photoId = needInt(args, 'photoId', { optional: true });
      const action = needString(args, 'action');
      const label = needString(args, 'label', { optional: true });
      const a = adapter();
      if (action === 'add') {
        if (!Array.isArray(args.spots) || args.spots.length === 0) throw new GradeError('TYPE_INVALID', 'spots must be a non-empty array when action is add');
        const r = await a.addSpots({ photoId, expectedRevision, spots: args.spots, label });
        runtime.log({ tool: 'grade_retouch_spots', action, photoId: r.photoId, revisionAfter: r.revision, addedCount: r.addedCount });
        return { action, ...r, note: 'Spots were added as ONE undoable interaction. sourceOffset is the sampling offset (yours or the engine-chosen one) — review it; adjust with action:"update" changes:{source:[dx,dy]} or moveSource if the sampled area is unsuitable.' };
      }
      if (action === 'update') {
        const index = needInt(args, 'index');
        const changes = needObject(args, 'changes');
        const r = await a.updateSpot({ photoId, expectedRevision, index, changes, label });
        runtime.log({ tool: 'grade_retouch_spots', action, photoId: r.photoId, revisionAfter: r.revision, index });
        return { action, ...r, note: 'move and moveSource are normalized deltas added to the current value; source is an offset from the target. points cannot be updated directly.' };
      }
      if (action === 'delete') {
        const index = needInt(args, 'index');
        const r = await a.deleteSpot({ photoId, expectedRevision, index, label });
        runtime.log({ tool: 'grade_retouch_spots', action, photoId: r.photoId, revisionAfter: r.revision, index });
        return { action, ...r };
      }
      throw new GradeError('TYPE_INVALID', 'action must be "add", "update" or "delete"');
    },
  ));

  tools.push(tool(
    'grade_retouch_redeye',
    '【人像】Add or remove red-eye corrections on the active photo as ONE undoable interaction per call. action="add": pass eyes[] manually ({center:[x,y] normalized full-frame, rx, ry fractions of the long edge, pet?, pupilSize? 0..100, darken? 0..100}) OR set fromFace:true to derive both eye centres and a radius estimate from the known face landmarks (session face from grade_face_detect, or read-only YuNet detection; landmarks are estimates — adjust rx/ry if the correction looks off). action="delete": pass index (use grade_status / previous result to find the index; there is no update for red-eye — delete and re-add). Works without YuNet when eyes are given explicitly.',
    params({
      photoId: S.int('Optional: require this to be the active photo id.'),
      expectedRevision: S.str('Revision token from the latest read; rejects on any change.'),
      action: S.str('add (default) | delete', { enum: ['add', 'delete'] }),
      eyes: { type: 'array', description: 'Manual eye specs: [{center:[x,y], rx, ry, pet?, pupilSize?, darken?}] (1..8). center is normalized full-frame; rx/ry are fractions of the long edge.', items: { type: 'object', additionalProperties: true } },
      fromFace: S.bool('Set true to derive eye centres and radii from the known face landmarks instead of eyes[].'),
      faceIndex: S.int('Optional face index for fromFace (default 0).'),
      index: S.int('For action="delete": zero-based red-eye correction index.'),
      pet: S.bool('Optional for fromFace: pet red-eye mode.'),
      pupilSize: S.num('Optional for fromFace: pupil size 0..100.'),
      darken: S.num('Optional for fromFace: darken 0..100.'),
      label: S.str('Optional history label.'),
    }, ['expectedRevision']),
    async (args) => {
      const expectedRevision = needString(args, 'expectedRevision');
      const photoId = needInt(args, 'photoId', { optional: true });
      const action = args.action === undefined ? 'add' : needString(args, 'action');
      if (!['add', 'delete'].includes(action)) throw new GradeError('TYPE_INVALID', 'action must be add or delete');
      const label = needString(args, 'label', { optional: true });
      const a = adapter();
      if (action === 'delete') {
        const index = needInt(args, 'index');
        const r = await a.deleteRedeye({ photoId, expectedRevision, index, label });
        runtime.log({ tool: 'grade_retouch_redeye', action, photoId: r.photoId, revisionAfter: r.revision, index });
        return { action, ...r };
      }
      let eyes;
      let eyeSource = 'manual';
      if (args.fromFace === true) {
        if (args.eyes !== undefined) throw new GradeError('TYPE_INVALID', 'provide either eyes[] or fromFace:true, not both');
        const snap = await a.ensurePhoto({ photoId, expectedRevision });
        const sess = runtime.session(snap.photo.id);
        const resolved = await resolveFace({ a, sess, photoId: snap.photo.id, expectedRevision: snap.revision, faceIndex: needInt(args, 'faceIndex', { optional: true }) ?? 0, autoDetect: true });
        if (!resolved.face) throw new GradeError('NO_FACE', 'no face is known for this photo, so eye positions cannot be derived from landmarks', { remediation: 'Pass eyes:[{center:[x,y],rx,ry}] explicitly (works without YuNet), call grade_face_detect, or call grade_face_set.' });
        if (!hasLandmarks(resolved.face)) throw new GradeError('NO_LANDMARKS', 'the known face has no landmarks (manual rectangle): eye positions cannot be derived', { remediation: 'Pass eyes:[{center:[x,y],rx,ry}] explicitly, or run grade_face_detect to get landmarks.' });
        const targets = eyeTargetsFromFace(resolved.face, resolved.snap.photo.width, resolved.snap.photo.height);
        if (!targets || !targets.length) throw new GradeError('NO_LANDMARKS', 'could not derive eye targets from the face landmarks', { remediation: 'Pass eyes explicitly.' });
        const tuning = {};
        if (args.pet !== undefined) tuning.pet = args.pet;
        if (args.pupilSize !== undefined) tuning.pupilSize = args.pupilSize;
        if (args.darken !== undefined) tuning.darken = args.darken;
        eyes = targets.map((t) => ({ center: t.center, rx: t.rx, ry: t.ry, ...tuning }));
        eyeSource = 'face-landmarks';
      } else {
        if (!Array.isArray(args.eyes) || args.eyes.length === 0) throw new GradeError('TYPE_INVALID', 'provide eyes[] (array of eye specs) or fromFace:true');
        eyes = args.eyes;
      }
      const r = await a.addRedeye({ photoId, expectedRevision, eyes, label });
      runtime.log({ tool: 'grade_retouch_redeye', action: 'add', photoId: r.photoId, revisionAfter: r.revision, eyeSource, count: eyes.length });
      return { action: 'add', eyeSource, ...r, note: eyeSource === 'face-landmarks' ? 'Eye centres come from face landmarks; rx/ry are an estimate from the eye distance (about 13% of eye distance). Review the correction; delete and re-add with explicit eyes if the circle is off.' : 'Red-eye corrections were added as ONE undoable interaction. Review the result; use action:"delete" with the index to remove one.' };
    },
  ));

  tools.push(tool(
    'grade_portrait_workflow',
    '【人像】Run the complete portrait workflow on the active photo, step by step, each write as its own undoable LightCraft interaction and skin re-measured read-only after every step: (1) measure skin and classify problems (overexposed / underexposed / colour cast / saturation); (2) white balance from skin hue + overall colour cast (no eye-white reference: detection only gives eye centres); (3) exposure, highlights and shadows — if overexposed, recover highlights first instead of brightening; (4) colour-mixer skin correction toward the natural range, re-measured after each pass; (5) optional look (options.lookId) with skin protection; (6) optional mild texture softening (options.softenSkin) keeping features sharp; (7) before/after previews, per-step readings and whether the goal was met. Photos without a face are reported as not a portrait: only generic steps run and the skipped steps are listed. Face data and skin readings stay in memory only.',
    params({
      photoId: S.int('Optional: require this to be the active photo id.'),
      expectedRevision: S.str('Revision token from the latest read; rejects on any change.'),
      options: S.obj('Workflow options: {correctWhiteBalance? (default true), correctExposure? (true), correctSkinTone? (true), lookId?: string, softenSkin? (false)}.', {
        correctWhiteBalance: S.bool('Run the white-balance step (default true).'),
        correctExposure: S.bool('Run the exposure / highlight / shadow step (default true).'),
        correctSkinTone: S.bool('Run the mixer skin-tone correction step (default true).'),
        lookId: S.str('Optional look id to apply as the style step (with skin protection).'),
        softenSkin: S.bool('Run a mild texture softening step (default false).'),
      }),
      preview: S.bool('Render before/after preview images and include their paths (default true; set false to skip).'),
      previewLongEdge: S.int('Optional preview longest edge 64..2048.'),
    }, ['expectedRevision']),
    async (args) => {
      const a = adapter();
      const expectedRevision = needString(args, 'expectedRevision');
      const photoId = needInt(args, 'photoId', { optional: true });
      const rawOptions = needObject(args, 'options', { optional: true }) ?? {};
      const optionKeys = ['correctWhiteBalance', 'correctExposure', 'correctSkinTone', 'lookId', 'softenSkin'];
      const unknownOptions = Object.keys(rawOptions).filter((k) => !optionKeys.includes(k));
      if (unknownOptions.length) throw new GradeError('TYPE_INVALID', `options has unknown field(s): ${unknownOptions.join(', ')}`, { remediation: `Allowed options: ${optionKeys.join(', ')}` });
      const lookId = rawOptions.lookId;
      if (lookId !== undefined && (typeof lookId !== 'string' || !lookId.trim())) throw new GradeError('TYPE_INVALID', 'options.lookId must be a non-empty look id string');
      const options = { correctWhiteBalance: rawOptions.correctWhiteBalance !== false, correctExposure: rawOptions.correctExposure !== false, correctSkinTone: rawOptions.correctSkinTone !== false, softenSkin: rawOptions.softenSkin === true, ...(lookId !== undefined ? { lookId } : {}) };
      const look = lookId !== undefined ? getLook(lookId) : null;
      const previewRequested = args.preview !== false;
      const previewLongEdge = needInt(args, 'previewLongEdge', { optional: true });

      const snap = await a.ensurePhoto({ photoId, expectedRevision });
      const id = snap.photo.id;
      const sess = runtime.session(id);
      let revision = snap.revision;
      let metricsResult = await a.measure({ photoId: id });
      if (!sess.baseline) {
        const controls0 = await a.controls();
        sess.baseline = { revision, develop: structuredClone(snap.photo.develop), controls: controls0, metrics: metricsResult.metrics, recordedAt: new Date().toISOString() };
      }
      const faceResolved = await resolveFace({ a, sess, photoId: id, expectedRevision: revision, autoDetect: true });
      const face = faceResolved.face;
      const hasFace = Boolean(face);
      const faceStatus = hasFace ? (faceResolved.source ?? 'session') : (faceResolved.detectError === 'FACE_MODEL_MISSING' ? 'model-missing' : (faceResolved.detectedNow || sess.faceDetectDone ? 'none-detected' : 'not-checked'));
      const baselineReading = hasFace
        ? await readSkin({ a, sess, photoId: id, expectedRevision: revision })
        : unavailableSkinReading({ photoId: id, revision, reason: faceResolved.detectError === 'FACE_MODEL_MISSING' ? 'face-model-missing' : 'no_face', faceSource: faceResolved.source ?? 'none', detectedNow: faceResolved.detectedNow === true });
      let currentReading = baselineReading;
      let currentSkin = baselineReading.skin;
      const baselineSkin = currentSkin;
      const plan = planPortraitWorkflow({ hasFace, options });
      const lib = loadSkinToneLibrary();
      const plausibleRange = lib?.scoring?.plausibleHueRange ?? [0, 40];
      const steps = [];
      const undoable = [];
      const warnings = [];
      if (!hasFace) warnings.push(faceResolved.detectError === 'FACE_MODEL_MISSING'
        ? 'YuNet 人脸模型未安装：无法自动检测人脸。已跳过所有肤色相关步骤，只执行通用调整。可安装模型或先用 grade_face_set 手动指定人脸矩形后重跑。'
        : '未检测到人脸：这张照片可能不是人像。已跳过肤色相关步骤，只执行通用白平衡与曝光调整。');
      if (hasFace && baselineReading.face?.clippedByCrop) warnings.push('人脸部分落在当前裁剪框之外，肤色读数只基于裁剪后仍可见的部分。');
      if (hasFace && baselineSkin?.status !== 'ok') warnings.push(`肤色读数不可用（${baselineSkin?.reason ?? 'unknown'}）：${baselineSkin?.note ?? ''}`.trim());

      const applyOps = async (planItems, label, stepId) => {
        const beforeRev = revision;
        const r = await a.applyEdits({ photoId: id, expectedRevision: revision, ops: planItems.map((p) => p.op), label });
        if (r.revision !== revision) {
          revision = r.revision;
          undoable.push({ step: stepId, label, revisionBefore: beforeRev, revisionAfter: revision, ops: planItems.map((p) => ({ control: p.op.control, delta: p.delta, before: p.before, after: p.after })) });
        }
        return r;
      };
      const measureNow = async () => { metricsResult = await a.measure({ photoId: id }); return metricsResult.metrics; };
      const rereadSkin = async () => { currentReading = await readSkin({ a, sess, photoId: id, expectedRevision: revision }); currentSkin = currentReading.skin; return currentSkin; };
      const def = (sid) => plan.find((s) => s.id === sid) ?? { id: sid, label: sid, run: false, skipReason: 'unknown-stage' };

      steps.push({
        id: 'measure', label: def('measure').label ?? 'Measure', run: true, mode: hasFace ? 'skin-sampling' : 'overall-only',
        applied: false, ops: [], changed: [], revisionBefore: revision, revisionAfter: revision,
        face: { known: hasFace, source: hasFace ? (faceResolved.source ?? 'session') : 'none', hasLandmarks: hasFace ? hasLandmarks(face) : false, status: faceStatus },
        readingsBefore: compactSkin(baselineSkin), readingsAfter: compactSkin(baselineSkin),
        classification: classifySkinProblem(baselineSkin), points: baselineReading.points ?? [], skin: baselineSkin,
        ...(hasFace ? {} : { note: '未检测到可用人脸：按通用照片处理，肤色相关步骤会被跳过。' }),
      });

      {
        const d = def('whiteBalance');
        const beforeRev = revision;
        const before = compactSkin(currentSkin);
        if (!options.correctWhiteBalance || d.run === false) {
          steps.push({ id: 'whiteBalance', label: d.label ?? 'White balance', run: false, mode: d.mode ?? null, skipReason: !options.correctWhiteBalance ? 'disabled-by-option' : (d.skipReason ?? 'skipped'), applied: false, ops: [], changed: [], revisionBefore: revision, revisionAfter: revision });
        } else {
          const passes = [];
          let basis = null;
          for (let pass = 1; pass <= 2; pass++) {
            const controls = await a.controls();
            const planned = planWhiteBalance({ skin: currentSkin, metrics: metricsResult.metrics, controls, hasFace, plausibleRange });
            basis = planned.basis;
            if (!planned.plans.length) break;
            const r = await applyOps(planned.plans, `Portrait workflow: white balance${pass > 1 ? ' ' + pass : ''}`, 'whiteBalance');
            if (!r.applied) break;
            const afterMetrics = await measureNow();
            if (hasFace) await rereadSkin();
            passes.push({ pass, basis: planned.basis, ops: planned.plans.map((p) => ({ control: p.op.control, delta: p.delta, before: p.before, after: p.after })), revision, diff: r.diff ?? [], colorCastRB: afterMetrics.colorCastRB, colorCastGM: afterMetrics.colorCastGM, skin: compactSkin(currentSkin) });
          }
          steps.push({ id: 'whiteBalance', label: d.label ?? 'White balance', run: true, mode: d.mode ?? null, basis, applied: passes.length > 0, ops: passes.flatMap((p) => p.ops), changed: passes.flatMap((p) => p.diff ?? []), revisionBefore: beforeRev, revisionAfter: revision, passes, readingsBefore: before, readingsAfter: compactSkin(currentSkin), ...(passes.length ? {} : { skipReason: 'already-within-target', note: 'white balance already within target; no change' }) });
        }
      }

      {
        const d = def('exposure');
        const beforeRev = revision;
        const before = compactSkin(currentSkin);
        if (!options.correctExposure || d.run === false) {
          steps.push({ id: 'exposure', label: d.label ?? 'Exposure', run: false, mode: d.mode ?? null, skipReason: !options.correctExposure ? 'disabled-by-option' : (d.skipReason ?? 'skipped'), applied: false, ops: [], changed: [], revisionBefore: revision, revisionAfter: revision });
        } else {
          const passes = [];
          let modeUsed = d.mode ?? null;
          for (let pass = 1; pass <= 4; pass++) {
            const controls = await a.controls();
            const planned = planExposurePass({ skin: currentSkin, metrics: metricsResult.metrics, controls, hasFace });
            if (!planned.plans.length) break;
            modeUsed = planned.mode ?? modeUsed;
            const r = await applyOps(planned.plans, `Portrait workflow: exposure${pass > 1 ? ' ' + pass : ''}`, 'exposure');
            if (!r.applied) break;
            const afterMetrics = await measureNow();
            if (hasFace) await rereadSkin();
            passes.push({ pass, mode: planned.mode, ops: planned.plans.map((p) => ({ control: p.op.control, delta: p.delta, before: p.before, after: p.after })), revision, diff: r.diff ?? [], highlightClip: afterMetrics.highlightClip, shadowClip: afterMetrics.shadowClip, skin: compactSkin(currentSkin) });
            if (!String(planned.mode).startsWith('recover-') && !String(planned.mode).startsWith('lift-')) break;
          }
          steps.push({ id: 'exposure', label: d.label ?? 'Exposure', run: true, mode: modeUsed, applied: passes.length > 0, ops: passes.flatMap((p) => p.ops), changed: passes.flatMap((p) => p.diff ?? []), revisionBefore: beforeRev, revisionAfter: revision, passes, readingsBefore: before, readingsAfter: compactSkin(currentSkin), classificationAfter: classifySkinProblem(currentSkin), ...(passes.length ? {} : { skipReason: 'already-within-target', note: 'exposure and clipping already within target; no change' }) });
        }
      }

      {
        const d = def('skinTone');
        const beforeRev = revision;
        const before = compactSkin(currentSkin);
        if (!options.correctSkinTone || d.run === false) {
          steps.push({ id: 'skinTone', label: d.label ?? 'Skin tone', run: false, mode: d.mode ?? null, skipReason: !options.correctSkinTone ? 'disabled-by-option' : (d.skipReason ?? 'skipped'), applied: false, ops: [], changed: [], revisionBefore: revision, revisionAfter: revision });
        } else if (!hasFace) {
          steps.push({ id: 'skinTone', label: d.label ?? 'Skin tone', run: false, mode: 'mixer-red', skipReason: 'no-face', applied: false, ops: [], changed: [], revisionBefore: revision, revisionAfter: revision });
        } else if (currentSkin?.status !== 'ok') {
          steps.push({ id: 'skinTone', label: d.label ?? 'Skin tone', run: false, mode: 'mixer-red', skipReason: `skin-unavailable:${currentSkin?.reason ?? 'unknown'}`, applied: false, ops: [], changed: [], revisionBefore: revision, revisionAfter: revision });
        } else {
          const passes = [];
          let stopReason = null;
          for (let pass = 1; pass <= 3; pass++) {
            const planned = naturalSkinOps(currentSkin);
            if (!planned.available) { stopReason = 'unavailable'; break; }
            if (planned.withinTolerance || !planned.ops.length) { stopReason = 'within-natural-range'; break; }
            const controls = await a.controls();
            const items = [];
            for (const o of planned.ops) { const b = boundedOp(controls, o.control, o.delta); if (b) items.push(b); }
            if (!items.length) { stopReason = 'controls-at-limit'; break; }
            const prev = { score: currentSkin.score, hue: currentSkin.hue, chroma: currentSkin.chroma };
            const r = await applyOps(items, `Portrait workflow: skin tone${pass > 1 ? ' ' + pass : ''}`, 'skinTone');
            if (!r.applied) break;
            await measureNow();
            await rereadSkin();
            passes.push({ pass, ops: items.map((p) => ({ control: p.op.control, delta: p.delta, before: p.before, after: p.after })), revision, diff: r.diff ?? [], skin: compactSkin(currentSkin), desiredDelta: planned.desiredDelta });
            if (currentSkin.status !== 'ok') break;
            const dh = Math.abs(signedHueDelta(prev.hue, currentSkin.hue));
            const dc = Math.abs(currentSkin.chroma - prev.chroma);
            if (currentSkin.score <= prev.score && dh < 0.2 && dc < 0.002) { stopReason = 'no-progress'; break; }
          }
          steps.push({ id: 'skinTone', label: d.label ?? 'Skin tone', run: true, mode: 'mixer-red', applied: passes.length > 0, ops: passes.flatMap((p) => p.ops), changed: passes.flatMap((p) => p.diff ?? []), revisionBefore: beforeRev, revisionAfter: revision, passes, readingsBefore: before, readingsAfter: compactSkin(currentSkin), ...(passes.length ? {} : { skipReason: stopReason ?? 'already-natural', note: 'skin hue and chroma already within the natural reference range; no mixer correction needed' }) });
        }
      }

      {
        const d = def('look');
        if (d.run === false) {
          steps.push({ id: 'look', label: d.label ?? 'Look', run: false, mode: null, skipReason: d.skipReason ?? 'no-look-requested', applied: false, ops: [], changed: [], revisionBefore: revision, revisionAfter: revision });
        } else {
          const beforeRev = revision;
          const before = compactSkin(currentSkin);
          const protect = look.monochrome !== true;
          const optResult = await runOptimize({ photoId: id, expectedRevision: revision, target: lookTarget(look), maxIterations: Math.max(1, Math.min(12, runtime.config.maxIterations ?? 6)), toolName: 'grade_portrait_workflow', labelPrefix: `Portrait workflow look ${look.id}`, logExtra: { lookId: look.id, step: 'look' }, protectSkin: protect });
          const stepsTaken = optResult.steps ?? [];
          for (const s of stepsTaken) undoable.push({ step: 'look', label: `Portrait workflow look ${look.id}: ${s.control ?? ''}`, revisionAfter: s.revision ?? null, ops: [{ control: s.control ?? null, delta: s.delta ?? null }] });
          revision = optResult.finalRevision;
          if (protect) { await measureNow(); await rereadSkin(); }
          steps.push({ id: 'look', label: d.label ?? 'Look', run: true, mode: d.mode ?? 'look-with-protect', lookId: look.id, lookName: look.name, applied: stepsTaken.length > 0 || optResult.skinProtection?.applied === true, iterations: optResult.iterations, stoppedReason: optResult.stoppedReason, pass: optResult.evaluation?.pass ?? null, optimizerSteps: stepsTaken, skinProtection: optResult.skinProtection ?? null, revisionBefore: beforeRev, revisionAfter: revision, readingsBefore: before, readingsAfter: protect ? compactSkin(currentSkin) : before, ...(look.monochrome ? { monochrome: true, note: '黑白风格：套用后肤色色相/色度不再适用，肤色保护已关闭。' } : {}) });
        }
      }

      {
        const d = def('texture');
        const beforeRev = revision;
        const before = compactSkin(currentSkin);
        if (d.run === false) {
          steps.push({ id: 'texture', label: d.label ?? 'Texture', run: false, mode: d.mode ?? null, skipReason: d.skipReason ?? 'not-requested', applied: false, ops: [], changed: [], revisionBefore: revision, revisionAfter: revision });
        } else {
          const controls = await a.controls();
          const items = [];
          const t = boundedOp(controls, 'effects.texture', -20);
          if (t) items.push(t);
          const c = boundedOp(controls, 'effects.clarity', -5);
          if (c) items.push(c);
          let applied = false;
          let diff = [];
          if (items.length) {
            const r = await applyOps(items, 'Portrait workflow: soften skin texture', 'texture');
            applied = r.applied > 0;
            diff = r.diff ?? [];
            if (applied) { await measureNow(); await rereadSkin(); }
          }
          steps.push({ id: 'texture', label: d.label ?? 'Texture', run: true, mode: d.mode ?? 'texture', applied, ops: items.map((p) => ({ control: p.op.control, delta: p.delta, before: p.before, after: p.after })), changed: diff, revisionBefore: beforeRev, revisionAfter: revision, readingsBefore: before, readingsAfter: compactSkin(currentSkin), ...(applied ? { note: '轻微降低 texture/clarity 柔化皮肤纹理（整图生效，力度很轻）。' } : { skipReason: 'controls-at-limit', note: 'no texture change applied' }) });
        }
      }

      const finalSkin = currentSkin;
      const monochromeLook = Boolean(look && look.monochrome === true && def('look').run !== false);
      const scoreBefore = baselineSkin?.status === 'ok' ? baselineSkin.score : null;
      const scoreAfter = finalSkin?.status === 'ok' ? finalSkin.score : null;
      const improved = scoreBefore !== null && scoreAfter !== null && scoreAfter > scoreBefore;
      const naturalAfter = finalSkin?.status === 'ok' && finalSkin.score >= 80;
      const assessment = !hasFace
        ? { targetMet: true, summary: '未检测到人脸，已按通用照片处理；肤色相关步骤已跳过。' }
        : monochromeLook
          ? { targetMet: naturalAfter || (scoreBefore !== null && scoreBefore >= 80), summary: '套用了黑白风格，肤色自然度指标不再适用于最终画面；请以影调层次判断结果。' }
          : { targetMet: naturalAfter, summary: naturalAfter ? (improved ? '肤色自然度高于开始时，处于自然档。' : '肤色处于自然档（开始时已在自然档）。') : `肤色仍未达到自然档（评分 ${scoreAfter ?? '不可用'}${finalSkin?.reason ? `，原因 ${finalSkin.reason}` : ''}）；请检查曝光/白平衡或手动微调。` };
      steps.push({ id: 'summary', label: def('summary').label ?? 'Summary', run: true, mode: 'read-only', applied: false, ops: [], changed: [], revisionBefore: revision, revisionAfter: revision, readingsBefore: compactSkin(baselineSkin), readingsAfter: compactSkin(finalSkin), assessment });

      let preview = null;
      if (previewRequested) {
        try { preview = await buildPreview({ photoId: id, expectedRevision: revision, compareWith: 'baseline', longEdge: previewLongEdge }); runtime.prunePreviews(); }
        catch (error) { warnings.push(`预览生成失败：${formatError(error)}`); }
      }
      runtime.log({ tool: 'grade_portrait_workflow', photoId: id, startRevision: expectedRevision, finalRevision: revision, portrait: hasFace, faceStatus, undoableSteps: undoable.length, skinStatus: finalSkin?.status ?? null, lookId: look?.id ?? null });
      return {
        photoId: id, startRevision: expectedRevision, finalRevision: revision,
        portrait: hasFace, faceStatus,
        face: { known: hasFace, source: hasFace ? (faceResolved.source ?? 'session') : 'none', hasLandmarks: hasFace ? hasLandmarks(face) : false },
        options: { ...options, lookId: look?.id ?? null },
        steps, undoableSteps: undoable.length, undoable,
        skin: { before: compactSkin(baselineSkin), after: compactSkin(finalSkin), scoreBefore, scoreAfter, scoreDelta: scoreBefore !== null && scoreAfter !== null ? scoreAfter - scoreBefore : null, improved, naturalAfter, applicable: hasFace && !monochromeLook, classificationBefore: classifySkinProblem(baselineSkin), classificationAfter: classifySkinProblem(finalSkin) },
        assessment, warnings, preview,
        note: '每一步写入都是独立的可撤销交互；肤色读数为只读预览取样，自然度评分只是基于公开肤色参考的软参考，不代表审美或正确性。',
      };
    },
  ));

  tools.push(tool(
    'grade_portrait_export',
    '【人像】Portrait delivery export with composition guidance. Resolves a delivery preset — avatar 头像 1:1 1024px, social 社交媒体竖图 4:5 1350px, idphoto 证件照 5:7 1500px, print6 冲印 6 寸 3:2 1800px — or a custom aspect, derives a crop suggestion from the known face (face centre about one third from the top, whole face inside the crop), and estimates the face pixel width in the finished file (warns "脸部偏小，可能不适合放大查看" below 200 px). IMPORTANT: the suggested crop is NOT applied automatically and nothing is exported unless confirm:true — first call without confirm returns the recommendation for the user to approve; call again with confirm:true to export with the suggested crop, or pass cropRect to override it. Export writes inside exports/ only; the crop is applied temporarily inside a cancelled interaction and the previous crop/develop state is restored exactly (no history entry, revision unchanged).',
    params({
      photoId: S.int('Optional: require this to be the active photo id.'),
      expectedRevision: S.str('Revision token of the current state; rejects on change.'),
      preset: S.str('Delivery preset: avatar | social | idphoto | print6.', { enum: ['avatar', 'social', 'idphoto', 'print6'] }),
      aspect: S.str('Custom aspect ratio like "4:5", "4x5" or "4/5" (array [w,h] also accepted) when no preset is given or to override the preset aspect.'),
      orientation: S.str('auto | portrait | landscape | given', { enum: ['auto', 'portrait', 'landscape', 'given'] }),
      longEdge: S.int('Long edge of the exported image in pixels (0 = native crop resolution, preset supplies its own).'),
      format: S.str('Output format: jpeg (default), png, tiff, webp, avif, jxl.', { enum: EXPORT_FORMATS }),
      quality: S.int('JPEG/AVIF/JXL quality 1..100.'),
      colorSpace: S.str('Optional output color space.', { enum: ['srgb', 'displayP3', 'adobeRgb', 'proPhoto', 'rec2020'] }),
      bitDepth: S.int('Optional bit depth: 8, 10, 16 or 32 depending on format.'),
      outName: S.str('Optional plain file name inside exports/ (no directories).'),
      overwrite: S.bool('Allow replacing an existing output file (default false).'),
      cropRect: { type: 'array', description: 'Optional manual crop rectangle [x0,y0,x1,y1] normalized to the full frame; overrides the suggested crop.', items: { type: 'number' }, minItems: 4, maxItems: 4 },
      confirm: S.bool('Set true only after the user confirms the crop — applies the crop temporarily and exports. Without it the tool only returns the recommendation and exports nothing.'),
    }, ['expectedRevision']),
    async (args) => {
      const expectedRevision = needString(args, 'expectedRevision');
      const photoId = needInt(args, 'photoId', { optional: true });
      const presetArg = needString(args, 'preset', { optional: true });
      const aspectArg = args.aspect;
      if (aspectArg !== undefined && typeof aspectArg !== 'string' && !(Array.isArray(aspectArg) && aspectArg.length === 2)) throw new GradeError('TYPE_INVALID', 'aspect must be a string like "4:5" or [w,h]');
      const formatArg = needString(args, 'format', { optional: true });
      if (formatArg !== undefined && !EXPORT_FORMATS.includes(formatArg.toLowerCase())) throw new GradeError('TYPE_INVALID', `unsupported format "${formatArg}"`, { remediation: `Use one of: ${EXPORT_FORMATS.join(', ')}` });
      const longEdgeArg = needInt(args, 'longEdge', { optional: true });
      const qualityArg = needInt(args, 'quality', { optional: true });
      const orientationArg = needString(args, 'orientation', { optional: true });
      if (orientationArg !== undefined && !['auto', 'portrait', 'landscape', 'given'].includes(orientationArg)) throw new GradeError('TYPE_INVALID', 'orientation must be auto, portrait, landscape or given');
      const colorSpace = needString(args, 'colorSpace', { optional: true });
      if (colorSpace !== undefined && !['srgb', 'displayP3', 'adobeRgb', 'proPhoto', 'rec2020'].includes(colorSpace)) throw new GradeError('TYPE_INVALID', `unsupported colorSpace "${colorSpace}"`);
      const bitDepth = needInt(args, 'bitDepth', { optional: true });
      const outName = needString(args, 'outName', { optional: true });
      const overwrite = args.overwrite === true;
      const confirm = args.confirm === true;
      const cropRectArg = args.cropRect !== undefined ? parseCropRect(args.cropRect) : undefined;
      const resolvedBase = resolveExportPreset({ preset: presetArg, aspect: aspectArg, longEdge: longEdgeArg, format: formatArg, quality: qualityArg });
      const aspect = validateAspect(resolvedBase.aspect);
      const orientation = orientationArg ?? resolvedBase.orientation;
      const resolved = { ...resolvedBase, aspect, orientation };
      const a = adapter();
      const snap = await a.ensurePhoto({ photoId, expectedRevision });
      const sess = runtime.session(snap.photo.id);
      const resolvedFace = await resolveFace({ a, sess, photoId: snap.photo.id, expectedRevision: snap.revision, autoDetect: true });
      const face = resolvedFace.face;
      const hasFace = Boolean(face);
      const width = snap.photo.width;
      const height = snap.photo.height;
      const presetInfo = { id: resolved.id, label: resolved.label, aspect, orientation, longEdge: resolved.longEdge, format: resolved.format, quality: resolved.quality };
      let suggestion = null;
      let chosenRect = cropRectArg;
      let facePixelWidth = null;
      let effectiveLongEdge = resolved.longEdge;
      let containsFace = true;
      let warnings = [];
      if (hasFace) {
        suggestion = suggestCrop(face.rect, aspect, { width, height, orientation });
        if (!chosenRect) chosenRect = suggestion.rect;
        const [x0, y0, x1, y1] = chosenRect;
        containsFace = face.rect.x0 >= x0 - 1e-6 && face.rect.x1 <= x1 + 1e-6 && face.rect.y0 >= y0 - 1e-6 && face.rect.y1 <= y1 + 1e-6;
        const cropW = (x1 - x0) * width;
        const cropH = (y1 - y0) * height;
        const faceW = (face.rect.x1 - face.rect.x0) * width;
        effectiveLongEdge = resolved.longEdge > 0 ? Math.min(resolved.longEdge, Math.round(Math.max(cropW, cropH))) : 0;
        facePixelWidth = finalFacePixelWidth({ cropPixel: { cropWidth: cropW, cropHeight: cropH, faceWidth: faceW }, longEdge: effectiveLongEdge });
        warnings = portraitWarnings({ facePixelWidth, cropContainsFace: containsFace, cropWarnings: cropRectArg ? [] : (suggestion.warnings ?? []) });
        if (cropRectArg) {
          const chosenAspect = cropW / cropH;
          const targetAspect = suggestion.aspect[0] / suggestion.aspect[1];
          if (Math.abs(chosenAspect - targetAspect) / targetAspect > 0.02) warnings.push(`手动 cropRect 的宽高比约为 ${chosenAspect.toFixed(3)}，与请求的 ${suggestion.aspect[0]}:${suggestion.aspect[1]}（${targetAspect.toFixed(3)}）不一致。`);
        }
      } else {
        warnings.push(resolvedFace.detectError === 'FACE_MODEL_MISSING'
          ? 'YuNet 人脸模型未安装，无法根据人脸给出构图建议；可手动提供 cropRect，或确认后按当前画面直接导出。'
          : '未检测到人脸，无法根据人脸给出构图建议；可手动提供 cropRect，或确认后按当前画面直接导出。');
        if (cropRectArg) {
          const [aw, ah] = applyOrientation(aspect, orientation, width, height);
          const chosenAspect = ((cropRectArg[2] - cropRectArg[0]) * width) / ((cropRectArg[3] - cropRectArg[1]) * height);
          if (Math.abs(chosenAspect - aw / ah) / (aw / ah) > 0.02) warnings.push(`手动 cropRect 的宽高比约为 ${chosenAspect.toFixed(3)}，与请求的 ${aw}:${ah}（${(aw / ah).toFixed(3)}）不一致。`);
          effectiveLongEdge = resolved.longEdge > 0 ? Math.min(resolved.longEdge, Math.round(Math.max((cropRectArg[2] - cropRectArg[0]) * width, (cropRectArg[3] - cropRectArg[1]) * height))) : 0;
        }
      }
      const base = { photoId: snap.photo.id, revision: snap.revision, exported: false, applied: false, portrait: hasFace, faceKnown: hasFace, preset: presetInfo, suggestion, cropRect: chosenRect ?? null, facePixelWidth, effectiveLongEdge, warnings };
      if (!confirm) {
        runtime.log({ tool: 'grade_portrait_export', photoId: snap.photo.id, revision: snap.revision, exported: false, confirmed: false, preset: resolved.id, faceKnown: hasFace });
        return { ...base, note: chosenRect ? '建议/所选裁剪框尚未应用，也没有导出任何文件。把 cropRect 给用户确认后，用 confirm:true 再次调用即可按该裁剪导出。' : '未指定裁剪框，也没有导出任何文件。请确认是否按当前画面直接导出（confirm:true），或提供 cropRect。' };
      }
      if (chosenRect) {
        const exported = await a.exportPhotoWithCrop({ photoId: snap.photo.id, expectedRevision: snap.revision, cropRect: chosenRect, format: resolved.format, longEdge: resolved.longEdge, quality: resolved.quality, colorSpace, bitDepth, outName, overwrite });
        const outLong = Math.max(exported.files[0]?.width ?? 0, exported.files[0]?.height ?? 0);
        if (resolved.longEdge > 0 && outLong > 0 && outLong < resolved.longEdge - 1) warnings.push(`成品长边为 ${outLong} 像素，低于预设的 ${resolved.longEdge}：LightCraft 导出不会放大超过裁剪后的原始像素。`);
        runtime.log({ tool: 'grade_portrait_export', photoId: exported.photoId, revision: exported.revision, exported: true, confirmed: true, preset: resolved.id, faceKnown: hasFace, files: exported.files.length });
        return { ...base, exported: true, applied: true, revision: exported.revision, files: exported.files, crop: { rect: chosenRect, temporary: true, restored: true }, note: '已按裁剪框临时导出并完整恢复原裁剪/编辑状态；导出文件位于 exports/ 沙箱内。' };
      }
      const exported = await a.exportPhoto({ photoId: snap.photo.id, expectedRevision: snap.revision, format: resolved.format, longEdge: resolved.longEdge, quality: resolved.quality, colorSpace, bitDepth, outName, overwrite });
      runtime.log({ tool: 'grade_portrait_export', photoId: exported.photoId, revision: exported.revision, exported: true, confirmed: true, preset: resolved.id, faceKnown: hasFace, files: exported.files.length });
      return { ...base, exported: true, applied: false, revision: exported.revision, files: exported.files, crop: null, note: '未提供裁剪框，已按当前画面直接导出（未改变裁剪）。导出文件位于 exports/ 沙箱内。' };
    },
  ));

  // ---------- 0.4.0: AI 看图评审 ----------
  function reviewSettings() {
    const c = runtime.config.review ?? {};
    const clampInt = (v, d, lo, hi) => (Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : d);
    return {
      enabled: c.enabled === true,
      previewLongEdge: clampInt(c.previewLongEdge, 768, 256, 1024),
      maxPerSession: clampInt(c.maxPerSession, 3, 1, 10),
      ttlMs: clampInt(c.ttlMinutes, 10, 1, 120) * 60000,
    };
  }
  function expireReviews(sess) {
    const ttl = reviewSettings().ttlMs;
    for (const id of sess.reviewOrder ?? []) {
      const rec = sess.reviews?.get(id);
      if (rec?.status === 'awaiting' && Date.now() - Date.parse(rec.createdAt) > ttl) rec.status = 'expired';
    }
  }
  function reviewUsed(sess) {
    let n = 0;
    for (const id of sess.reviewOrder ?? []) {
      const rec = sess.reviews?.get(id);
      if (rec && rec.status !== 'cancelled' && rec.status !== 'expired') n++;
    }
    return n;
  }
  function reviewRecord(rec) {
    return { reviewId: rec.id, photoId: rec.photoId, revision: rec.revision, createdAt: rec.createdAt, submittedAt: rec.submittedAt ?? null, status: rec.status, stale: rec.status === 'stale', question: rec.question ?? null, scope: rec.scope ?? 'overall', review: rec.review ?? null };
  }
  function imageMeta(role, file) {
    let width = null, height = null;
    try {
      const buf = fs.readFileSync(file);
      if (buf[0] === 0x89 && buf[1] === 0x50) { width = buf.readUInt32BE(16); height = buf.readUInt32BE(20); }
      else if (buf[0] === 0xff && buf[1] === 0xd8) {
        let i = 2;
        while (i + 9 < buf.length) {
          if (buf[i] !== 0xff) { i++; continue; }
          const m = buf[i + 1];
          if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) { height = buf.readUInt16BE(i + 5); width = buf.readUInt16BE(i + 7); break; }
          i += 2 + buf.readUInt16BE(i + 2);
        }
      }
    } catch {}
    return { role, path: file, mime: file.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg', width, height };
  }

  tools.push(tool(
    'grade_ai_review',
    '【AI 看图评审】Structured, advisory review by the current conversation model. Disabled by default (set config review.enabled:true). Flow: action:start returns a review packet (reviewId, small preview paths, metrics, rubric, strict response schema); call DSH read_image on images[].path to actually look; then action:submit with the exact schema {verdict,confidence,summary,strengths,issues,suggestions}. Review is advisory only and NEVER changes the photo. Also supports action get/list/cancel. Requires review.enabled and a session budget (default 3).',
    params({
      action: S.str('start | submit | get | list | cancel', { enum: ['start', 'submit', 'get', 'list', 'cancel'] }),
      expectedRevision: S.str('Required for start: the current revision token.'),
      photoId: S.int('Optional active photo id guard.'),
      question: S.str('Optional user question/style intent, max 200 characters.'),
      scope: S.str('overall | skin | style (default overall).', { enum: ['overall', 'skin', 'style'] }),
      reviewId: S.str('Review id returned by start (for submit/get/cancel).'),
      review: S.obj('Structured review object: {verdict, confidence, summary, strengths?, issues?, suggestions?}. Unknown fields are rejected.'),
    }, ['action']),
    async (args) => {
      const action = needString(args, 'action');
      if (!['start', 'submit', 'get', 'list', 'cancel'].includes(action)) throw new GradeError('TYPE_INVALID', 'action must be start | submit | get | list | cancel');
      const cfg = reviewSettings();
      if (action === 'start') {
        if (!cfg.enabled) {
          throw new GradeError('REVIEW_DISABLED', 'AI 看图评审默认关闭（review.enabled 未开启）。', {
            remediation: '在 dsh-lightcraft-ai 插件配置里设置 review: { enabled: true } 后重试；开启后预览图会随当前 DSH 对话进入你的模型路由。',
          });
        }
        const expectedRevision = needString(args, 'expectedRevision');
        const photoId = needInt(args, 'photoId', { optional: true });
        const questionRaw = args.question === undefined ? '' : needString(args, 'question');
        const scope = args.scope === undefined ? 'overall' : needString(args, 'scope');
        if (!['overall', 'skin', 'style'].includes(scope)) throw new GradeError('TYPE_INVALID', 'scope must be overall | skin | style');
        if (questionRaw.length > 200) throw new GradeError('VALUE_OUT_OF_RANGE', 'question must be at most 200 characters');
        const a = adapter();
        const snap = await a.ensurePhoto({ photoId, expectedRevision });
        const sess = runtime.session(snap.photo.id);
        expireReviews(sess);
        const active = (sess.reviewOrder ?? []).map((id) => sess.reviews.get(id)).find((r) => r?.status === 'awaiting');
        if (active) throw new GradeError('REVIEW_ACTIVE_EXISTS', `a review is already awaiting submission: ${active.id}`, { details: { reviewId: active.id }, remediation: 'Submit it or cancel it before starting another.' });
        if (reviewUsed(sess) >= cfg.maxPerSession) throw new GradeError('REVIEW_BUDGET_EXHAUSTED', `AI 看图评审本会话已用完 ${cfg.maxPerSession} 次预算。`, { remediation: '先用 cancel 释放未用的评审，或下次会话再试。' });
        const reviewId = `rv-${randomUUID().replace(/-/g, '').slice(0, 12)}`;
        const createdAt = new Date().toISOString();
        let preview;
        try {
          preview = await buildPreview({ photoId: snap.photo.id, expectedRevision: snap.revision, compareWith: sess.baseline ? 'baseline' : 'none', longEdge: cfg.previewLongEdge });
        } catch (error) { throw error; }
        try { runtime.prunePreviews(); } catch {}
        const images = [imageMeta('after', preview.after.path)];
        if (preview.before?.path) images.push(imageMeta('before', preview.before.path));
        const rec = { id: reviewId, photoId: snap.photo.id, revision: snap.revision, createdAt, question: questionRaw.trim() || null, scope, status: 'awaiting', review: null };
        sess.reviews.set(reviewId, rec);
        sess.reviewOrder.push(reviewId);
        let measured = null;
        try { measured = await a.measure({ photoId: snap.photo.id, size: runtime.config.measureSize ?? 256 }); } catch {}
        const instructions = buildReviewInstructions({ question: questionRaw, scope });
        runtime.log({ tool: 'grade_ai_review', action: 'start', photoId: snap.photo.id, revision: snap.revision, reviewId, enabled: true });
        return {
          reviewId, createdAt, revision: snap.revision, photoId: snap.photo.id, images,
          metrics: measured ? summarizeMetrics(measured.metrics) : null,
          evaluation: sess.lastEvaluation?.evaluation ? { pass: sess.lastEvaluation.evaluation.pass ?? null, verdict: sess.lastEvaluation.evaluation.verdict ?? null, loss: sess.lastEvaluation.evaluation.loss ?? null } : null,
          rubric: { questions: instructions.questions, forbidden: instructions.forbidden, verdictMeaning: instructions.verdictMeaning },
          responseSchema: instructions.responseShape,
          budget: { used: reviewUsed(sess), max: cfg.maxPerSession },
          advisory: true, generatedBy: 'conversation-model',
          privacyNotice: `AI 看图评审已开启：这张 ≤${cfg.previewLongEdge}px 的生成预览会随当前 DSH 对话进入你选择的模型路由（插件不额外上传、不读原图/EXIF）。`,
          note: '请先对 images[].path 调用 DSH 内置 read_image 真看图，再用 action:submit 提交严格 schema 的评审。评审只是建议，不会自动改图；若要调整仍走 grade_plan_check → grade_apply。',
        };
      }
      if (action === 'submit') {
        const reviewId = needString(args, 'reviewId');
        let found = null, foundSess = null;
        for (const s of runtime.sessions.values()) if (s.reviews?.has(reviewId)) { found = s.reviews.get(reviewId); foundSess = s; break; }
        if (!found) throw new GradeError('REVIEW_NOT_FOUND', `review ${reviewId} not found in this session memory`, { remediation: 'Call grade_ai_review action:start first.' });
        expireReviews(foundSess);
        if (found.status === 'submitted') throw new GradeError('REVIEW_ALREADY_SUBMITTED', 'this review has already been submitted');
        if (found.status === 'cancelled') throw new GradeError('REVIEW_NOT_FOUND', 'this review was cancelled');
        if (found.status === 'expired') throw new GradeError('REVIEW_STALE', 'this review has expired', { remediation: 'Call grade_ai_review action:start again.' });
        try {
          const st = await adapter().status();
          const same = st?.photo?.id === found.photoId && st?.revision === found.revision;
          if (!same) { found.status = 'stale'; throw new GradeError('REVIEW_STALE', 'the photo revision changed since this review started', { remediation: 'Call grade_ai_review action:start again for the current revision.' }); }
        } catch (error) { if (error instanceof GradeError && error.code === 'REVIEW_STALE') throw error; throw error; }
        const normalized = validateReview(args.review);
        found.review = normalized; found.submittedAt = new Date().toISOString(); found.status = 'submitted';
        runtime.log({ tool: 'grade_ai_review', action: 'submit', photoId: found.photoId, revision: found.revision, reviewId, ...reviewLogCounts(normalized) });
        return { reviewId, accepted: true, review: normalized, stale: false, advisory: true, generatedBy: 'conversation-model', note: '评审已记录为建议；不会自动改图。若要采纳某个方向，仍走 grade_plan_check → grade_apply。' };
      }
      if (action === 'get') {
        const reviewId = needString(args, 'reviewId');
        let found = null, foundSess = null;
        for (const s of runtime.sessions.values()) if (s.reviews?.has(reviewId)) { found = s.reviews.get(reviewId); foundSess = s; break; }
        if (!found) throw new GradeError('REVIEW_NOT_FOUND', `review ${reviewId} not found`);
        expireReviews(foundSess);
        try { const st = await adapter().status(); if (found.status === 'submitted' && (st?.photo?.id !== found.photoId || st?.revision !== found.revision)) found.status = 'stale'; } catch {}
        return reviewRecord(found);
      }
      if (action === 'list') {
        const out = [];
        let cur = null; try { cur = await adapter().status(); } catch {}
        for (const s of runtime.sessions.values()) {
          expireReviews(s);
          for (const id of [...(s.reviewOrder ?? [])].reverse()) {
            const r = s.reviews.get(id); if (!r) continue;
            if (r.status === 'submitted' && (cur?.photo?.id !== r.photoId || cur?.revision !== r.revision)) r.status = 'stale';
            out.push(reviewRecord(r));
          }
        }
        return { count: out.length, reviews: out.slice(0, 20) };
      }
      // cancel
      const reviewId = needString(args, 'reviewId');
      let found = null, foundSess = null;
      for (const s of runtime.sessions.values()) if (s.reviews?.has(reviewId)) { found = s.reviews.get(reviewId); foundSess = s; break; }
      if (!found) throw new GradeError('REVIEW_NOT_FOUND', `review ${reviewId} not found`);
      expireReviews(foundSess);
      if (found.status === 'submitted') throw new GradeError('REVIEW_NOT_CANCELLABLE', 'a submitted review cannot be cancelled');
      found.status = 'cancelled'; found.cancelledAt = new Date().toISOString();
      runtime.log({ tool: 'grade_ai_review', action: 'cancel', reviewId });
      return { reviewId, status: 'cancelled' };
    },
  ));

  return tools;
}
