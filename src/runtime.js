import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GradeError } from './core/errors.js';
import { LightcraftAdapter } from './engine/adapter.js';

export const PLUGIN_VERSION = '0.4.2';

const here = path.dirname(fileURLToPath(import.meta.url));
export const PLUGIN_DIR = path.resolve(here, '..');

const DEFAULTS = {
  engineVersion: '0.23.0',
  mode: 'headless',
  whenClosed: 'error',
  demo: false,
  previewLongEdge: 1024,
  measureSize: 256,
  maxOutputMegapixels: 200,
  maxIterations: 6,
  clipThresholds: {},
  review: { enabled: false, previewLongEdge: 768, maxPerSession: 3, ttlMinutes: 10 },
  panel: { previewLongEdge: 512 },
};

function devCliCandidates(pluginDir) {
  return [
    path.join(pluginDir, '.tools', 'lightcraft-0.23.0', 'lightcraft-0.23.0-windows-x64-portable', 'lightcraft-cli.exe'),
    path.join(pluginDir, '.tools', 'lightcraft', 'lightcraft-cli.exe'),
  ];
}

export function resolveCliPath(config, pluginDir = PLUGIN_DIR) {
  const candidates = [];
  if (config.lightcraftCliPath) candidates.push(config.lightcraftCliPath);
  if (process.env.LIGHTCRAFT_CLI) candidates.push(process.env.LIGHTCRAFT_CLI);
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    candidates.push(path.join(local, 'Programs', 'ArtCraft', 'LightCraft', 'lightcraft-cli.exe'));
    candidates.push('C:\\Program Files\\ArtCraft\\LightCraft\\lightcraft-cli.exe');
    candidates.push('C:\\Program Files (x86)\\ArtCraft\\LightCraft\\lightcraft-cli.exe');
    candidates.push(...devCliCandidates(pluginDir));
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/LightCraft.app/Contents/MacOS/lightcraft-cli');
    candidates.push(...devCliCandidates(pluginDir));
  } else {
    candidates.push('/usr/bin/lightcraft-cli');
    candidates.push(...devCliCandidates(pluginDir));
  }
  for (const c of candidates) {
    try { if (c && fs.statSync(c).isFile()) return c; } catch {}
  }
  throw new GradeError('ENGINE_NOT_INSTALLED', 'lightcraft-cli was not found', {
    remediation: `Install LightCraft v${config.engineVersion || DEFAULTS.engineVersion} from https://github.com/storytold/lightcraft/releases and/or set config.lightcraftCliPath (or env LIGHTCRAFT_CLI) to the full path of lightcraft-cli${process.platform === 'win32' ? '.exe' : ''}.`,
  });
}

export function buildEngineArgs(config) {
  const mode = config.mode || DEFAULTS.mode;
  const whenClosed = config.whenClosed || DEFAULTS.whenClosed;
  if (mode === 'connect') return ['mcp', '--connect', config.connectAddress || '127.0.0.1:7980'];
  if (mode === 'headless') {
    const args = ['mcp', '--headless'];
    if (config.demo) args.push('--demo');
    else if (config.libraryPath) args.push('--library', String(config.libraryPath));
    else if (Array.isArray(config.inputFiles) && config.inputFiles.length) args.push(...config.inputFiles.map(String));
    return args;
  }
  // Live mode: lightcraft-cli rejects --when-closed together with --demo/--library/--headless
  // ("this session works without a window"). Those options are only valid in headless mode.
  const args = ['mcp'];
  if (['error', 'launch', 'headless'].includes(whenClosed)) args.push('--when-closed', whenClosed);
  return args;
}

/** Owns data directories, the single engine adapter, and per-photo session memory (baseline/best). */
export class GradingRuntime {
  constructor(config = {}) {
    this.config = { ...DEFAULTS, ...config };
    this.config.review = { ...DEFAULTS.review, ...(config.review && typeof config.review === 'object' ? config.review : {}) };
    this.config.panel = { ...DEFAULTS.panel, ...(config.panel && typeof config.panel === 'object' ? config.panel : {}) };
    this.pluginDir = config.pluginDir || PLUGIN_DIR;
    this.dataRoot = path.resolve(config.dataRoot || process.env.LIGHTCRAFT_AI_DATA || path.join(this.pluginDir, '.lightcraft-ai-data'));
    this.dirs = {
      root: this.dataRoot,
      outputs: path.join(this.dataRoot, 'exports'),
      previews: path.join(this.dataRoot, 'previews'),
      recipes: path.join(this.dataRoot, 'recipes'),
      reports: path.join(this.dataRoot, 'reports'),
      logs: path.join(this.dataRoot, 'logs'),
      inputs: path.join(this.dataRoot, 'inputs'),
      calibration: path.join(this.dataRoot, 'calibration'),
      tmp: path.join(this.dataRoot, 'tmp'),
    };
    for (const d of Object.values(this.dirs)) fs.mkdirSync(d, { recursive: true });
    this.sessions = new Map();
    this.adapter = null;
  }

  ensureAdapter() {
    if (this.adapter) return this.adapter;
    const cliPath = resolveCliPath(this.config, this.pluginDir);
    const args = buildEngineArgs(this.config);
    const adapter = new LightcraftAdapter({
      cliPath,
      args,
      expectedVersion: this.config.engineVersion,
      outputRoot: this.dirs.outputs,
      previewsDir: this.dirs.previews,
      measureSize: this.config.measureSize,
      maxOutputMegapixels: this.config.maxOutputMegapixels,
      clipThresholds: this.config.clipThresholds,
      env: { TEMP: this.dirs.tmp, TMP: this.dirs.tmp, TMPDIR: this.dirs.tmp },
      cwd: this.dataRoot,
      logger: (event) => this.log(event),
    });
    adapter.modeLabel = this.config.mode;
    this.adapter = adapter;
    return adapter;
  }

