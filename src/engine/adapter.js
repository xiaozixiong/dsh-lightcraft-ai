import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { GradeError } from '../core/errors.js';
import { canonicalize, revisionOf } from '../core/canonical.js';
import { computeMetrics, metricsMeta, DEFAULT_THRESHOLDS } from '../core/metrics.js';
import { planEdits, controlMap } from '../core/validate-edits.js';
import { diffControls } from '../core/recipe.js';
import { LightcraftMcpClient } from './mcp-client.js';

const FORMAT_TO_MCP = { jpeg: 'jpeg', jpg: 'jpeg', png: 'png', tiff: 'tiff', tif: 'tiff', webp: 'webp', avif: 'avif', jxl: 'jxl' };
const FORMAT_EXT = { jpeg: 'jpg', png: 'png', tiff: 'tif', webp: 'webp', avif: 'avif', jxl: 'jxl' };
const COLOR_SPACES = new Set(['srgb', 'displayP3', 'adobeRgb', 'proPhoto', 'rec2020']);

/**
 * The only owner of a LightCraft MCP connection. Maps engine primitives to guarded domain operations.
 */
export class LightcraftAdapter {
  constructor({ cliPath, args = [], env = {}, cwd, expectedVersion = '0.23.0', outputRoot, previewsDir, maxOutputMegapixels = 200, measureSize = 256, clipThresholds = {}, logger = null }) {
    this.cliPath = cliPath;
    this.expectedVersion = expectedVersion;
    this.outputRoot = outputRoot;
    this.previewsDir = previewsDir;
    this.maxOutputMegapixels = maxOutputMegapixels;
    this.measureSize = measureSize;
    this.clipThresholds = { ...DEFAULT_THRESHOLDS, ...clipThresholds };
    this.logger = logger;
    this.client = new LightcraftMcpClient({ cliPath, args, env, cwd, logger });
    this.connectedInfo = null;
  }

  async connect() {
    if (this.connectedInfo) return this.connectedInfo;
    const info = await this.client.ensureReady();
    const version = info?.version ?? null;
    if (this.expectedVersion && version !== this.expectedVersion) {
      await this.client.close();
      throw new GradeError('ENGINE_VERSION_MISMATCH', `LightCraft MCP reports version ${version ?? 'unknown'}, expected ${this.expectedVersion}`, {
        remediation: `Install LightCraft v${this.expectedVersion} (stable) or update engineVersion in the plugin config after re-running contract tests.`,
      });
    }
    this.connectedInfo = info;
    return info;
  }

  async close() { await this.client.close(); }

  async tool(name, args, opts = {}) {
    await this.connect();
    return this.client.callTool(name, args, opts);
  }

  async command(id, params = {}, opts = {}) {
    const r = await this.tool('command_run', { id, params }, opts);
    return r.value;
  }

  async inspect(photoId) {
    const params = photoId === undefined ? {} : { id: photoId };
    const v = await this.command('photo.inspect', params);
    if (!v || typeof v !== 'object' || typeof v.id !== 'number') throw new GradeError('ENGINE_PROTOCOL_ERROR', 'photo.inspect returned an unexpected value');
    return v;
  }

  async libraryState() {
    const v = await this.command('library.state', {});
    if (!v || typeof v !== 'object') throw new GradeError('ENGINE_PROTOCOL_ERROR', 'library.state returned an unexpected value');
    return v;
  }

  async controls(section) {
    const r = await this.tool('list_controls', section ? { section } : {});
    if (!Array.isArray(r.value)) throw new GradeError('ENGINE_PROTOCOL_ERROR', 'list_controls did not return an array');
    return r.value;
  }

  async develop(photoId) {
    const r = await this.tool('get_develop', photoId === undefined ? {} : { id: photoId });
    if (!r.value || typeof r.value !== 'object') throw new GradeError('ENGINE_PROTOCOL_ERROR', 'get_develop returned an unexpected value');
    return r.value;
  }

  async snapshot(photoId) {
    const photo = await this.inspect(photoId);
    const state = await this.libraryState();
    return {
      photo,
      state,
      revision: revisionOf(photo),
      selection: state.selection ?? null,
    };
  }

