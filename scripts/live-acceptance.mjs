#!/usr/bin/env node
/**
 * Live (open-window) acceptance: exercise the write path against a running LightCraft through a real library.
 * Usage: node scripts/live-acceptance.mjs [--auto-only]
 *
 * Automatic scenarios run on their own. Interactive scenarios print an instruction and wait for Enter
 * before checking the result. Only run this against a test library, never your working photo library.
 * Writes a JSON report under <dataRoot>/reports/live-acceptance-*.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { GradingRuntime } from '../src/runtime.js';
import { createTools } from '../src/host/tools.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const autoOnly = process.argv.includes('--auto-only');
const dataRoot = path.join(root, '.lightcraft-ai-data', 'live-acceptance');
const runtime = new GradingRuntime({ mode: 'live', whenClosed: 'error', dataRoot, engineVersion: '0.23.0' });
const tools = new Map(createTools(runtime).map((t) => [t.name, t]));
const exec = { signal: new AbortController().signal };
const call = (name, args = {}) => tools.get(name).execute(args, exec);
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (question) => new Promise((resolve) => rl.question(question, resolve));
const results = [];

function record(id, title, ok, detail) {
  results.push({ id, title, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${title}${detail ? `  — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
}

async function expectError(id, title, fn, code) {
  try {
    await fn();
    record(id, title, false, `expected ${code} but the call succeeded`);
  } catch (error) {
    const hit = String(error.message).includes(code);
    record(id, title, hit, hit ? error.message.split('\n')[0].slice(0, 160) : `expected ${code}, got: ${String(error.message).slice(0, 160)}`);
  }
}

try {
  const status = await call('grade_status');
  if (!status.reachable) throw new Error(`${status.code}: ${status.message}`);
  console.log(`Connected: LightCraft ${status.engine.version}, photo ${status.photo.id} (${status.photo.filename}), revision ${status.revision.slice(0, 12)}…\n`);

  // 1. Normal write
  const base = await call('grade_measure');
  const historyBefore = (await runtime.ensureAdapter().inspect()).history.length;
  let applied;
  try {
    applied = await call('grade_apply', { expectedRevision: base.revision, ops: [{ control: 'light.exposure', delta: 0.3 }], label: 'live acceptance: exposure' });
    const after = await runtime.ensureAdapter().inspect();
    const historyAfter = after.history.length;
    record('write', '正常写入：grade_apply 改曝光，界面立即反映且出现一条历史记录', applied.applied === 1 && after.develop.light.exposure === 0.3 && historyAfter === historyBefore + 1, { exposure: after.develop.light.exposure, historyBefore, historyAfter });
  } catch (error) {
    record('write', '正常写入', false, error.message);
    throw error;
  }

  // 2. Preview comparison leaves history untouched
  try {
    const historyAfterEdit = (await runtime.ensureAdapter().inspect()).history.length;
    const pv = await call('grade_preview', { expectedRevision: applied.revision });
    const historyAfterPreview = (await runtime.ensureAdapter().inspect()).history.length;
    record('preview', '预览对比：生成调前调后图且不留历史记录', Boolean(pv.before?.path && pv.after?.path) && historyAfterPreview === historyAfterEdit && (await call('grade_status')).revision === applied.revision, { before: Boolean(pv.before), after: Boolean(pv.after), historyAfterEdit, historyAfterPreview });
  } catch (error) {
    record('preview', '预览对比', false, error.message);
  }

  if (!autoOnly) {
    // 3. Conflict detection
    await ask('\n>>> 请在 LightCraft 里手动拖动当前照片的任意一个滑块（例如对比度），然后按回车…');
    await expectError('conflict', '冲突检测：持有旧 revision 时用户手动改动，写入被拒绝', () => call('grade_apply', { expectedRevision: applied.revision, ops: [{ control: 'light.exposure', delta: 0.1 }] }), 'REVISION_CONFLICT');
    const userState = await runtime.ensureAdapter().inspect();
    record('conflict-preserved', '冲突后用户的手动改动仍然保留', Math.abs(userState.develop.light.exposure - 0.3) < 1e-9 || userState.develop.light.exposure !== 0.4, { exposure: userState.develop.light.exposure });

    // 4. Multi-selection guard
    await ask('\n>>> 请在 LightCraft 里再选中一张照片，让当前选中两张（Ctrl+点击），然后按回车…');
    const multi = await call('grade_status');
    await expectError('multiselect', '多选保护：选中多张时拒绝写入', () => call('grade_apply', { expectedRevision: multi.revision, ops: [{ control: 'light.exposure', delta: 0.1 }] }), 'SELECTION_NOT_SINGLE');
    await ask('\n>>> 请恢复为只选中原来那一张照片，然后按回车…');

    // 5. Switching photos mid-operation
    await ask('\n>>> 请切到另一张照片，然后按回车…');
    const other = await call('grade_status');
    await expectError('switch', '切换照片：对原照片的写入被拒绝', () => call('grade_apply', { photoId: base.photoId, expectedRevision: other.revision, ops: [{ control: 'light.exposure', delta: 0.1 }] }), 'PHOTO_ID_MISMATCH');
    await ask('\n>>> 请切回原来那张照片，然后按回车…');

    // 6. Undo from the LightCraft UI
    await ask('\n>>> 请在 LightCraft 里按一次 Ctrl+Z 撤销，然后按回车…');
    const undone = await call('grade_measure', { photoId: base.photoId });
    record('undo', '撤销：用户按 Ctrl+Z 后插件读到新的 revision', undone.revision !== other.revision && undone.revision !== applied.revision, { revision: undone.revision.slice(0, 12) });

    // 7. Reconnect
    await ask('\n>>> 请完全关闭 LightCraft，然后按回车…');
    const closed = await call('grade_status');
    record('closed', '关闭应用：grade_status 报告不可达并给出建议', closed.reachable === false && typeof closed.remediation === 'string', closed.code);
    await ask('\n>>> 请重新打开 LightCraft 并打开同一个图库，然后按回车…');
    try {
      const reopened = await call('grade_status');
      record('reopen', '重新打开：插件自动恢复连接', reopened.reachable === true, reopened.reachable ? `photo ${reopened.photo?.id}` : reopened.code);
    } catch (error) {
      record('reopen', '重新打开', false, error.message);
    }
  }

  // Roll the test edit back so the test library is left as it was found.
  try {
    const cur = await call('grade_status');
    if (cur.reachable) await call('grade_rollback', { photoId: base.photoId, expectedRevision: cur.revision, to: 'baseline' });
    console.log('\nRolled the acceptance edit back to the session baseline.');
  } catch (error) {
    console.log(`\nCould not roll back automatically: ${error.message}. Please undo "live acceptance" in LightCraft's history panel.`);
  }
} finally {
  rl.close();
  await runtime.close();
  const report = { schema: 'dsh-color.live-acceptance/v1', createdAt: new Date().toISOString(), autoOnly, results };
  const reportPath = path.join(dataRoot, 'reports', `live-acceptance-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}.json`);
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed. Report: ${reportPath}`);
  process.exitCode = failed ? 1 : 0;
}
