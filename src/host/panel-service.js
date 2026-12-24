import fs from 'node:fs';
import path from 'node:path';
import { GradeError } from '../core/errors.js';
import { canonicalize } from '../core/canonical.js';

export const PANEL_SCHEMA = 'dsh-lightcraft.panel/v2';
export const PANEL_WIRE_SCHEMA = 'dsh-lightcraft.panel-wire/v1';

export const PANEL_HISTORY_LIMIT = 20;
export const PANEL_PREVIEW_MAX_SIDE = 512;
export const PANEL_PREVIEW_MIN_SIDE = 128;
export const PANEL_PREVIEW_MAX_EDGE = 1024;
export const PANEL_PREVIEW_MAX_BYTES = 300 * 1024;
export const PANEL_PREVIEW_TOTAL_MAX_BYTES = 500 * 1024;
const PANEL_SNAPSHOT_CACHE_MS = 500;

const PANEL_ERROR_MESSAGES = {
  ENGINE_UNREACHABLE: 'LightCraft 未连接；按 README 的 MCP 开关检查后重试。',
  NO_PHOTO: '先在 LightCraft 选中一张照片。',
  REVISION_CONFLICT: '照片已被改动，已刷新。',
  NO_SESSION_BASELINE: '暂无基线，请先让助手运行 grade_measure 建立基线。',
  NO_SESSION_BEST: '暂无最佳候选。',
  PANEL_ACTION_UNKNOWN: '不支持的面板操作。',
  TYPE_INVALID: '请求参数无效，请刷新面板后重试。',
};

const METRIC_FIELDS = [
  'lumaMean', 'lumaMedian', 'lumaP5', 'lumaP95', 'lumaSpread', 'shadowClip', 'highlightClip',
  'clippedWhite', 'clippedBlack', 'rMean', 'gMean', 'bMean', 'colorCastRB', 'colorCastGM',
  'skinShare', 'vectorscopeReach',
];

