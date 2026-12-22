#!/usr/bin/env node
/**
 * RAW acceptance probe: develop your own RAW files through an isolated headless LightCraft session.
 * Usage: node scripts/raw-acceptance.mjs <raw-or-folder> [more files/folders...]
 * Writes a JSON report under <dataRoot>/reports/raw-acceptance-*.json and a preview + JPEG export.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GradingRuntime } from '../src/runtime.js';
import { createTools } from '../src/host/tools.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const inputs = process.argv.slice(2).filter((a) => !a.startsWith('--'));
if (!inputs.length) {
  console.error('Usage: node scripts/raw-acceptance.mjs <raw-or-folder> [more files/folders...]');
  process.exit(2);
}
const dataRoot = path.join(root, '.lightcraft-ai-data', 'raw-acceptance');
const runtime = new GradingRuntime({ mode: 'headless', inputFiles: inputs.map((p) => path.resolve(p)), dataRoot, engineVersion: '0.23.0' });
const tools = new Map(createTools(runtime).map((t) => [t.name, t]));
const exec = { signal: new AbortController().signal };
const call = (name, args = {}) => tools.get(name).execute(args, exec);
try {
  const status = await call('grade_status');
  if (!status.reachable) throw new Error(`${status.code}: ${status.message}`);
  const results = [];
  const photos = await runtime.ensureAdapter().queryPhotos({});
  const list = photos?.photos ?? [];
  if (!list.length) throw new Error('No photos were imported from the supplied paths.');
  for (const p of list) {
    const row = { photoId: p.id, fileName: p.fileName, format: p.format, width: p.width, height: p.height, previewOnly: p.previewOnly ?? null };
    try {
      // Make this photo active without touching a user library (headless in-memory session only).
      await runtime.ensureAdapter().command('library.select', { ids: [p.id], active: p.id });
      const m = await call('grade_measure', { photoId: p.id, includePreview: true });
      row.revision = m.revision;
      row.metrics = m.metrics;
      row.previewPath = m.previewPath;
      const exp = await call('grade_export', { photoId: p.id, expectedRevision: m.revision, format: 'jpeg', longEdge: 2048, quality: 92, outName: `raw-acceptance-${p.id}-${Date.now()}.jpg` });
      row.exportPath = exp.files?.[0]?.path ?? null;
      row.ok = true;
    } catch (error) {
      row.ok = false;
      row.error = error.message;
    }
    results.push(row);
  }
  const report = { schema: 'dsh-color.raw-acceptance/v1', createdAt: new Date().toISOString(), engineVersion: status.engine.version, inputs, results };
  const reportPath = path.join(dataRoot, 'reports', `raw-acceptance-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}.json`);
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ reportPath, ok: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results }, null, 2));
} finally {
  await runtime.close();
}