  #requireActive(snap, photoId) {
    const p = snap.photo;
    if (photoId === undefined) {
      if (typeof p.id !== 'number') throw new GradeError('NO_ACTIVE_PHOTO', 'no active photo in LightCraft', { remediation: 'Select a photo in LightCraft first.' });
    } else if (p.id !== photoId) {
      throw new GradeError('PHOTO_ID_MISMATCH', `asked for photo ${photoId} but the active photo is ${p.id}`, {
        remediation: 'This plugin only edits the active photo and never changes your selection. Ask the user to select the photo in LightCraft.',
      });
    }
    const sel = snap.selection;
    if (sel && Array.isArray(sel.ids) && (sel.ids.length !== 1 || sel.ids[0] !== p.id)) {
      throw new GradeError('SELECTION_NOT_SINGLE', `expected exactly one selected photo, found ${sel.ids.length}`, {
        remediation: 'Select only the target photo in LightCraft (Auto Sync could otherwise propagate edits to other selected photos).',
      });
    }
    return p;
  }

  #checkRevision(snap, expectedRevision) {
    if (typeof expectedRevision !== 'string' || !expectedRevision) throw new GradeError('TYPE_INVALID', 'expectedRevision is required');
    if (snap.revision !== expectedRevision) {
      throw new GradeError('REVISION_CONFLICT', 'the photo state changed since it was last read', {
        remediation: 'Re-read with grade_status / grade_measure and plan again from the current state; do not reuse old values.',
        details: { expected: expectedRevision, current: snap.revision, photoId: snap.photo.id },
      });
    }
  }

  /** Public guard: snapshot, active-photo/selection check, optional revision check. */
  async ensurePhoto({ photoId, expectedRevision } = {}) {
    const snap = await this.snapshot();
    this.#requireActive(snap, photoId);
    if (expectedRevision !== undefined) this.#checkRevision(snap, expectedRevision);
    return snap;
  }

  #photoInfo(p) {
    return {
      id: p.id,
      filename: p.file_name ?? null,
      kind: p.kind ?? null,
      format: p.format ?? null,
      width: p.width ?? null,
      height: p.height ?? null,
      process: p.develop?.process ?? null,
      history: Array.isArray(p.history) ? p.history.slice(-5) : [],
    };
  }

  async status() {
    await this.connect();
    const info = this.connectedInfo ?? {};
    const snap = await this.snapshot();
    const p = snap.photo;
    return {
      reachable: true,
      engine: { name: 'lightcraft', version: info.version ?? null, cliPath: this.cliPath },
      mode: this.modeLabel ?? 'configured',
      photo: this.#photoInfo(p),
      revision: snap.revision,
      selection: snap.selection,
      singleSelection: Boolean(snap.selection && Array.isArray(snap.selection.ids) && snap.selection.ids.length === 1),
    };
  }

  async queryPhotos(args = {}) {
    const r = await this.tool('query_photos', args);
    return r.value;
  }

  async catalog({ section } = {}) {
    const snap = await this.snapshot();
    this.#requireActive(snap);
    const controls = await this.controls(section);
    return {
      photoId: snap.photo.id,
      revision: snap.revision,
      controls: controls.map((c) => ({ id: c.id, label: c.label, section: c.section, min: c.min, max: c.max, default: c.default, step: c.step, decimals: c.decimals, value: c.value })),
      total: controls.length,
    };
  }

  async measure({ photoId, size, includePreview = false } = {}) {
    const measureSize = Number.isInteger(size) ? size : this.measureSize;
    if (measureSize < 64 || measureSize > 2048) throw new GradeError('TYPE_INVALID', 'size must be an integer in [64, 2048]');
    let snap = await this.snapshot();
    this.#requireActive(snap, photoId);
    const waveform = await this.command('photo.waveform', { size: measureSize, cells: true }, { timeoutMs: 180000 });
    const vectorscope = await this.command('photo.vectorscope', { size: measureSize, cells: true }, { timeoutMs: 180000 });
    const after = await this.snapshot();
    if (after.revision !== snap.revision || after.photo.id !== snap.photo.id) {
      throw new GradeError('REVISION_CONFLICT', 'the photo changed while it was being measured', {
        remediation: 'Wait for the user to finish editing, then measure again.',
        details: { before: snap.revision, after: after.revision },
      });
    }
    const metrics = computeMetrics(waveform, vectorscope, this.clipThresholds);
    let previewPath = null;
    if (includePreview) previewPath = await this.renderPreview({ photo: after.photo, revision: after.revision, longEdge: measureSize * 4 });
    return {
      photoId: after.photo.id,
      revision: after.revision,
      size: measureSize,
      meta: metricsMeta(),
      metrics,
      photo: this.#photoInfo(after.photo),
      ...(previewPath ? { previewPath } : {}),
    };
  }

  /** Render the current state of the active photo to previews/ and return the absolute path. */
  async renderPreview({ photo, revision, longEdge = 1024 } = {}) {
    const edge = Math.max(64, Math.min(2048, Math.round(longEdge)));
    fs.mkdirSync(this.previewsDir, { recursive: true });
    const stamp = `${revision.slice(7, 19)}-${crypto.randomBytes(2).toString('hex')}`;
    const previewPath = path.join(this.previewsDir, `photo-${photo.id}-${stamp}.jpg`);
    const r = await this.tool('render_photo', { size: edge, format: 'jpeg', path: previewPath }, { timeoutMs: 180000 });
    return fs.existsSync(previewPath) ? previewPath : (r.value?.path ?? null);
  }

  /**
   * Apply a develop snapshot, run fn, then restore the exact previous develop. The whole thing is wrapped in an
   * interaction that is cancelled afterwards, so it leaves no entry in LightCraft's undo history.
   */
  async withTemporaryDevelop({ photoId, expectedRevision, develop, fn }) {
    const before = await this.snapshot();
    const p = this.#requireActive(before, photoId);
    this.#checkRevision(before, expectedRevision);
    const previousDevelop = before.photo.develop;
    await this.command('develop.beginInteraction', { label: 'AI grading: preview comparison' });
    try {
      await this.tool('set_develop', { settings: develop }, { timeoutMs: 60000 });
      return await fn();
    } finally {
      try { await this.command('develop.cancelInteraction', {}); } catch {}
      const after = await this.snapshot();
      if (after.photo.id === p.id && canonicalize(after.photo.develop) !== canonicalize(previousDevelop)) {
        await this.#restore(previousDevelop, 'AI grading: restore after preview mismatch');
      }
    }
  }

  async #restore(develop, label) {
    try { await this.tool('set_develop', { settings: develop, label }, { timeoutMs: 60000 }); } catch {}
  }

  async applyEdits({ photoId, expectedRevision, ops, label, dryRun = false } = {}) {
    const before = await this.snapshot();
    const p = this.#requireActive(before, photoId);
    this.#checkRevision(before, expectedRevision);
    const controls = await this.controls();
    const { plan, values } = planEdits(ops, controls);
    const effective = plan.filter((x) => !x.noop);
    const undoLabel = (typeof label === 'string' && label.trim() ? label.trim() : 'AI grading').slice(0, 120);
    if (dryRun) {
      return { dryRun: true, photoId: p.id, revision: before.revision, label: undoLabel, plan, values };
    }
    if (effective.length === 0) {
      return { photoId: p.id, revision: before.revision, label: undoLabel, applied: 0, diff: [], note: 'all requested values already equal the current state; nothing was written' };
    }
    const previousDevelop = before.photo.develop;
    await this.command('develop.beginInteraction', { label: undoLabel });
    try {
      await this.command('develop.set', { values });
    } catch (error) {
      try { await this.command('develop.cancelInteraction', {}); } catch {}
      throw error;
    }
    try {
      await this.command('develop.endInteraction', {});
    } catch (error) {
      try { await this.command('develop.cancelInteraction', {}); } catch {}
      await this.#restore(previousDevelop, 'AI grading: restore after failed endInteraction');
      throw error;
    }
    const after = await this.snapshot();
    if (after.photo.id !== p.id) {
      throw new GradeError('REVISION_CONFLICT', 'the active photo changed while the edit was being applied', {
        remediation: 'Re-read state and confirm the intended photo before continuing.',
        details: { expectedPhotoId: p.id, actualPhotoId: after.photo.id },
      });
    }
    const afterControls = await this.controls();
    const afterMap = controlMap(afterControls);
    const mismatches = [];
    for (const item of effective) {
      const actual = afterMap.get(item.control)?.value;
      if (typeof actual !== 'number' || Math.abs(actual - item.after) > 1e-6) mismatches.push({ control: item.control, expected: item.after, actual });
    }
    if (mismatches.length) {
      await this.#restore(previousDevelop, 'AI grading: restore after verification failed');
      throw new GradeError('APPLY_VERIFY_FAILED', 'engine did not apply the requested values exactly; previous state was restored', { details: { mismatches } });
    }
    const diff = diffControls(controls, afterControls);
    return { photoId: p.id, revision: after.revision, label: undoLabel, applied: effective.length, diff };
  }

  async auto({ photoId, expectedRevision } = {}) {
    const before = await this.snapshot();
    const p = this.#requireActive(before, photoId);
    this.#checkRevision(before, expectedRevision);
    const controlsBefore = await this.controls();
    const result = await this.command('develop.auto', {}, { timeoutMs: 120000 });
    const after = await this.snapshot();
    if (after.photo.id !== p.id) throw new GradeError('REVISION_CONFLICT', 'active photo changed during Auto');
    const controlsAfter = await this.controls();
    return { photoId: p.id, revision: after.revision, changed: diffControls(controlsBefore, controlsAfter), engineResult: result };
  }

  async applyDevelop({ photoId, expectedRevision, develop, label } = {}) {
    const before = await this.snapshot();
    const p = this.#requireActive(before, photoId);
    this.#checkRevision(before, expectedRevision);
    if (!develop || typeof develop !== 'object' || Array.isArray(develop)) throw new GradeError('TYPE_INVALID', 'develop snapshot must be an object');
    const previousDevelop = before.photo.develop;
    const undoLabel = (typeof label === 'string' && label.trim() ? label.trim() : 'Apply recipe').slice(0, 120);
    const controlsBefore = await this.controls();
    await this.tool('set_develop', { settings: develop, label: undoLabel }, { timeoutMs: 60000 });
    const after = await this.snapshot();
    if (after.photo.id !== p.id) throw new GradeError('REVISION_CONFLICT', 'active photo changed while applying settings');
    const same = canonicalize(after.photo.develop) === canonicalize(develop);
    if (!same) {
      await this.#restore(previousDevelop, 'AI grading: restore after recipe mismatch');
      throw new GradeError('RECIPE_MISMATCH', 'the develop settings read back after applying the recipe do not match the recipe snapshot; previous state was restored', {
        details: { expectedProcess: develop.process ?? null, actualProcess: after.photo.develop?.process ?? null },
      });
    }
    const controlsAfter = await this.controls();
    return { photoId: p.id, revision: after.revision, label: undoLabel, diff: diffControls(controlsBefore, controlsAfter) };
  }

  async exportPhoto({ photoId, expectedRevision, format = 'jpeg', longEdge = 0, quality = 92, colorSpace, bitDepth, outName, overwrite = false } = {}) {
    const snap = await this.snapshot();
    const p = this.#requireActive(snap, photoId);
    this.#checkRevision(snap, expectedRevision);
    const fmt = FORMAT_TO_MCP[String(format).toLowerCase()];
    if (!fmt) throw new GradeError('TYPE_INVALID', `unsupported format "${format}"`, { remediation: `Use one of: ${Object.keys(FORMAT_TO_MCP).join(', ')}` });
    if (!Number.isInteger(longEdge) || longEdge < 0) throw new GradeError('TYPE_INVALID', 'longEdge must be an integer >= 0 (0 = full native resolution)');
    if (!Number.isInteger(quality) || quality < 1 || quality > 100) throw new GradeError('TYPE_INVALID', 'quality must be an integer in [1, 100]');
    if (colorSpace !== undefined && !COLOR_SPACES.has(colorSpace)) throw new GradeError('TYPE_INVALID', `unsupported colorSpace "${colorSpace}"`);
    if (bitDepth !== undefined && ![8, 10, 16, 32].includes(bitDepth)) throw new GradeError('TYPE_INVALID', 'bitDepth must be 8, 10, 16 or 32');
    if (maxPixelsExceeded(p.width, p.height, longEdge, this.maxOutputMegapixels)) {
      throw new GradeError('VALUE_OUT_OF_RANGE', `export would exceed maxOutputMegapixels (${this.maxOutputMegapixels})`);
    }
    fs.mkdirSync(this.outputRoot, { recursive: true });
    let name;
    if (outName !== undefined) {
      if (typeof outName !== 'string' || !outName.trim()) throw new GradeError('TYPE_INVALID', 'outName must be a non-empty string');
      name = outName.trim();
      if (name.includes('/') || name.includes('\\') || name.includes('..') || name.includes(':')) {
        throw new GradeError('OUTPUT_PATH_FORBIDDEN', 'outName must be a plain file name without directories');
      }
      if (!/\.[A-Za-z0-9]+$/.test(name)) name = `${name}.${FORMAT_EXT[fmt]}`;
      if (!/^[A-Za-z0-9._ -]+$/.test(name)) throw new GradeError('OUTPUT_PATH_FORBIDDEN', 'outName contains unsupported characters');
    } else {
      const stem = String(p.file_name ?? `photo-${p.id}`).replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9._ -]/g, '_').slice(0, 80) || `photo-${p.id}`;
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      name = `${stem}-${stamp}-${crypto.randomBytes(2).toString('hex')}.${FORMAT_EXT[fmt]}`;
    }
    const target = path.resolve(this.outputRoot, name);
    const rootWithSep = path.resolve(this.outputRoot) + path.sep;
    if (!target.startsWith(rootWithSep)) throw new GradeError('OUTPUT_PATH_FORBIDDEN', 'resolved export path escapes the output sandbox');
    if (fs.existsSync(target) && !overwrite) {
      throw new GradeError('OUTPUT_EXISTS', `refusing to overwrite existing file ${path.basename(target)}`, { remediation: 'Choose another outName or pass overwrite:true after user confirmation.' });
    }
    const args = { path: target, format: fmt, longEdge, quality };
    if (colorSpace) args.colorSpace = colorSpace;
    if (bitDepth !== undefined) args.bitDepth = bitDepth;
    if (overwrite) args.conflict = 'overwrite';
    let result;
    try {
      result = await this.tool('export', args, { timeoutMs: 600000 });
    } catch (error) {
      throw new GradeError('EXPORT_FAILED', `LightCraft export failed: ${error.message}`, { details: error.details });
    }
    const files = Array.isArray(result.value?.files) ? result.value.files : null;
    if (!files || !files.length) {
      throw new GradeError('EXPORT_FAILED', 'LightCraft export returned no files', { details: { value: summarize(result.value) } });
    }
    const after = await this.snapshot();
    return {
      photoId: p.id,
      revision: after.revision,
      files: files.map((f) => ({ path: f.path, width: f.width, height: f.height, bytes: f.bytes })),
    };
  }
}

function summarize(v) {
  if (typeof v === 'string') return v.slice(0, 500);
  try { return JSON.stringify(v).slice(0, 500); } catch { return String(v); }
}

function maxPixelsExceeded(width, height, longEdge, maxMegapixels) {
  if (!Number.isFinite(maxMegapixels) || maxMegapixels <= 0) return false;
  if (!width || !height) return false;
  const aspect = width / height;
  let w = width, h = height;
  if (longEdge > 0 && longEdge > Math.max(width, height)) { w = longEdge; h = Math.round(longEdge / aspect); }
  return (w * h) / 1e6 > maxMegapixels;
}
