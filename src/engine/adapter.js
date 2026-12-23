import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { GradeError } from '../core/errors.js';
import { canonicalize, revisionOf } from '../core/canonical.js';
import { computeMetrics, metricsMeta, DEFAULT_THRESHOLDS, computeColumnMetrics } from '../core/metrics.js';
import { planEdits, controlMap } from '../core/validate-edits.js';
import { diffControls } from '../core/recipe.js';
import { decodePng } from '../core/png.js';
import { normalizeDetectedFace, mapFaceToPreview, planPreviewSide, deriveSamplePoints, computePatchRadius } from '../core/face.js';
import { samplePatch, aggregateSamples } from '../core/skin-sampler.js';
import { computeSkinTone } from '../core/skin.js';
import { validateMaskSpec, validateMaskAdjust } from '../core/masks.js';
import { validateSpotSpec, validateSpotChanges, validateRedeyeSpec } from '../core/portrait.js';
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

  async measure({ photoId, size, includePreview = false, columns } = {}) {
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
    let columnMetrics = null;
    if (columns !== undefined) {
      const bands = Array.isArray(columns) ? columns : [columns];
      if (!bands.length || bands.length > 8) throw new GradeError('TYPE_INVALID', 'columns must be one band {left,right} or 1..8 bands');
      try {
        const computed = bands.map((b) => computeColumnMetrics(waveform, b?.left, b?.right, this.clipThresholds));
        columnMetrics = Array.isArray(columns) ? computed : computed[0];
      } catch (error) {
        throw new GradeError('TYPE_INVALID', `invalid columns: ${error.message}`);
      }
    }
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
      ...(columnMetrics ? { columns: columnMetrics } : {}),
    };
  }

  /** Horizontal column-band statistics from one waveform read (auxiliary; no vertical axis in the engine data). */
  async measureColumns({ photoId, expectedRevision, left, right, size } = {}) {
    const measureSize = Number.isInteger(size) ? size : this.measureSize;
    if (measureSize < 64 || measureSize > 2048) throw new GradeError('TYPE_INVALID', 'size must be an integer in [64, 2048]');
    const snap = await this.snapshot();
    this.#requireActive(snap, photoId);
    if (expectedRevision !== undefined) this.#checkRevision(snap, expectedRevision);
    const waveform = await this.command('photo.waveform', { size: measureSize, cells: true }, { timeoutMs: 180000 });
    const after = await this.snapshot();
    if (after.photo.id !== snap.photo.id || after.revision !== snap.revision) {
      throw new GradeError('REVISION_CONFLICT', 'the photo changed while its columns were being measured', { remediation: 'Wait for edits to finish, then measure again.', details: { before: snap.revision, after: after.revision } });
    }
    let columns;
    try {
      columns = computeColumnMetrics(waveform, left, right, this.clipThresholds);
    } catch (error) {
      throw new GradeError('TYPE_INVALID', `invalid column band: ${error.message}`);
    }
    return { photoId: snap.photo.id, revision: snap.revision, size: measureSize, columns };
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

  async renderPreviewPixels({ photoId, expectedRevision, maxSide = 1024 } = {}) {
    const snap = await this.snapshot();
    this.#requireActive(snap, photoId);
    if (expectedRevision !== undefined) this.#checkRevision(snap, expectedRevision);
    const side = Math.max(64, Math.min(4096, Math.round(Number.isFinite(maxSide) ? maxSide : 1024)));
    const r = await this.tool('render_preview', { format: 'png', max_side: side }, { timeoutMs: 180000 });
    const block = Array.isArray(r.content) ? r.content.find((c) => c && c.type === 'image' && typeof c.data === 'string') : null;
    if (!block) throw new GradeError('ENGINE_PROTOCOL_ERROR', 'render_preview returned no PNG image content');
    const decoded = decodePng(Buffer.from(block.data, 'base64'));
    const after = await this.snapshot();
    if (after.photo.id !== snap.photo.id || after.revision !== snap.revision) {
      throw new GradeError('REVISION_CONFLICT', 'the photo changed while its preview was being rendered', {
        remediation: 'Wait for edits to finish, then measure again.',
        details: { before: snap.revision, after: after.revision },
      });
    }
    return { photoId: snap.photo.id, revision: snap.revision, requestedMaxSide: side, width: decoded.width, height: decoded.height, channels: decoded.channels, colorType: decoded.colorType, image: decoded };
  }

  /** Run LightCraft faces.detect with apply:false (never writes face regions) and return normalized faces. */
  async detectFaces({ photoId, expectedRevision, score, maxFaces, nmsIou } = {}) {
    const snap = await this.snapshot();
    this.#requireActive(snap, photoId);
    if (expectedRevision !== undefined) this.#checkRevision(snap, expectedRevision);
    const params = { apply: false };
    if (score !== undefined) {
      if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 1) throw new GradeError('VALUE_OUT_OF_RANGE', 'score must be a number in [0, 1]');
      params.score = score;
    }
    if (maxFaces !== undefined) {
      if (!Number.isInteger(maxFaces) || maxFaces < 1 || maxFaces > 64) throw new GradeError('VALUE_OUT_OF_RANGE', 'maxFaces must be an integer in [1, 64]');
      params.maxFaces = maxFaces;
    }
    if (nmsIou !== undefined) {
      if (typeof nmsIou !== 'number' || !Number.isFinite(nmsIou) || nmsIou < 0 || nmsIou > 1) throw new GradeError('VALUE_OUT_OF_RANGE', 'nmsIou must be a number in [0, 1]');
      params.nmsIou = nmsIou;
    }
    let result;
    try {
      result = await this.command('faces.detect', params, { timeoutMs: 120000 });
    } catch (error) {
      throw mapFaceModelError(error, 'face detection');
    }
    if (!result || typeof result !== 'object' || !Array.isArray(result.photos)) throw new GradeError('ENGINE_PROTOCOL_ERROR', 'faces.detect returned an unexpected value');
    if (result.applied === true) throw new GradeError('ENGINE_PROTOCOL_ERROR', 'faces.detect reported applied:true although apply:false was requested; face regions may have been written');
    const after = await this.snapshot();
    if (after.photo.id !== snap.photo.id || after.revision !== snap.revision) {
      throw new GradeError('REVISION_CONFLICT', 'the photo changed while faces were being detected', { remediation: 'Re-read state and try again.', details: { before: snap.revision, after: after.revision } });
    }
    const entry = result.photos.find((x) => x && x.id === snap.photo.id) ?? result.photos[0] ?? null;
    const rawFaces = Array.isArray(entry?.faces) ? entry.faces : [];
    const detector = typeof result.detector === 'string' && result.detector ? result.detector : 'YuNet 2023mar';
    const faces = rawFaces.map((f) => normalizeDetectedFace(f, detector)).filter(Boolean);
    return { photoId: snap.photo.id, revision: snap.revision, detector, ms: Number.isFinite(result.ms) ? result.ms : null, faces, rawCount: rawFaces.length, applied: false };
  }

  /** Find blemish candidates with spot.findBlemishes {add:false}; never writes spots. */
  async findBlemishes({ photoId, expectedRevision, sensitivity, maxPerFace } = {}) {
    const snap = await this.snapshot();
    this.#requireActive(snap, photoId);
    if (expectedRevision !== undefined) this.#checkRevision(snap, expectedRevision);
    const params = { add: false };
    if (sensitivity !== undefined) {
      if (typeof sensitivity !== 'number' || !Number.isFinite(sensitivity) || sensitivity < 0 || sensitivity > 100) throw new GradeError('VALUE_OUT_OF_RANGE', 'sensitivity must be a number in [0, 100]');
      params.sensitivity = sensitivity;
    }
    if (maxPerFace !== undefined) {
      if (!Number.isInteger(maxPerFace) || maxPerFace < 1 || maxPerFace > 20) throw new GradeError('VALUE_OUT_OF_RANGE', 'maxPerFace must be an integer in [1, 20]');
      params.maxPerFace = maxPerFace;
    }
    let result;
    try {
      result = await this.command('spot.findBlemishes', params, { timeoutMs: 120000 });
    } catch (error) {
      throw mapFaceModelError(error, 'automatic blemish detection');
    }
    if (!result || typeof result !== 'object') throw new GradeError('ENGINE_PROTOCOL_ERROR', 'spot.findBlemishes returned an unexpected value');
    const after = await this.snapshot();
    if (after.photo.id !== snap.photo.id || after.revision !== snap.revision) {
      throw new GradeError('REVISION_CONFLICT', 'the photo changed while blemishes were being detected', { remediation: 'Re-read state and try again.', details: { before: snap.revision, after: after.revision } });
    }
    const spots = Array.isArray(result.spots) ? result.spots.map((s) => ({ face: s.face ?? null, x: s.x, y: s.y, size: s.size })) : [];
    return { photoId: snap.photo.id, revision: snap.revision, added: Number.isInteger(result.added) ? result.added : 0, faces: Number.isInteger(result.faces) ? result.faces : null, spots };
  }

  async addMask({ photoId, expectedRevision, kind, spec = {}, label } = {}) {
    const { addParams, samples } = validateMaskSpec(kind, spec);
    const before = await this.snapshot();
    const p = this.#requireActive(before, photoId);
    this.#checkRevision(before, expectedRevision);
    const previousDevelop = before.photo.develop;
    const undoLabel = trimLabel(label, `AI mask: add ${kind}`);
    await this.command('develop.beginInteraction', { label: undoLabel });
    let maskId = null;
    try {
      const added = await this.command('mask.add', addParams);
      maskId = added?.activeMask;
      if (typeof maskId !== 'number') throw new GradeError('ENGINE_PROTOCOL_ERROR', 'mask.add did not return an activeMask id');
      if (samples) {
        for (let i = 0; i < samples.length; i++) {
          const params = { x: samples[i][0], y: samples[i][1], id: maskId };
          if (i > 0) params.add = true;
          await this.command('mask.sampleColor', params);
        }
      }
      await this.command('develop.endInteraction', {});
    } catch (error) {
      try { await this.command('develop.cancelInteraction', {}); } catch {}
      await this.#verifyOrRestore(p.id, previousDevelop);
      throw error;
    }
    const after = await this.snapshot();
    if (after.photo.id !== p.id) throw new GradeError('REVISION_CONFLICT', 'the active photo changed while the mask was being added', { details: { expectedPhotoId: p.id, actualPhotoId: after.photo.id } });
    const stored = (after.photo.develop?.masks ?? []).find((m) => m.id === maskId) ?? null;
    const storedKind = maskKind(stored);
    const storedSamples = stored?.components?.[0]?.shape?.samples;
    const ok = stored && storedKind === kind && (!samples || (Array.isArray(storedSamples) && storedSamples.length === samples.length));
    if (!ok) {
      await this.#restore(previousDevelop, 'AI grading: restore after mask verification failed');
      throw new GradeError('APPLY_VERIFY_FAILED', 'LightCraft did not store the requested mask as expected; previous state was restored', { details: { requestedKind: kind, maskId, storedKind, stored: stored ? summarizeMask(stored) : null } });
    }
    return { photoId: p.id, revision: after.revision, label: undoLabel, mask: summarizeMask(stored), activeMask: maskId };
  }

  async adjustMask({ photoId, expectedRevision, maskId, values, label } = {}) {
    const clean = validateMaskAdjust(values);
    if (!Number.isInteger(maskId)) throw new GradeError('TYPE_INVALID', 'maskId must be an integer mask id from grade_mask_list');
    const before = await this.snapshot();
    const p = this.#requireActive(before, photoId);
    this.#checkRevision(before, expectedRevision);
    const beforeMasks = Array.isArray(before.photo.develop?.masks) ? before.photo.develop.masks : [];
    const targetBefore = beforeMasks.find((m) => m.id === maskId);
    if (!targetBefore) throw new GradeError('VALUE_OUT_OF_RANGE', `no mask with id ${maskId} on the active photo`, { remediation: 'Call grade_mask_list to see existing masks.', details: { available: beforeMasks.map((m) => m.id) } });
    const previousDevelop = before.photo.develop;
    const undoLabel = trimLabel(label, `AI mask: adjust #${maskId}`);
    await this.command('develop.beginInteraction', { label: undoLabel });
    try {
      await this.command('mask.adjust', { id: maskId, values: clean });
      await this.command('develop.endInteraction', {});
    } catch (error) {
      try { await this.command('develop.cancelInteraction', {}); } catch {}
      await this.#verifyOrRestore(p.id, previousDevelop);
      throw error;
    }
    const after = await this.snapshot();
    if (after.photo.id !== p.id) throw new GradeError('REVISION_CONFLICT', 'the active photo changed while the mask was being adjusted', { details: { expectedPhotoId: p.id, actualPhotoId: after.photo.id } });
    const targetAfter = (after.photo.develop?.masks ?? []).find((m) => m.id === maskId);
    const mismatches = [];
    if (!targetAfter) mismatches.push({ key: 'mask', expected: 'present', actual: 'missing' });
    else {
      for (const [k, v] of Object.entries(clean)) {
        const actual = targetAfter.adjust?.[k];
        if (typeof actual !== 'number' || Math.abs(actual - v) > 1e-6) mismatches.push({ key: k, expected: v, actual });
      }
    }
    if (mismatches.length) {
      await this.#restore(previousDevelop, 'AI grading: restore after mask adjust verification failed');
      throw new GradeError('APPLY_VERIFY_FAILED', 'LightCraft did not store the requested mask adjustments exactly; previous state was restored', { details: { maskId, mismatches } });
    }
    const changed = Object.fromEntries(Object.entries(clean).map(([k, v]) => [k, { before: targetBefore.adjust?.[k] ?? null, after: targetAfter.adjust[k] }]));
    return { photoId: p.id, revision: after.revision, label: undoLabel, mask: summarizeMask(targetAfter), changed };
  }

  async listMasks({ photoId, expectedRevision } = {}) {
    const snap = await this.snapshot();
    const p = this.#requireActive(snap, photoId);
    if (expectedRevision !== undefined) this.#checkRevision(snap, expectedRevision);
    const masks = Array.isArray(p.develop?.masks) ? p.develop.masks.map(summarizeMask) : [];
    return { photoId: p.id, revision: snap.revision, count: masks.length, masks };
  }

  async deleteMask({ photoId, expectedRevision, maskId, all = false, label } = {}) {
    const before = await this.snapshot();
    const p = this.#requireActive(before, photoId);
    this.#checkRevision(before, expectedRevision);
    const beforeMasks = Array.isArray(before.photo.develop?.masks) ? before.photo.develop.masks : [];
    if (!all && !Number.isInteger(maskId)) throw new GradeError('TYPE_INVALID', 'provide maskId (integer) or all:true');
    if (!all && !beforeMasks.some((m) => m.id === maskId)) throw new GradeError('VALUE_OUT_OF_RANGE', `no mask with id ${maskId} on the active photo`, { remediation: 'Call grade_mask_list to see existing masks.', details: { available: beforeMasks.map((m) => m.id) } });
    if (all && beforeMasks.length === 0) return { photoId: p.id, revision: before.revision, label: null, deleted: 'all', deletedCount: 0, remaining: [], note: 'there are no masks to delete' };
    const previousDevelop = before.photo.develop;
    const undoLabel = trimLabel(label, all ? 'AI mask: delete all' : `AI mask: delete #${maskId}`);
    await this.command('develop.beginInteraction', { label: undoLabel });
    try {
      if (all) await this.command('mask.deleteAll', {});
      else await this.command('mask.delete', { id: maskId });
      await this.command('develop.endInteraction', {});
    } catch (error) {
      try { await this.command('develop.cancelInteraction', {}); } catch {}
      await this.#verifyOrRestore(p.id, previousDevelop);
      throw error;
    }
    const after = await this.snapshot();
    if (after.photo.id !== p.id) throw new GradeError('REVISION_CONFLICT', 'the active photo changed while the mask was being deleted', { details: { expectedPhotoId: p.id, actualPhotoId: after.photo.id } });
    const afterMasks = Array.isArray(after.photo.develop?.masks) ? after.photo.develop.masks : [];
    const expectedRemaining = all ? [] : beforeMasks.filter((m) => m.id !== maskId);
    if (canonicalize(afterMasks) !== canonicalize(expectedRemaining)) {
      await this.#restore(previousDevelop, 'AI grading: restore after mask delete verification failed');
      throw new GradeError('APPLY_VERIFY_FAILED', 'LightCraft did not delete the requested mask as expected; previous state was restored', { details: { requested: all ? 'all' : maskId, remainingIds: afterMasks.map((m) => m.id) } });
    }
    return { photoId: p.id, revision: after.revision, label: undoLabel, deleted: all ? 'all' : maskId, deletedCount: all ? beforeMasks.length : 1, remaining: afterMasks.map(summarizeMask) };
  }

  /** Add one or more spots as ONE undoable interaction. All spots are validated before anything is written. */
  async addSpots({ photoId, expectedRevision, spots, label } = {}) {
    if (!Array.isArray(spots) || spots.length === 0) throw new GradeError('TYPE_INVALID', 'spots must be a non-empty array');
    if (spots.length > 16) throw new GradeError('VALUE_OUT_OF_RANGE', 'at most 16 spots per call');
    const clean = spots.map((s, i) => validateSpotSpec(s, `spots[${i}]`));
    const before = await this.snapshot();
    const p = this.#requireActive(before, photoId);
    this.#checkRevision(before, expectedRevision);
    const previousDevelop = before.photo.develop;
    const beforeSpots = Array.isArray(before.photo.develop?.spots) ? before.photo.develop.spots : [];
    const undoLabel = trimLabel(label, `AI retouch: add ${clean.length} spot${clean.length === 1 ? '' : 's'}`);
    await this.command('develop.beginInteraction', { label: undoLabel });
    try {
      for (const s of clean) await this.command('spot.add', s);
      await this.command('develop.endInteraction', {});
    } catch (error) {
      try { await this.command('develop.cancelInteraction', {}); } catch {}
      await this.#verifyOrRestore(p.id, previousDevelop);
      throw error;
    }
    const after = await this.snapshot();
    if (after.photo.id !== p.id) throw new GradeError('REVISION_CONFLICT', 'the active photo changed while spots were being added', { details: { expectedPhotoId: p.id, actualPhotoId: after.photo.id } });
    const afterSpots = Array.isArray(after.photo.develop?.spots) ? after.photo.develop.spots : [];
    const added = afterSpots.slice(beforeSpots.length);
    const mismatches = [];
    if (added.length !== clean.length) mismatches.push({ field: 'count', expected: beforeSpots.length + clean.length, actual: afterSpots.length });
    else {
      clean.forEach((spec, i) => {
        const stored = added[i];
        if (stored.mode !== spec.mode) mismatches.push({ index: beforeSpots.length + i, field: 'mode', expected: spec.mode, actual: stored.mode });
        for (const k of ['size', 'feather', 'opacity']) {
          if (spec[k] !== undefined && (typeof stored[k] !== 'number' || Math.abs(stored[k] - spec[k]) > 1e-6)) mismatches.push({ index: beforeSpots.length + i, field: k, expected: spec[k], actual: stored[k] });
        }
        if (!Array.isArray(stored.points) || stored.points.length !== spec.points.length) mismatches.push({ index: beforeSpots.length + i, field: 'points', expected: spec.points, actual: stored.points });
        else {
          for (let j = 0; j < spec.points.length; j++) {
            const [x, y] = spec.points[j];
            const pt = stored.points[j];
            if (!pt || Math.abs(pt.x - x) > 1e-6 || Math.abs(pt.y - y) > 1e-6) mismatches.push({ index: beforeSpots.length + i, field: `points[${j}]`, expected: [x, y], actual: pt ?? null });
          }
        }
        if (spec.source !== undefined) {
          const so = stored.source_offset;
          if (!so || Math.abs(so.x - spec.source[0]) > 1e-6 || Math.abs(so.y - spec.source[1]) > 1e-6) mismatches.push({ index: beforeSpots.length + i, field: 'source_offset', expected: { x: spec.source[0], y: spec.source[1] }, actual: so ?? null });
        }
      });
    }
    if (mismatches.length) {
      await this.#restore(previousDevelop, 'AI grading: restore after spot verification failed');
      throw new GradeError('APPLY_VERIFY_FAILED', 'LightCraft did not store the requested spots as expected; previous state was restored', { details: { mismatches } });
    }
    return { photoId: p.id, revision: after.revision, label: undoLabel, addedCount: clean.length, spots: added.map((s, i) => summarizeSpot(s, beforeSpots.length + i)), total: afterSpots.length };
  }

  async updateSpot({ photoId, expectedRevision, index, changes, label } = {}) {
    const clean = validateSpotChanges(changes, 'changes');
    if (!Number.isInteger(index) || index < 0) throw new GradeError('TYPE_INVALID', 'index must be a non-negative integer spot index');
    const before = await this.snapshot();
    const p = this.#requireActive(before, photoId);
    this.#checkRevision(before, expectedRevision);
    const previousDevelop = before.photo.develop;
    const beforeSpots = Array.isArray(before.photo.develop?.spots) ? before.photo.develop.spots : [];
    if (index >= beforeSpots.length) throw new GradeError('VALUE_OUT_OF_RANGE', `spot index ${index} does not exist (photo has ${beforeSpots.length} spot(s))`, { remediation: 'Re-read the photo state; indices shift after deletion.', details: { count: beforeSpots.length } });
    const prev = beforeSpots[index];
    const undoLabel = trimLabel(label, `AI retouch: update spot #${index}`);
    await this.command('develop.beginInteraction', { label: undoLabel });
    try {
      await this.command('spot.update', { index, ...clean });
      await this.command('develop.endInteraction', {});
    } catch (error) {
      try { await this.command('develop.cancelInteraction', {}); } catch {}
      await this.#verifyOrRestore(p.id, previousDevelop);
      throw error;
    }
    const after = await this.snapshot();
    if (after.photo.id !== p.id) throw new GradeError('REVISION_CONFLICT', 'the active photo changed while the spot was being updated', { details: { expectedPhotoId: p.id, actualPhotoId: after.photo.id } });
    const afterSpots = Array.isArray(after.photo.develop?.spots) ? after.photo.develop.spots : [];
    const next = afterSpots[index];
    const mismatches = [];
    if (!next) mismatches.push({ field: 'spot', expected: 'present', actual: 'missing' });
    else {
      if (clean.move) {
        for (let j = 0; j < prev.points.length; j++) {
          const ex = prev.points[j].x + clean.move[0];
          const ey = prev.points[j].y + clean.move[1];
          const pt = next.points?.[j];
          if (!pt || Math.abs(pt.x - ex) > 1e-6 || Math.abs(pt.y - ey) > 1e-6) mismatches.push({ field: `points[${j}]`, expected: [ex, ey], actual: pt ? [pt.x, pt.y] : null });
        }
      } else if (canonicalize(next.points) !== canonicalize(prev.points)) mismatches.push({ field: 'points', expected: prev.points, actual: next.points });
      if (clean.source) {
        const so = next.source_offset;
        if (!so || Math.abs(so.x - clean.source[0]) > 1e-6 || Math.abs(so.y - clean.source[1]) > 1e-6) mismatches.push({ field: 'source_offset', expected: { x: clean.source[0], y: clean.source[1] }, actual: so ?? null });
      } else if (clean.moveSource) {
        const ex = (prev.source_offset?.x ?? 0) + clean.moveSource[0];
        const ey = (prev.source_offset?.y ?? 0) + clean.moveSource[1];
        const so = next.source_offset;
        if (!so || Math.abs(so.x - ex) > 1e-6 || Math.abs(so.y - ey) > 1e-6) mismatches.push({ field: 'source_offset', expected: { x: ex, y: ey }, actual: so ?? null });
      }
      for (const k of ['size', 'feather', 'opacity', 'mode']) {
        if (clean[k] === undefined) continue;
        const ok = typeof next[k] === 'number' ? Math.abs(next[k] - clean[k]) <= 1e-6 : next[k] === clean[k];
        if (!ok) mismatches.push({ field: k, expected: clean[k], actual: next[k] });
      }
    }
    if (mismatches.length) {
      await this.#restore(previousDevelop, 'AI grading: restore after spot update verification failed');
      throw new GradeError('APPLY_VERIFY_FAILED', 'LightCraft did not apply the requested spot changes as expected; previous state was restored', { details: { index, mismatches } });
    }
    return { photoId: p.id, revision: after.revision, label: undoLabel, before: summarizeSpot(prev, index), spot: summarizeSpot(next, index) };
  }

  async deleteSpot({ photoId, expectedRevision, index, label } = {}) {
    if (!Number.isInteger(index) || index < 0) throw new GradeError('TYPE_INVALID', 'index must be a non-negative integer spot index');
    const before = await this.snapshot();
    const p = this.#requireActive(before, photoId);
    this.#checkRevision(before, expectedRevision);
    const previousDevelop = before.photo.develop;
    const beforeSpots = Array.isArray(before.photo.develop?.spots) ? before.photo.develop.spots : [];
    if (index >= beforeSpots.length) throw new GradeError('VALUE_OUT_OF_RANGE', `spot index ${index} does not exist (photo has ${beforeSpots.length} spot(s))`, { remediation: 'Re-read the photo state; indices shift after deletion.', details: { count: beforeSpots.length } });
    const undoLabel = trimLabel(label, `AI retouch: delete spot #${index}`);
    await this.command('develop.beginInteraction', { label: undoLabel });
    try {
      await this.command('spot.delete', { index });
      await this.command('develop.endInteraction', {});
    } catch (error) {
      try { await this.command('develop.cancelInteraction', {}); } catch {}
      await this.#verifyOrRestore(p.id, previousDevelop);
      throw error;
    }
    const after = await this.snapshot();
    if (after.photo.id !== p.id) throw new GradeError('REVISION_CONFLICT', 'the active photo changed while the spot was being deleted', { details: { expectedPhotoId: p.id, actualPhotoId: after.photo.id } });
    const afterSpots = Array.isArray(after.photo.develop?.spots) ? after.photo.develop.spots : [];
    const expected = beforeSpots.filter((_, i) => i !== index);
    if (canonicalize(afterSpots) !== canonicalize(expected)) {
      await this.#restore(previousDevelop, 'AI grading: restore after spot delete verification failed');
      throw new GradeError('APPLY_VERIFY_FAILED', 'LightCraft did not delete the requested spot as expected; previous state was restored', { details: { index, before: beforeSpots.length, after: afterSpots.length } });
    }
    return { photoId: p.id, revision: after.revision, label: undoLabel, deleted: index, remainingCount: afterSpots.length, remaining: afterSpots.map(summarizeSpot) };
  }

  /** Add one or more red-eye corrections as ONE undoable interaction. */
  async addRedeye({ photoId, expectedRevision, eyes, label } = {}) {
    if (!Array.isArray(eyes) || eyes.length === 0) throw new GradeError('TYPE_INVALID', 'eyes must be a non-empty array');
    if (eyes.length > 8) throw new GradeError('VALUE_OUT_OF_RANGE', 'at most 8 red-eye corrections per call');
    const clean = eyes.map((e, i) => validateRedeyeSpec(e, `eyes[${i}]`));
    const before = await this.snapshot();
    const p = this.#requireActive(before, photoId);
    this.#checkRevision(before, expectedRevision);
    const previousDevelop = before.photo.develop;
    const beforeEyes = Array.isArray(before.photo.develop?.red_eye) ? before.photo.develop.red_eye : [];
    const undoLabel = trimLabel(label, `AI retouch: add ${clean.length} red-eye correction${clean.length === 1 ? '' : 's'}`);
    await this.command('develop.beginInteraction', { label: undoLabel });
    try {
      for (const e of clean) await this.command('redeye.add', e);
      await this.command('develop.endInteraction', {});
    } catch (error) {
      try { await this.command('develop.cancelInteraction', {}); } catch {}
      await this.#verifyOrRestore(p.id, previousDevelop);
      throw error;
    }
    const after = await this.snapshot();
    if (after.photo.id !== p.id) throw new GradeError('REVISION_CONFLICT', 'the active photo changed while red-eye corrections were being added', { details: { expectedPhotoId: p.id, actualPhotoId: after.photo.id } });
    const afterEyes = Array.isArray(after.photo.develop?.red_eye) ? after.photo.develop.red_eye : [];
    const added = afterEyes.slice(beforeEyes.length);
    const mismatches = [];
    if (added.length !== clean.length) mismatches.push({ field: 'count', expected: beforeEyes.length + clean.length, actual: afterEyes.length });
    else {
      clean.forEach((spec, i) => {
        const stored = added[i];
        const center = stored?.center;
        if (!center || Math.abs(center.x - spec.center[0]) > 1e-6 || Math.abs(center.y - spec.center[1]) > 1e-6) mismatches.push({ index: beforeEyes.length + i, field: 'center', expected: spec.center, actual: center ? [center.x, center.y] : null });
        for (const k of ['rx', 'ry']) if (Math.abs(stored[k] - spec[k]) > 1e-6) mismatches.push({ index: beforeEyes.length + i, field: k, expected: spec[k], actual: stored[k] });
        if (spec.pet !== undefined && stored.pet !== spec.pet) mismatches.push({ index: beforeEyes.length + i, field: 'pet', expected: spec.pet, actual: stored.pet });
        if (spec.pupilSize !== undefined && Math.abs(stored.pupil_size - spec.pupilSize) > 1e-6) mismatches.push({ index: beforeEyes.length + i, field: 'pupilSize', expected: spec.pupilSize, actual: stored.pupil_size });
        if (spec.darken !== undefined && Math.abs(stored.darken - spec.darken) > 1e-6) mismatches.push({ index: beforeEyes.length + i, field: 'darken', expected: spec.darken, actual: stored.darken });
      });
    }
    if (mismatches.length) {
      await this.#restore(previousDevelop, 'AI grading: restore after red-eye verification failed');
      throw new GradeError('APPLY_VERIFY_FAILED', 'LightCraft did not store the requested red-eye corrections as expected; previous state was restored', { details: { mismatches } });
    }
    return { photoId: p.id, revision: after.revision, label: undoLabel, addedCount: clean.length, eyes: added.map((e, i) => summarizeEye(e, beforeEyes.length + i)), total: afterEyes.length };
  }

  async deleteRedeye({ photoId, expectedRevision, index, label } = {}) {
    if (!Number.isInteger(index) || index < 0) throw new GradeError('TYPE_INVALID', 'index must be a non-negative integer red-eye index');
    const before = await this.snapshot();
    const p = this.#requireActive(before, photoId);
    this.#checkRevision(before, expectedRevision);
    const previousDevelop = before.photo.develop;
    const beforeEyes = Array.isArray(before.photo.develop?.red_eye) ? before.photo.develop.red_eye : [];
    if (index >= beforeEyes.length) throw new GradeError('VALUE_OUT_OF_RANGE', `red-eye index ${index} does not exist (photo has ${beforeEyes.length} correction(s))`, { remediation: 'Re-read the photo state; indices shift after deletion.', details: { count: beforeEyes.length } });
    const undoLabel = trimLabel(label, `AI retouch: delete red-eye #${index}`);
    await this.command('develop.beginInteraction', { label: undoLabel });
    try {
      await this.command('redeye.delete', { index });
      await this.command('develop.endInteraction', {});
    } catch (error) {
      try { await this.command('develop.cancelInteraction', {}); } catch {}
      await this.#verifyOrRestore(p.id, previousDevelop);
      throw error;
    }
    const after = await this.snapshot();
    if (after.photo.id !== p.id) throw new GradeError('REVISION_CONFLICT', 'the active photo changed while the red-eye correction was being deleted', { details: { expectedPhotoId: p.id, actualPhotoId: after.photo.id } });
    const afterEyes = Array.isArray(after.photo.develop?.red_eye) ? after.photo.develop.red_eye : [];
    const expected = beforeEyes.filter((_, i) => i !== index);
    if (canonicalize(afterEyes) !== canonicalize(expected)) {
      await this.#restore(previousDevelop, 'AI grading: restore after red-eye delete verification failed');
      throw new GradeError('APPLY_VERIFY_FAILED', 'LightCraft did not delete the requested red-eye correction as expected; previous state was restored', { details: { index, before: beforeEyes.length, after: afterEyes.length } });
    }
    return { photoId: p.id, revision: after.revision, label: undoLabel, deleted: index, remainingCount: afterEyes.length, remaining: afterEyes.map(summarizeEye) };
  }

  async #verifyOrRestore(photoId, previousDevelop) {
    try {
      const after = await this.snapshot();
      if (after.photo.id === photoId && canonicalize(after.photo.develop) !== canonicalize(previousDevelop)) {
        await this.#restore(previousDevelop, 'AI grading: restore after failed interaction');
      }
    } catch {}
  }

  #planExport(p, { format = 'jpeg', longEdge = 0, quality = 92, colorSpace, bitDepth, outName, overwrite = false } = {}) {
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
    return { args, target, fmt };
  }

  async #runExport(plan) {
    let result;
    try {
      result = await this.tool('export', plan.args, { timeoutMs: 600000 });
    } catch (error) {
      throw new GradeError('EXPORT_FAILED', `LightCraft export failed: ${error.message}`, { details: error.details });
    }
    const files = Array.isArray(result.value?.files) ? result.value.files : null;
    if (!files || !files.length) {
      throw new GradeError('EXPORT_FAILED', 'LightCraft export returned no files', { details: { value: summarize(result.value) } });
    }
    return files.map((f) => ({ path: f.path, width: f.width, height: f.height, bytes: f.bytes }));
  }

  async exportPhoto({ photoId, expectedRevision, format = 'jpeg', longEdge = 0, quality = 92, colorSpace, bitDepth, outName, overwrite = false } = {}) {
    const snap = await this.snapshot();
    const p = this.#requireActive(snap, photoId);
    this.#checkRevision(snap, expectedRevision);
    const plan = this.#planExport(p, { format, longEdge, quality, colorSpace, bitDepth, outName, overwrite });
    const files = await this.#runExport(plan);
    const after = await this.snapshot();
    return {
      photoId: p.id,
      revision: after.revision,
      files,
    };
  }

  /**
   * Export with a temporary crop: beginInteraction -> crop.set -> export -> cancelInteraction. The interaction is
   * cancelled, never committed, so the photo's develop settings, undo history and revision are left unchanged.
   */
  async exportPhotoWithCrop({ photoId, expectedRevision, cropRect, format = 'jpeg', longEdge = 0, quality = 92, colorSpace, bitDepth, outName, overwrite = false } = {}) {
    if (!Array.isArray(cropRect) || cropRect.length !== 4 || !cropRect.every((v) => typeof v === 'number' && Number.isFinite(v))) {
      throw new GradeError('TYPE_INVALID', 'cropRect must be [x0,y0,x1,y1] normalized to [0,1]');
    }
    const [x0, y0, x1, y1] = cropRect;
    if (x0 < 0 || y0 < 0 || x1 > 1 || y1 > 1 || !(x1 > x0) || !(y1 > y0)) {
      throw new GradeError('VALUE_OUT_OF_RANGE', 'cropRect must satisfy 0 <= x0 < x1 <= 1 and 0 <= y0 < y1 <= 1', { details: { cropRect } });
    }
    const before = await this.snapshot();
    const p = this.#requireActive(before, photoId);
    this.#checkRevision(before, expectedRevision);
    const plan = this.#planExport(p, { format, longEdge, quality, colorSpace, bitDepth, outName, overwrite });
    const previousDevelop = before.photo.develop;
    let files;
    await this.command('develop.beginInteraction', { label: 'AI grading: cropped export' });
    try {
      await this.command('crop.set', { rect: [x0, y0, x1, y1] });
      files = await this.#runExport(plan);
    } finally {
      try { await this.command('develop.cancelInteraction', {}); } catch {}
      try {
        const after = await this.snapshot();
        if (after.photo.id === p.id && canonicalize(after.photo.develop) !== canonicalize(previousDevelop)) {
          await this.#restore(previousDevelop, 'AI grading: restore after cropped export');
        }
      } catch {}
    }
    const restored = await this.snapshot();
    if (restored.photo.id !== p.id || canonicalize(restored.photo.develop) !== canonicalize(previousDevelop)) {
      throw new GradeError('APPLY_VERIFY_FAILED', 'the temporary crop could not be verified as restored after export; re-read the photo state before continuing', { details: { photoId: p.id } });
    }
    return { photoId: p.id, revision: restored.revision, files, crop: { rect: [x0, y0, x1, y1], temporary: true, restored: true } };
  }
}

