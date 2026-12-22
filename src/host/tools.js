import fs from 'node:fs';
import path from 'node:path';
import { GradeError, formatError, assertFiniteNumber } from '../core/errors.js';
import { canonicalize, revisionOf, sha256Hex } from '../core/canonical.js';
import { evaluate, validateTarget, TARGET_KEYS } from '../core/evaluate.js';
import { planNextStep } from '../core/optimizer.js';
import { listLooks, getLook, lookTarget, recommendLooks, listDirectorPalettes, scoreLook, loadLookLibrary } from '../core/aesthetics.js';
import { diffControls, validateRecipe, recipeIdFor, recipeSummary, RECIPE_SCHEMA } from '../core/recipe.js';
import { loadCalibration, saveCalibration, calibrationPath, reliableGains, mergeGain, emptyCalibration } from '../core/calibration.js';
import { PLUGIN_VERSION } from '../runtime.js';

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

  async function runOptimize({ photoId, expectedRevision, target, maxIterations, toolName, labelPrefix, logExtra = {} }) {
    const a = adapter();
    const startSnap = await a.ensurePhoto({ photoId, expectedRevision });
    const sess = runtime.session(startSnap.photo.id);
    let current = await a.measure({ photoId: startSnap.photo.id });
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
        current = await a.measure({ photoId: startSnap.photo.id });
        evaluation = evaluate(current.metrics, target);
        const metricAfter = current.metrics[next.metric];
        const metricBefore = previousMetrics[next.metric];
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
      current = await a.measure({ photoId: startSnap.photo.id });
      evaluation = evaluate(current.metrics, target);
      bestRestored = true;
    }
    const candidate = { revision: current.revision, loss: evaluation.loss, metrics: current.metrics, evaluation: { verdict: evaluation.verdict, pass: evaluation.pass, loss: evaluation.loss }, develop: best.revision === current.revision ? best.develop : structuredClone(best.develop), at: new Date().toISOString() };
    if (!sess.best || best.loss < sess.best.loss) sess.best = candidate;
    sess.lastEvaluation = candidate;
    if (Object.keys(learned).length) writeCalibration(learned);
    runtime.log({ tool: toolName, ...logExtra, photoId: startSnap.photo.id, startRevision: expectedRevision, finalRevision: current.revision, iterations: steps.length, stoppedReason, pass: evaluation.pass, bestRestored, calibrationEntries: Object.keys(learned).length });
    return { photoId: startSnap.photo.id, startRevision: expectedRevision, finalRevision: current.revision, startMetrics, finalMetrics: current.metrics, evaluation, steps, iterations: steps.length, maxIterations, stoppedReason, bestRestored, bestLoss: best.loss, calibration: { usedEntries: usedStored, learnedEntries: Object.keys(learned).length } };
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
    'List the built-in aesthetic look library (20 curated looks across cinematic, film, portrait, landscape, mood, experimental, minimal, documentary and seasonal families). Return compact previews with id, names, family, tags, summary and palette name. Use grade_look_get for one full entry and grade_look_recommend to rank looks for the active photo.',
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
      const recommendations = recommendLooks(measured.metrics, { intent: context, family, limit: limit ?? 5 });
      runtime.log({ tool: 'grade_look_recommend', photoId: measured.photoId, revision: measured.revision, top: recommendations[0]?.id ?? null });
      return {
        photoId: measured.photoId, revision: measured.revision, currentMetrics: measured.metrics,
        intent: intent || null, context, recommendations,
        note: 'matchScore = closeness of current metrics to the look guidance (0-100), not a judgment of photographic quality. Targets are soft; measure and review the result.',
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
      runtime.log({ tool: 'grade_measure', photoId: result.photoId, revision: result.revision, size: result.size, baselineRecorded: recorded });
      return { ...result, baselineRecorded: recorded, hasBaseline: true };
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
      const evaluation = evaluate(measured.metrics, target);
      const sess = runtime.session(measured.photoId);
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
      sess.lastEvaluation = candidate;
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
    }, ['expectedRevision', 'ops']),
    async (args) => {
      const expectedRevision = needString(args, 'expectedRevision');
      const ops = args.ops;
      const photoId = needInt(args, 'photoId', { optional: true });
      const label = needString(args, 'label', { optional: true });
      const dryRun = args.dryRun === true;
      const r = await adapter().applyEdits({ photoId, expectedRevision, ops, label, dryRun });
      runtime.log({ tool: 'grade_apply', photoId: r.photoId, revisionBefore: expectedRevision, revisionAfter: r.revision, dryRun, diff: r.diff ?? r.plan });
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
      runtime.log({ tool: 'grade_auto', photoId: r.photoId, revisionAfter: r.revision, changed: r.changed });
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
      const a = adapter();
      const snap = await a.ensurePhoto({ photoId, expectedRevision });
      const sess = runtime.session(snap.photo.id);
      const target = sess[to];
      if (!target) {
        throw new GradeError(to === 'baseline' ? 'NO_SESSION_BASELINE' : 'NO_SESSION_BEST', `no ${to} candidate is recorded for photo ${snap.photo.id}`, {
          remediation: to === 'baseline' ? 'Call grade_measure at least once for this photo in this session.' : 'Call grade_evaluate at least once for this photo in this session.',
        });
      }
      const r = await a.applyDevelop({ photoId: snap.photo.id, expectedRevision, develop: target.develop, label: `AI rollback to ${to}` });
      if (to === 'baseline') sess.best = null;
      runtime.log({ tool: 'grade_rollback', photoId: r.photoId, to, revisionBefore: expectedRevision, revisionAfter: r.revision });
      return { ...r, restoredTo: to };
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
    }, ['expectedRevision', 'target']),
    async (args) => {
      const expectedRevision = needString(args, 'expectedRevision');
      const target = needObject(args, 'target');
      validateTarget(target);
      const photoId = needInt(args, 'photoId', { optional: true });
      const requestedMax = needInt(args, 'maxIterations', { optional: true });
      const maxIterations = Math.max(1, Math.min(12, requestedMax ?? runtime.config.maxIterations ?? 6));
      const r = await runOptimize({ photoId, expectedRevision, target, maxIterations, toolName: 'grade_optimize', labelPrefix: 'AI optimize' });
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
      const result = await runOptimize({ photoId, expectedRevision, target, maxIterations, toolName: 'grade_look_apply', labelPrefix: `Look ${look.id}`, logExtra: { lookId: look.id } });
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
      runtime.log({ tool: 'grade_recipe_apply', photoId: r.photoId, recipeId: recipe.id ?? null, revisionAfter: r.revision });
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

  return tools;
}