function finite(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

/** A tiny, JSON-safe summary of a grade_measure metrics object (no pixel data). */
export function summarizeMetrics(metrics) {
  if (!metrics || typeof metrics !== 'object') return null;
  const out = {};
  for (const k of METRIC_FIELDS) if (finite(metrics[k])) out[k] = metrics[k];
  if (metrics.skin && typeof metrics.skin === 'object') {
    const s = metrics.skin;
    out.skin = { status: s.status ?? null };
    for (const k of ['score', 'band', 'bandLabel']) if (s[k] !== undefined) out.skin[k] = s[k];
  }
  return out;
}

export function deltaMetrics(current, baseline) {
  if (!current || !baseline) return null;
  const out = {};
  for (const k of METRIC_FIELDS) {
    if (finite(current[k]) && finite(baseline[k])) out[k] = Math.round((current[k] - baseline[k]) * 1e6) / 1e6;
  }
  return out;
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function cloneJson(v) {
  if (v === undefined) return null;
  try { return JSON.parse(JSON.stringify(v)); } catch { return String(v); }
}

/** Leaf-level diff from a baseline develop snapshot to the current one. */
export function diffDevelop(baseline, current, labels = {}) {
  if (!baseline || !current) return [];
  const out = [];
  const walk = (a, b, p) => {
    if (a === b) return;
    if (isPlainObject(a) && isPlainObject(b)) {
      const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
      for (const k of keys) walk(a[k], b[k], p ? `${p}.${k}` : k);
      return;
    }
    if (Array.isArray(a) && Array.isArray(b) && JSON.stringify(a) === JSON.stringify(b)) return;
    if (!isPlainObject(a) && !isPlainObject(b) && !Array.isArray(a) && !Array.isArray(b) && a === b) return;
    out.push({ control: p || '(root)', label: labels[p] ?? p ?? '(root)', before: cloneJson(a), after: cloneJson(b) });
  };
  walk(baseline, current, '');
  return out.slice(0, 100);
}

export function compactEvaluation(evaluation) {
  if (!evaluation || typeof evaluation !== 'object') return null;
  return {
    pass: evaluation.pass === true,
    verdict: evaluation.verdict ?? null,
    loss: finite(evaluation.loss) ? evaluation.loss : null,
    summary: evaluation.summary ?? (evaluation.pass === true ? 'pass' : evaluation.verdict ?? 'evaluated'),
    checks: Array.isArray(evaluation.checks) ? evaluation.checks.slice(0, 30) : [],
  };
}

function previewRefFromFile(file, runtime) {
  try {
    if (!file) return null;
    const resolved = path.resolve(String(file));
    const previewsRoot = runtime?.dirs?.previews ? path.resolve(runtime.dirs.previews) : null;
    if (!previewsRoot) return null;
    const rel = path.relative(previewsRoot, resolved);
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
    if (!fs.existsSync(resolved)) return null;
    const stat = fs.statSync(resolved);
    if (!stat.isFile() || stat.size === 0 || stat.size > PANEL_PREVIEW_MAX_BYTES) return null;
    return { path: resolved, bytes: stat.size };
  } catch { return null; }
}

function previewEdge(runtime) {
  const raw = runtime.config?.panel?.previewLongEdge;
  const n = finite(raw) ? Math.round(raw) : PANEL_PREVIEW_MAX_SIDE;
  return Math.max(PANEL_PREVIEW_MIN_SIDE, Math.min(PANEL_PREVIEW_MAX_EDGE, n));
}

const labelCache = new WeakMap();
async function controlLabels(adapter) {
  const hit = labelCache.get(adapter);
  if (hit) return hit;
  const labels = {};
  try {
    if (typeof adapter.catalog === 'function') {
      const cat = await adapter.catalog({});
      for (const c of cat?.controls ?? []) {
        if (c && typeof c.id === 'string' && typeof c.label === 'string' && c.label) labels[c.id] = c.label;
      }
    }
  } catch { return {}; }
  if (Object.keys(labels).length) labelCache.set(adapter, labels);
  return labels;
}

const snapshotCache = new WeakMap();

function emptySnapshot(extra = {}) {
  return {
    schema: PANEL_SCHEMA,
    generatedAt: new Date().toISOString(),
    sessionId: null,
    state: 'engine_unreachable',
    engine: { mode: 'unknown', reachable: false },
    photo: null,
    revision: null,
    baseline: null,
    metrics: { current: null, baseline: null, delta: null },
    evaluation: null,
    diff: [],
    history: [],
    candidate: null,
    preview: { current: null, baseline: null, maxSide: PANEL_PREVIEW_MAX_SIDE },
    warnings: [],
    ...extra,
  };
}

function unreachableSnapshot(runtime, sessionId) {
  return emptySnapshot({
    sessionId,
    state: 'engine_unreachable',
    engine: { mode: runtime.config?.mode ?? 'unknown', reachable: false },
    error: {
      code: 'ENGINE_UNREACHABLE',
      message: PANEL_ERROR_MESSAGES.ENGINE_UNREACHABLE,
      remediation: '检查 LightCraft 的 MCP 开关与插件配置后重试。',
    },
  });
}

/**
 * Build a JSON-safe panel snapshot for the active photo.
 * Read-only: it may call adapter.status()/measure()/renderPreview()/catalog() but never apply edits.
 * Results are cached per runtime for 500ms keyed by session, photo, revision and session-state counters.
 */
export async function buildPanelSnapshot(runtime, options = {}) {
  const sessionId = typeof options?.sessionId === 'string' ? options.sessionId : null;
  let status;
  try {
    status = await runtime.ensureAdapter().status();
  } catch {
    return unreachableSnapshot(runtime, sessionId);
  }
  if (!status || status.reachable === false) return unreachableSnapshot(runtime, sessionId);
  if (!status.photo) {
    return emptySnapshot({
      sessionId,
      state: 'no_photo',
      engine: { mode: status.mode ?? runtime.config?.mode ?? 'unknown', reachable: true, version: status.engine?.version ?? null },
      error: { code: 'NO_PHOTO', message: PANEL_ERROR_MESSAGES.NO_PHOTO, remediation: '在 LightCraft 中选中一张照片后点刷新。' },
    });
  }
  const a = runtime.ensureAdapter();
  const photo = status.photo;
  const sess = runtime.session(photo.id);
  const cacheKey = [
    sessionId ?? '', photo.id, status.revision ?? '', sess.activity.length,
    sess.activity[sess.activity.length - 1]?.id ?? '',
    sess.baseline ? `b:${sess.baseline.revision ?? ''}` : '',
    sess.best ? `x:${sess.best.revision ?? ''}:${sess.best.at ?? ''}` : '',
    sess.lastEvaluation ? `e:${sess.lastEvaluation.at ?? sess.lastEvaluation.revision ?? ''}` : '',
  ].join('|');
  const cached = snapshotCache.get(runtime);
  if (cached && cached.key === cacheKey && Date.now() - cached.at < PANEL_SNAPSHOT_CACHE_MS) return cached.snapshot;

  const base = sess.baseline ?? null;
  let measured = null;
  try { measured = await a.measure({ photoId: photo.id, size: runtime.config.measureSize ?? 256 }); } catch {}
  let current = measured?.metrics ? summarizeMetrics(measured.metrics) : null;
  if (current && !current.skin && sess.lastSkin?.skin) {
    const s = sess.lastSkin.skin;
    current = { ...current, skin: { status: s.status ?? null, ...(s.score !== undefined ? { score: s.score } : {}), ...(s.band !== undefined ? { band: s.band } : {}), ...(s.bandLabel !== undefined ? { bandLabel: s.bandLabel } : {}) } };
  }
  const baselineMetrics = base?.metrics ? summarizeMetrics(base.metrics) : null;
  let snapshot;
  try {
    const snap = await a.ensurePhoto({ photoId: photo.id, expectedRevision: status.revision });
    let diff = [];
    try {
      if (base?.develop) diff = diffDevelop(base.develop, snap.photo.develop, await controlLabels(a));
    } catch {}
    const edge = previewEdge(runtime);
    let preview = { current: null, baseline: null, maxSide: edge };
    const warnings = [];
    try {
      const curPath = await a.renderPreview({ photo: snap.photo, revision: snap.revision, longEdge: edge });
      const curRef = previewRefFromFile(curPath, runtime);
      if (curPath && !curRef) preview.unavailable = true;
      let baseRef = null;
      if (base?.develop && canonicalize(base.develop) !== canonicalize(snap.photo.develop)) {
        const beforePath = await a.withTemporaryDevelop({
          photoId: photo.id, expectedRevision: snap.revision, develop: base.develop,
          fn: () => a.renderPreview({ photo: snap.photo, revision: snap.revision, longEdge: edge }),
        });
        baseRef = previewRefFromFile(beforePath, runtime);
        if (beforePath && !baseRef) preview.unavailable = true;
      }
      const total = (curRef?.bytes ?? 0) + (baseRef?.bytes ?? 0);
      if (total > PANEL_PREVIEW_TOTAL_MAX_BYTES) {
        preview = { current: null, baseline: null, maxSide: edge, unavailable: true };
      } else {
        preview.current = curRef ? curRef.path : null;
        preview.baseline = baseRef ? baseRef.path : null;
      }
      if (preview.unavailable) warnings.push('preview-unavailable');
    } catch {
      preview = { current: null, baseline: null, maxSide: edge, unavailable: true };
      warnings.push('preview-unavailable');
    }
    const ev = sess.lastEvaluation?.evaluation ?? sess.lastEvaluation ?? null;
    snapshot = emptySnapshot({
      sessionId,
      state: base ? 'ok' : 'no_baseline',
      engine: { mode: status.mode ?? runtime.config?.mode ?? 'unknown', reachable: true, version: status.engine?.version ?? null },
      photo: { id: photo.id, filename: photo.filename ?? null, width: photo.width ?? null, height: photo.height ?? null, process: photo.process ?? null },
      revision: status.revision ?? null,
      baseline: base ? { revision: base.revision ?? null, recordedAt: base.recordedAt ?? null } : null,
      metrics: { current, baseline: baselineMetrics, delta: deltaMetrics(current, baselineMetrics) },
      evaluation: compactEvaluation(ev),
      diff,
      history: Array.isArray(sess.activity) ? sess.activity.slice(-PANEL_HISTORY_LIMIT) : [],
      candidate: sess.best ? { kind: 'best', revision: sess.best.revision ?? null, loss: finite(sess.best.loss) ? sess.best.loss : null, metrics: summarizeMetrics(sess.best.metrics) } : null,
      preview,
      warnings,
    });
    try { runtime.prunePreviews?.(); } catch {}
    snapshotCache.set(runtime, { key: cacheKey, at: Date.now(), snapshot });
    return snapshot;
  } catch (error) {
    return emptySnapshot({
      sessionId,
      state: 'engine_unreachable',
      engine: { mode: status.mode ?? runtime.config?.mode ?? 'unknown', reachable: true, version: status.engine?.version ?? null },
      photo: { id: photo.id, filename: photo.filename ?? null, width: photo.width ?? null, height: photo.height ?? null },
      revision: status.revision ?? null,
      error: { code: error instanceof GradeError ? error.code : 'ENGINE_TOOL_ERROR', message: String(error.message ?? error), remediation: error.remediation ?? null },
    });
  }
}

/** Wire view (for Session Projection): snapshot without preview file references or session id. */
export function toPanelWire(snapshot) {
  const { preview, sessionId, ...rest } = snapshot ?? {};
  return { ...rest, schema: PANEL_WIRE_SCHEMA, hasPreview: Boolean(preview?.current) };
}

/**
 * Shared rollback core used by both grade_rollback and the panel action.
 * Applies a stored develop snapshot with expectedRevision guard; returns the apply result.
 */
export async function rollbackTo(runtime, { photoId, expectedRevision, to }) {
  if (!['baseline', 'best'].includes(to)) throw new GradeError('TYPE_INVALID', 'to must be "baseline" or "best"');
  const a = runtime.ensureAdapter();
  const snap = await a.ensurePhoto({ photoId, expectedRevision });
  const sess = runtime.session(snap.photo.id);
  const target = sess[to];
  if (!target) {
    throw new GradeError(to === 'baseline' ? 'NO_SESSION_BASELINE' : 'NO_SESSION_BEST', `no ${to} candidate is recorded for photo ${snap.photo.id}`, {
      remediation: to === 'baseline' ? 'Call grade_measure at least once for this photo in this session.' : 'Call grade_evaluate at least once for this photo in this session.',
    });
  }
  const label = `AI rollback to ${to}`;
  const r = await a.applyDevelop({ photoId: snap.photo.id, expectedRevision, develop: target.develop, label });
  if (to === 'baseline') sess.best = null;
  runtime.log({ tool: 'grade_rollback', photoId: r.photoId, label: r.label ?? label, to, revisionBefore: expectedRevision, revisionAfter: r.revision, diff: r.diff ?? [] });
  return { ...r, restoredTo: to };
}

/** The only write actions allowed from the panel: rollback to baseline/best. */
export async function runPanelAction(runtime, req, options = {}) {
  const action = req?.action;
  if (action !== 'rollback') {
    return { ok: false, code: 'PANEL_ACTION_UNKNOWN', message: PANEL_ERROR_MESSAGES.PANEL_ACTION_UNKNOWN, remediation: '面板只支持回退到基线或最佳候选。' };
  }
  const to = req.to;
  if (!['baseline', 'best'].includes(to)) {
    return { ok: false, code: 'PANEL_ACTION_UNKNOWN', message: '只有 baseline 或 best 可以恢复。', remediation: 'to 只能是 baseline 或 best。' };
  }
  if (typeof req.expectedRevision !== 'string' || !req.expectedRevision) {
    return { ok: false, code: 'TYPE_INVALID', message: 'expectedRevision 必填。', remediation: '请先刷新面板再操作。' };
  }
  try {
    const r = await rollbackTo(runtime, { photoId: req.photoId, expectedRevision: req.expectedRevision, to });
    const snapshot = await buildPanelSnapshot(runtime, options);
    return { ok: true, snapshot, action, restoredTo: to, revision: r.revision };
  } catch (error) {
    if (error instanceof GradeError) {
      let snapshot = null;
      try { snapshot = await buildPanelSnapshot(runtime, options); } catch {}
      return {
        ok: false,
        code: error.code,
        message: PANEL_ERROR_MESSAGES[error.code] ?? error.message,
        remediation: error.remediation ?? null,
        ...(snapshot ? { snapshot } : {}),
      };
    }
    throw error;
  }
}
