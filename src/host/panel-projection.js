import { summarizeMetrics, deltaMetrics, compactEvaluation, PANEL_WIRE_SCHEMA } from './panel-service.js';

export const PANEL_PROJECTION_KEY = 'lightcraftGradingPanel';
export const PANEL_PROJECTION_STATE_VERSION = 2;

const HISTORY_TOOLS = Object.freeze([
  'grade_apply', 'grade_optimize', 'grade_look_apply', 'grade_auto',
  'grade_recipe_apply', 'grade_rollback', 'grade_portrait_workflow',
]);
const CALL_CACHE_LIMIT = 64;
const DIFF_LIMIT = 20;
const HISTORY_LIMIT = 20;

/** Pure initial state. No timestamps: state is a deterministic fold of committed events. */
export function initialPanelState() {
  return {
    schema: PANEL_WIRE_SCHEMA,
    state: 'no_baseline',
    generatedAt: null,
    engine: null,
    photo: null,
    photoId: null,
    revision: null,
    baseline: null,
    metrics: { current: null, baseline: null, delta: null },
    evaluation: null,
    diff: [],
    history: [],
    candidate: null,
    warnings: [],
    _calls: {},
  };
}

function textOf(message) {
  if (!message || !Array.isArray(message.content)) return '';
  return message.content.filter((c) => c && c.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('');
}

function parseResult(message) {
  try {
    const text = textOf(message);
    if (!text) return null;
    return JSON.parse(text);
  } catch { return null; }
}

function photoMeta(photo) {
  if (!photo || typeof photo !== 'object' || !Number.isInteger(photo.id)) return null;
  return {
    id: photo.id,
    filename: photo.filename ?? null,
    width: photo.width ?? null,
    height: photo.height ?? null,
    process: photo.process ?? null,
  };
}

function eventIso(event, fallback) {
  return typeof event.time === 'number' && Number.isFinite(event.time) ? new Date(event.time).toISOString() : fallback;
}

function opCountOf(res) {
  if (Array.isArray(res.diff)) return res.diff.length;
  if (Array.isArray(res.changed)) return res.changed.length;
  if (Number.isInteger(res.iterations)) return res.iterations;
  if (Number.isInteger(res.undoableSteps)) return res.undoableSteps;
  return 0;
}

/**
 * Pure synchronous Session Projection fold over committed DSH session events.
 * Only `tool/call` (to learn the tool name of a pending call) and `tool/result` for
 * `grade_*` tools shape the state; everything else returns the same reference.
 * Time comes from `event.time`, never from the wall clock, so replay and checkpoint
 * restore are deterministic. No previews, face data or per-point skin readings.
 * `grade_session_reset` clears the Host session, so the fold drops its baseline,
 * evaluation, diff, history and candidate as well.
 */
export function applyPanelEvent(state, event) {
  if (!event || typeof event !== 'object') return state;
  if (event.type === 'tool/call') {
    const d = event.data ?? {};
    if (typeof d.name !== 'string' || !d.name.startsWith('grade_') || typeof d.callId !== 'string') return state;
    const calls = { ...(state._calls ?? {}), [d.callId]: d.name };
    const keys = Object.keys(calls);
    if (keys.length > CALL_CACHE_LIMIT) for (const k of keys.slice(0, keys.length - CALL_CACHE_LIMIT)) delete calls[k];
    return { ...state, _calls: calls };
  }
  if (event.type !== 'tool/result') return state;
  const d = event.data ?? {};
  const message = d.message ?? {};
  const callId = message.toolCallId ?? message.source?.callId;
  const name = (callId && (state._calls ?? {})[callId]) || (typeof d.toolName === 'string' ? d.toolName : null);
  if (!name || !name.startsWith('grade_')) return state;
  if (message.isError === true || d.error) return state;
  const res = parseResult(message);
  if (!res || typeof res !== 'object' || Array.isArray(res)) return state;

  const at = eventIso(event, state.generatedAt ?? null);
  const calls = { ...(state._calls ?? {}) };
  if (callId && calls[callId]) delete calls[callId];

  if (name === 'grade_session_reset' && res.cleared === true) {
    const target = Number.isInteger(res.photoId) ? res.photoId : null;
    const otherPhoto = target !== null && Number.isInteger(state.photoId) && target !== state.photoId;
    if (otherPhoto) return { ...state, _calls: calls };
    return {
      ...initialPanelState(),
      generatedAt: at,
      engine: state.engine ?? null,
      photo: state.photo ?? null,
      photoId: state.photoId ?? null,
      revision: state.revision ?? null,
      metrics: { current: state.metrics?.current ?? null, baseline: null, delta: null },
      _calls: calls,
    };
  }

  const switchingPhoto = Number.isInteger(res.photoId) && Number.isInteger(state.photoId) && res.photoId !== state.photoId;
  const base = switchingPhoto ? initialPanelState() : state;
  let photoId = Number.isInteger(res.photoId) ? res.photoId : base.photoId;
  let photo = switchingPhoto ? null : (base.photo ?? null);
  let engine = base.engine ?? null;
  let revision = res.revision ?? res.finalRevision ?? base.revision ?? null;
  let baseline = base.baseline ?? null;
  let metrics = base.metrics ?? { current: null, baseline: null, delta: null };
  let evaluation = base.evaluation ?? null;
  let diff = base.diff ?? [];
  let history = base.history ?? [];
  let candidate = base.candidate ?? null;
  let warnings = switchingPhoto ? [] : (base.warnings ?? []);

  if (name === 'grade_status' && res.reachable === true) {
    engine = {
      mode: typeof res.mode === 'string' ? res.mode : null,
      reachable: true,
      version: res.engine?.version ?? null,
    };
    const p = photoMeta(res.photo);
    if (p) { photoId = p.id; photo = p; }
    revision = res.revision ?? base.revision ?? revision;
  }
  if ((name === 'grade_measure' || name === 'grade_evaluate') && res.photo) {
    const p = photoMeta(res.photo);
    if (p) { photoId = p.id; photo = p; }
  }

  const metricSource = res.metrics && typeof res.metrics === 'object' ? res.metrics : (res.finalMetrics && typeof res.finalMetrics === 'object' ? res.finalMetrics : null);
  if (metricSource) {
    const current = summarizeMetrics(metricSource);
    if (current) {
      let baselineMetrics = metrics.baseline ?? null;
      if (!baseline) {
        if (name === 'grade_measure' && res.baselineRecorded === true) {
          baselineMetrics = current;
          baseline = { revision: res.revision ?? revision ?? null, recordedAt: at };
        } else if (res.startMetrics && typeof res.startMetrics === 'object') {
          baselineMetrics = summarizeMetrics(res.startMetrics);
          baseline = { revision: res.startRevision ?? res.revision ?? revision ?? null, recordedAt: at };
        } else if (name === 'grade_evaluate') {
          baselineMetrics = current;
          baseline = { revision: res.revision ?? revision ?? null, recordedAt: at };
        }
      }
      metrics = { current, baseline: baselineMetrics, delta: deltaMetrics(current, baselineMetrics) };
    }
  }
  if (res.evaluation && typeof res.evaluation === 'object') evaluation = compactEvaluation(res.evaluation);
  if (Array.isArray(res.diff)) diff = res.diff.slice(0, DIFF_LIMIT);
  if (Array.isArray(res.warnings)) warnings = res.warnings.slice(0, 5).map((w) => String(w).slice(0, 200));
  const currentSummary = metrics.current ?? null;
  if (res.best && typeof res.best === 'object' && Number.isFinite(res.best.loss)) {
    const bestMetrics = res.best.metrics ? summarizeMetrics(res.best.metrics) : (res.best.updated === true ? currentSummary : null);
    candidate = { kind: 'best', revision: res.best.revision ?? null, loss: res.best.loss, metrics: bestMetrics };
  } else if ((name === 'grade_optimize' || name === 'grade_look_apply') && Number.isFinite(res.bestLoss) && revision) {
    const matchesFinal = res.evaluation && typeof res.evaluation === 'object' && Number.isFinite(res.evaluation.loss) && Math.abs(res.evaluation.loss - res.bestLoss) < 1e-9;
    candidate = { kind: 'best', revision: revision, loss: res.bestLoss, metrics: matchesFinal || res.bestRestored === true ? currentSummary : null };
  }

  const beforeRev = base.revision;
  if (HISTORY_TOOLS.includes(name) && beforeRev && revision && beforeRev !== revision) {
    const entry = {
      id: `evt-${name}-${String(revision).slice(-8)}-${event.seq ?? 0}`,
      at,
      tool: name,
      label: typeof res.label === 'string' ? res.label : null,
      revisionBefore: beforeRev,
      revisionAfter: revision,
      opCount: opCountOf(res),
      undoable: true,
    };
    history = [...history, entry].slice(-HISTORY_LIMIT);
  }

  return {
    schema: PANEL_WIRE_SCHEMA,
    state: baseline ? 'ok' : 'no_baseline',
    generatedAt: at,
    engine,
    photo,
    photoId,
    revision,
    baseline,
    metrics,
    evaluation,
    diff,
    history,
    candidate,
    warnings,
    _calls: calls,
  };
}

/** Client-visible wire view: PanelWireV1 shape only, never the pending-call map. */
export function panelWireView(state) {
  const s = state && typeof state === 'object' ? state : initialPanelState();
  return {
    schema: PANEL_WIRE_SCHEMA,
    state: s.baseline ? 'ok' : (s.state ?? 'no_baseline'),
    generatedAt: s.generatedAt ?? null,
    engine: s.engine ?? null,
    photo: s.photo ?? null,
    photoId: s.photoId ?? null,
    revision: s.revision ?? null,
    baseline: s.baseline ?? null,
    metrics: s.metrics ?? { current: null, baseline: null, delta: null },
    evaluation: s.evaluation ?? null,
    diff: Array.isArray(s.diff) ? s.diff : [],
    history: Array.isArray(s.history) ? s.history : [],
    candidate: s.candidate ?? null,
    warnings: Array.isArray(s.warnings) ? s.warnings : [],
  };
}

export const panelStateSchema = {
  parse(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('lightcraft panel projection state must be an object');
    if (!value.metrics || typeof value.metrics !== 'object' || Array.isArray(value.metrics)) throw new TypeError('lightcraft panel projection state needs metrics');
    return value;
  },
};

export const panelWireViewSchema = {
  parse(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('lightcraft panel wire view must be an object');
    if (value.schema !== PANEL_WIRE_SCHEMA) throw new TypeError('lightcraft panel wire view has an unexpected schema');
    if (!['ok', 'no_baseline', 'no_photo', 'engine_unreachable'].includes(value.state)) throw new TypeError('lightcraft panel wire view has an unexpected state');
    if (!value.metrics || typeof value.metrics !== 'object' || Array.isArray(value.metrics)) throw new TypeError('lightcraft panel wire view needs metrics');
    return value;
  },
};

export function createPanelProjectionDefinition() {
  return {
    key: PANEL_PROJECTION_KEY,
    stateVersion: PANEL_PROJECTION_STATE_VERSION,
    stateSchema: panelStateSchema,
    init: () => initialPanelState(),
    apply: applyPanelEvent,
    wire: { viewSchema: panelWireViewSchema, view: panelWireView },
  };
}