function trimLabel(label, fallback) {
  const text = typeof label === 'string' && label.trim() ? label.trim() : fallback;
  return text.slice(0, 120);
}

function mapFaceModelError(error, what) {
  const message = String(error?.message ?? '');
  if (/YuNet|face detector|Settings\s*>\s*Faces|model.*not installed|download it/i.test(message)) {
    return new GradeError('FACE_MODEL_MISSING', `LightCraft cannot run ${what}: the YuNet face detector model is not installed`, {
      remediation: 'Open LightCraft (desktop app) › Settings › Faces and install the YuNet face detector manually, or use the manual alternatives: grade_face_set with a face rectangle and grade_retouch_spots with explicit points.',
      details: { engineMessage: message.slice(0, 300) },
    });
  }
  return error;
}

function maskKind(mask) {
  if (!mask || typeof mask !== 'object') return null;
  return mask.kind ?? mask.components?.[0]?.shape?.kind ?? null;
}

function summarizeMask(mask) {
  const shape = mask?.components?.[0]?.shape ?? null;
  const adjust = {};
  for (const [k, v] of Object.entries(mask?.adjust ?? {})) {
    if (typeof v === 'number' && v !== 0) adjust[k] = v;
    else if (typeof v === 'boolean') adjust[k] = v;
  }
  return {
    id: mask.id,
    name: mask.name ?? null,
    kind: maskKind(mask),
    visible: mask.visible !== false,
    invert: mask.invert === true,
    shape,
    adjust: mask.adjust ?? {},
    nonzeroAdjust: adjust,
  };
}

function summarizeSpot(spot, index) {
  return {
    ...(index !== undefined ? { index } : {}),
    mode: spot?.mode ?? null,
    points: Array.isArray(spot?.points) ? spot.points.map((p) => [p.x, p.y]) : [],
    size: spot?.size ?? null,
    feather: spot?.feather ?? null,
    opacity: spot?.opacity ?? null,
    sourceOffset: spot?.source_offset ? [spot.source_offset.x, spot.source_offset.y] : null,
  };
}

function summarizeEye(eye, index) {
  return {
    ...(index !== undefined ? { index } : {}),
    center: eye?.center ? [eye.center.x, eye.center.y] : null,
    rx: eye?.rx ?? null,
    ry: eye?.ry ?? null,
    pet: eye?.pet === true,
    pupilSize: eye?.pupil_size ?? null,
    darken: eye?.darken ?? null,
  };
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
