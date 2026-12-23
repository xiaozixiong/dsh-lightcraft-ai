import test from 'node:test';
import assert from 'node:assert/strict';
import { validateReview, reviewIsStale, buildReviewInstructions, reviewLogCounts, REVIEW_RUBRIC } from '../../src/core/review.js';

const good = () => ({
  verdict: 'needs_work',
  confidence: 0.8,
  summary: '整体干净，但窗边高光偏亮。',
  strengths: ['肤色自然'],
  issues: [{ dimension: 'exposure', severity: 'medium', note: '左上高光溢出' }],
  suggestions: [{ direction: 'reduce_highlights', note: '把高光收回一点', strength: 'slight' }],
});

test('validateReview accepts a valid review and normalizes defaults', () => {
  const r = validateReview(good());
  assert.equal(r.verdict, 'needs_work');
  assert.equal(r.confidence, 0.8);
  assert.equal(r.issues.length, 1);
  assert.equal(r.suggestions[0].strength, 'slight');
  const min = validateReview({ verdict: 'good', confidence: 0.5, summary: 'ok' });
  assert.deepEqual(min, { verdict: 'good', confidence: 0.5, summary: 'ok', strengths: [], issues: [], suggestions: [] });
});

test('validateReview rejects missing/unknown fields and bad enums with REVIEW_SCHEMA_INVALID', () => {
  assert.throws(() => validateReview({ ...good(), extra: 1 }), /unknown field/);
  assert.throws(() => validateReview({ ...good(), verdict: 'great' }), /verdict/);
  assert.throws(() => validateReview({ ...good(), confidence: 1.2 }), /confidence/);
  assert.throws(() => validateReview({ ...good(), summary: '' }), /summary/);
  assert.throws(() => validateReview({ ...good(), strengths: ['a', 'b', 'c', 'd'] }), /strengths/);
  assert.throws(() => validateReview({ ...good(), issues: [{ dimension: 'bad', severity: 'low', note: 'x' }] }), /dimension/);
  assert.throws(() => validateReview({ ...good(), suggestions: [{ direction: 'make_it_pop', note: 'x' }] }), /direction/);
  assert.throws(() => validateReview({ ...good(), issues: [{ dimension: 'color', severity: 'low', note: 'x', extra: 1 }] }), /unknown field/);
  try { validateReview({ verdict: 'good' }); } catch (e) { assert.equal(e.code, 'REVIEW_SCHEMA_INVALID'); assert.ok(e.details.path === 'review.confidence'); }
});

test('review limits match the documented schema and text is trimmed', () => {
  const r = validateReview({ verdict: 'uncertain', confidence: 0.33, summary: '  hello\u200B  ' });
  assert.equal(r.summary, 'hello');
  assert.equal(r.confidence, 0.33);
  assert.deepEqual(buildReviewInstructions({ question: ' 好看吗 ', scope: 'style' }).questions, [...REVIEW_RUBRIC.questions]);
  assert.equal(buildReviewInstructions().advisory, true);
  assert.equal(buildReviewInstructions().responseShape.verdict, 'good | needs_work | uncertain');
  assert.deepEqual(reviewLogCounts(r), { verdict: 'uncertain', confidence: 0.33, issueCount: 0, suggestionCount: 0 });
});

test('reviewIsStale only accepts the exact revision', () => {
  assert.equal(reviewIsStale({ revision: 'a' }, 'a'), false);
  assert.equal(reviewIsStale({ revision: 'a' }, 'b'), true);
  assert.equal(reviewIsStale(null, 'a'), false);
});
