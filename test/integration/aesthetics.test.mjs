import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { GradingRuntime } from '../../src/runtime.js';
import { createTools } from '../../src/host/tools.js';

const dataRoot = path.join(process.cwd(), '.test-data', `aesthetics-${process.pid}`);
const exec = { signal: new AbortController().signal };

test('look library tools: list, get, palette, recommend and apply on real LightCraft demo', async (t) => {
  let rt;
  try {
    fs.rmSync(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    rt = new GradingRuntime({ mode: 'headless', demo: true, dataRoot, engineVersion: '0.23.0' });
    const call = (name, args = {}) => createTools(rt).find((x) => x.name === name).execute(args, exec);
    await call('grade_status');
    assert.equal((await call('grade_look_list', { family: 'cinematic' })).count, 3);
    const got = await call('grade_look_get', { lookId: 'cinematic-teal-orange' });
    assert.equal(got.look.id, 'cinematic-teal-orange');
    assert.equal(got.look.palette.colors.length, 6);
    assert.equal((await call('grade_look_palette', { school: 'neon' })).count, 3);

    const m0 = await call('grade_measure');
    const rec = await call('grade_look_recommend', { limit: 5 });
    assert.equal(rec.recommendations.length, 5);
    assert.ok(rec.recommendations[0].matchScore >= rec.recommendations[4].matchScore);

    const applied = await call('grade_look_apply', { lookId: 'cinematic-teal-orange', expectedRevision: m0.revision, maxIterations: 4 });
    assert.equal(applied.lookId, 'cinematic-teal-orange');
    assert.ok(applied.afterMatchScore >= applied.beforeMatchScore, 'look apply should not reduce match score');
    assert.ok(applied.iterations >= 0);
    assert.ok(applied.evaluation);
  } catch (error) {
    if (/CLI not available|ENOENT/i.test(String(error.message))) { t.skip(error.message); return; }
    throw error;
  } finally {
    if (rt) await rt.close();
    try { fs.rmSync(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
  }
});