  log(event) {
    try {
      const line = JSON.stringify({ at: new Date().toISOString(), ...event });
      fs.appendFileSync(path.join(this.dirs.logs, 'events.jsonl'), line + '\n');
    } catch {}
    try {
      const writeTools = new Set(['grade_apply', 'grade_optimize', 'grade_look_apply', 'grade_auto', 'grade_recipe_apply', 'grade_rollback', 'grade_portrait_workflow']);
      if (event && writeTools.has(event.tool) && Number.isInteger(event.photoId)) {
        const before = event.revisionBefore ?? event.startRevision ?? null;
        const after = event.revisionAfter ?? event.finalRevision ?? null;
        if (before && after && before !== after) {
          const opCount = Array.isArray(event.diff) ? event.diff.length
            : Array.isArray(event.changed) ? event.changed.length
              : Number.isInteger(event.iterations) ? event.iterations
                : Number.isInteger(event.undoableSteps) ? event.undoableSteps : 0;
          this.recordActivity(event.photoId, { tool: event.tool, label: event.label ?? null, revisionBefore: before, revisionAfter: after, opCount, undoable: true });
        }
      }
    } catch {}
  }

  /** Keep previews/ from growing without bound: drop the oldest files once the cap is exceeded. */
  prunePreviews(limit = 200) {
    try {
      const dir = this.dirs.previews;
      const files = fs.readdirSync(dir).map((name) => ({ name, mtime: fs.statSync(path.join(dir, name)).mtimeMs })).sort((x, y) => x.mtime - y.mtime);
      for (const f of files.slice(0, Math.max(0, files.length - limit))) fs.rmSync(path.join(dir, f.name), { force: true });
    } catch {}
  }

  session(photoId) {
    let s = this.sessions.get(photoId);
    if (!s) {
      // faces and lastSkin live only in this in-memory session: never written to recipes, exports, logs or disk.
      s = { photoId, baseline: null, best: null, faces: null, lastSkin: null, lastEvaluation: null, activity: [], reviews: new Map(), reviewOrder: [], startedAt: new Date().toISOString() };
      this.sessions.set(photoId, s);
    }
    return s;
  }

  /** Append a short activity record (no image or skin point data). Keeps the last 20 entries. */
  recordActivity(photoId, entry = {}) {
    const s = this.session(photoId);
    const item = {
      id: `act-${s.activity.length + 1}-${Date.now().toString(36)}`,
      at: new Date().toISOString(),
      tool: entry.tool ?? null,
      label: entry.label ?? null,
      revisionBefore: entry.revisionBefore ?? null,
      revisionAfter: entry.revisionAfter ?? null,
      opCount: Number.isInteger(entry.opCount) ? entry.opCount : 0,
      undoable: entry.undoable !== false,
    };
    s.activity.push(item);
    if (s.activity.length > 20) s.activity.splice(0, s.activity.length - 20);
    return item;
  }

  /** Measure a reference image in an isolated headless LightCraft session; never touch the user's library. */
  async measureReference({ fileName, size } = {}) {
    if (typeof fileName !== 'string' || !fileName.trim()) throw new GradeError('TYPE_INVALID', 'fileName must be a non-empty file name');
    if (fileName.includes('/') || fileName.includes('\\') || fileName.includes('..')) {
      throw new GradeError('OUTPUT_PATH_FORBIDDEN', 'fileName must be a plain file name inside the inputs/ directory');
    }
    const file = path.resolve(this.dirs.inputs, fileName);
    if (!file.startsWith(path.resolve(this.dirs.inputs) + path.sep)) throw new GradeError('OUTPUT_PATH_FORBIDDEN', 'reference path escapes inputs/');
    if (!fs.existsSync(file)) throw new GradeError('INPUT_NOT_FOUND', `reference image not found: ${fileName}`, { remediation: `Put the reference image in ${this.dirs.inputs} first.` });
    if (!/\.(jpe?g|png|tiff?|webp|dng|cr2|cr3|arw|nef|raf|rw2|orf|pef)$/i.test(fileName)) throw new GradeError('TYPE_INVALID', 'reference must be an image/RAW file');
    const tmp = path.join(this.dirs.tmp, `reference-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    fs.mkdirSync(tmp, { recursive: true });
    const cliPath = resolveCliPath(this.config, this.pluginDir);
    const adapter = new LightcraftAdapter({
      cliPath,
      args: ['mcp', '--headless', file],
      expectedVersion: this.config.engineVersion,
      outputRoot: tmp,
      previewsDir: tmp,
      measureSize: this.config.measureSize,
      maxOutputMegapixels: this.config.maxOutputMegapixels,
      clipThresholds: this.config.clipThresholds,
      env: { TEMP: tmp, TMP: tmp, TMPDIR: tmp },
      cwd: tmp,
    });
    try {
      await adapter.connect();
      const result = await adapter.measure({ size: Number.isInteger(size) ? size : this.config.measureSize });
      return { ...result, source: { fileName, path: file } };
    } catch (error) {
      throw error instanceof GradeError ? error : new GradeError('REFERENCE_FAILED', `failed to measure reference image: ${error.message}`);
    } finally {
      try { await adapter.close(); } catch {}
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
    }
  }

  async close() {
    if (this.adapter) await this.adapter.close();
    this.adapter = null;
  }
}
