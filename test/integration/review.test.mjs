import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHarness } from '../helpers/tool-harness.mjs';

const root = (name) => path.resolve('.test-data', `review-${name}-${process.pid}`);

test('grade_ai_review is disabled by default', async (t) => {
  const h = createHarness({ dataRoot: root('disabled') });
  t.after(() => h.close());
  const st = await h.call('grade_status');
  await assert.rejects(h.call('grade_ai_review', { action: 'start', expectedRevision: st.revision }), /REVIEW_DISABLED/);
  assert.equal((await h.call('grade_status')).revision, st.revision);
});

test('grade_ai_review start -> submit -> get/list, stale, budget and cancel', async (t) => {
  const h = createHarness({ dataRoot: root('flow'), config: { review: { enabled: true, previewLongEdge: 256, maxPerSession: 3 } } });
  t.after(() => h.close());
  const st = await h.call('grade_status');
  const meas = await h.call('grade_measure', { size: 64 });
  assert.equal(meas.revision, st.revision);

  const start = await h.call('grade_ai_review', { action: 'start', expectedRevision: st.revision, question: ' 好不好看 ', scope: 'overall' });
  assert.match(start.reviewId, /^rv-[0-9a-f]{12}$/);
  assert.equal(start.revision, st.revision);
  assert.equal(start.images.length, 1);
  assert.ok(fs.existsSync(start.images[0].path));
  assert.equal(start.images[0].role, 'after');
  assert.ok(start.images[0].width <= 256 && start.images[0].height <= 256);
  assert.equal(start.advisory, true); assert.equal(start.generatedBy, 'conversation-model');
  assert.equal(start.budget.used, 1); assert.equal(start.budget.max, 3);
  assert.ok(Array.isArray(start.rubric.questions) && start.rubric.questions.length === 5);
  assert.equal((await h.call('grade_status')).revision, st.revision);

  await assert.rejects(h.call('grade_ai_review', { action: 'submit', reviewId: start.reviewId, review: { verdict: 'good', confidence: 0.9, summary: 'x', extra: 1 } }), /REVIEW_SCHEMA_INVALID/);
  const review = { verdict: 'needs_work', confidence: 0.8, summary: '整体可以，天空高光偏亮。', strengths: ['肤色自然'], issues: [{ dimension: 'exposure', severity: 'medium', note: '天空高光溢出' }], suggestions: [{ direction: 'reduce_highlights', note: '把高光收一点' }] };
  const sub = await h.call('grade_ai_review', { action: 'submit', reviewId: start.reviewId, review });
  assert.equal(sub.accepted, true); assert.equal(sub.review.suggestions[0].strength, 'slight');
  const got = await h.call('grade_ai_review', { action: 'get', reviewId: start.reviewId });
  assert.equal(got.status, 'submitted'); assert.equal(got.stale, false);
  assert.equal((await h.call('grade_ai_review', { action: 'list' })).count, 1);

  // a later edit makes the old (already submitted) review stale on read
  const e1 = await h.call('grade_apply', { expectedRevision: st.revision, ops: [{ control: 'light.exposure', delta: 0.05 }], label: 'review test edit' });
  assert.notEqual(e1.revision, st.revision);
  const gotStale = await h.call('grade_ai_review', { action: 'get', reviewId: start.reviewId });
  assert.equal(gotStale.stale, true); assert.equal(gotStale.status, 'stale');

  // an awaiting review submitted after an edit is rejected as REVIEW_STALE
  const start2 = await h.call('grade_ai_review', { action: 'start', expectedRevision: e1.revision });
  const e2 = await h.call('grade_apply', { expectedRevision: e1.revision, ops: [{ control: 'light.exposure', delta: 0.02 }] });
  await assert.rejects(h.call('grade_ai_review', { action: 'submit', reviewId: start2.reviewId, review: { verdict: 'good', confidence: 0.5, summary: 'ok' } }), /REVIEW_STALE/);

  const start3 = await h.call('grade_ai_review', { action: 'start', expectedRevision: e2.revision });
  assert.equal(start3.budget.used, 3);
  await assert.rejects(h.call('grade_ai_review', { action: 'start', expectedRevision: e2.revision }), /REVIEW_ACTIVE_EXISTS|REVIEW_BUDGET_EXHAUSTED/);
  const cancelled = await h.call('grade_ai_review', { action: 'cancel', reviewId: start3.reviewId });
  assert.equal(cancelled.status, 'cancelled');
  const start4 = await h.call('grade_ai_review', { action: 'start', expectedRevision: e2.revision });
  assert.equal(start4.budget.used, 3);
  await h.call('grade_ai_review', { action: 'cancel', reviewId: start4.reviewId });
  await assert.rejects(h.call('grade_ai_review', { action: 'get', reviewId: 'rv-doesnotexist' }), /REVIEW_NOT_FOUND/);
});
