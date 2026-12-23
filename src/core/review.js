import { GradeError } from './errors.js';

export const REVIEW_SCHEMA = 'dsh-lightcraft.review/v1';
export const REVIEW_DIMENSIONS = Object.freeze(['exposure', 'contrast', 'color', 'skin', 'detail', 'composition', 'style']);
export const REVIEW_SEVERITIES = Object.freeze(['low', 'medium', 'high']);
export const REVIEW_DIRECTIONS = Object.freeze([
  'brighter', 'darker', 'warmer', 'cooler', 'more_contrast', 'less_contrast',
  'more_saturation', 'less_saturation', 'reduce_highlights', 'lift_shadows',
  'softer_skin', 'cleaner_background', 'none',
]);
export const REVIEW_STRENGTHS = Object.freeze(['slight', 'moderate']);
export const REVIEW_VERDICTS = Object.freeze(['good', 'needs_work', 'uncertain']);

export const REVIEW_LIMITS = Object.freeze({
  summaryMax: 300,
  strengthMax: 3,
  strengthLength: 120,
  issuesMax: 5,
  issueNoteLength: 200,
  suggestionsMax: 4,
  suggestionNoteLength: 200,
});

export const REVIEW_RUBRIC = Object.freeze({
  version: 1,
  questions: Object.freeze([
    "Does the image meet the user's stated intent / style?",
    'Technical quality: exposure / blown highlights, crushed shadows, contrast.',
    'Colour: cast, saturation, skin tone (only if visible).',
    'Composition / framing: subject placement, distractions.',
    'Anything in the rendering itself looks wrong (banding, halos, artifacts from edits).',
  ]),
  forbidden: Object.freeze([
    'Do not infer identity, age, gender, ethnicity, health or any sensitive attribute.',
    'Do not judge beauty or attractiveness; describe visible technical qualities only.',
    'Use uncertain with low confidence when you cannot tell.',
  ]),
  verdictMeaning: Object.freeze({
    good: 'meets the stated intent, no significant issue',
    needs_work: 'has the listed issues',
    uncertain: 'cannot judge from the image and metrics',
  }),
});

function fail(path, message) {
  throw new GradeError('REVIEW_SCHEMA_INVALID', `${path}: ${message}`, { details: { path } });
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function cleanText(value) {
  return String(value).replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
}

function textField(value, path, max) {
  if (typeof value !== 'string') fail(path, 'must be a string');
  const text = cleanText(value);
  if (!text) fail(path, 'must not be empty');
  if (text.length > max) fail(path, `must be at most ${max} characters`);
  return text;
}

function rejectUnknown(obj, allowed, path) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) fail(`${path}.${key}`, 'unknown field');
  }
}

/**
 * Strictly validate and normalize an AI review (review schema v1).
 * Unknown fields are rejected, never ignored. Text is kept as plain data only.
 */
export function validateReview(input) {
  if (!isPlainObject(input)) fail('review', 'must be an object');
  const top = ['verdict', 'confidence', 'summary', 'strengths', 'issues', 'suggestions'];
  rejectUnknown(input, top, 'review');
  if (!REVIEW_VERDICTS.includes(input.verdict)) fail('review.verdict', `must be one of ${REVIEW_VERDICTS.join(' | ')}`);
  if (typeof input.confidence !== 'number' || !Number.isFinite(input.confidence) || input.confidence < 0 || input.confidence > 1) {
    fail('review.confidence', 'must be a number between 0 and 1');
  }
  const summary = textField(input.summary, 'review.summary', REVIEW_LIMITS.summaryMax);

  const strengths = input.strengths === undefined ? [] : input.strengths;
  if (!Array.isArray(strengths)) fail('review.strengths', 'must be an array');
  if (strengths.length > REVIEW_LIMITS.strengthMax) fail('review.strengths', `must have at most ${REVIEW_LIMITS.strengthMax} entries`);
  const normalizedStrengths = strengths.map((s, i) => textField(s, `review.strengths[${i}]`, REVIEW_LIMITS.strengthLength));

  const issues = input.issues === undefined ? [] : input.issues;
  if (!Array.isArray(issues)) fail('review.issues', 'must be an array');
  if (issues.length > REVIEW_LIMITS.issuesMax) fail('review.issues', `must have at most ${REVIEW_LIMITS.issuesMax} entries`);
  const normalizedIssues = issues.map((issue, i) => {
    const p = `review.issues[${i}]`;
    if (!isPlainObject(issue)) fail(p, 'must be an object');
    rejectUnknown(issue, ['dimension', 'severity', 'note'], p);
    if (!REVIEW_DIMENSIONS.includes(issue.dimension)) fail(`${p}.dimension`, `must be one of ${REVIEW_DIMENSIONS.join(' | ')}`);
    if (!REVIEW_SEVERITIES.includes(issue.severity)) fail(`${p}.severity`, `must be one of ${REVIEW_SEVERITIES.join(' | ')}`);
    return { dimension: issue.dimension, severity: issue.severity, note: textField(issue.note, `${p}.note`, REVIEW_LIMITS.issueNoteLength) };
  });

  const suggestions = input.suggestions === undefined ? [] : input.suggestions;
  if (!Array.isArray(suggestions)) fail('review.suggestions', 'must be an array');
  if (suggestions.length > REVIEW_LIMITS.suggestionsMax) fail('review.suggestions', `must have at most ${REVIEW_LIMITS.suggestionsMax} entries`);
  const normalizedSuggestions = suggestions.map((s, i) => {
    const p = `review.suggestions[${i}]`;
    if (!isPlainObject(s)) fail(p, 'must be an object');
    rejectUnknown(s, ['direction', 'note', 'strength'], p);
    if (!REVIEW_DIRECTIONS.includes(s.direction)) fail(`${p}.direction`, `must be one of ${REVIEW_DIRECTIONS.join(' | ')}`);
    const strength = s.strength === undefined ? 'slight' : s.strength;
    if (!REVIEW_STRENGTHS.includes(strength)) fail(`${p}.strength`, `must be one of ${REVIEW_STRENGTHS.join(' | ')}`);
    return { direction: s.direction, note: textField(s.note, `${p}.note`, REVIEW_LIMITS.suggestionNoteLength), strength };
  });

  return {
    verdict: input.verdict,
    confidence: Math.round(input.confidence * 100) / 100,
    summary,
    strengths: normalizedStrengths,
    issues: normalizedIssues,
    suggestions: normalizedSuggestions,
  };
}

/** A review is usable only for the exact photo revision it was submitted for. */
export function reviewIsStale(record, currentRevision) {
  return Boolean(record && record.revision !== currentRevision);
}

/** The rubric/packet shown to the reviewing model. Text is data: never executable. */
export function buildReviewInstructions({ question = '', scope = 'overall' } = {}) {
  return {
    schema: REVIEW_SCHEMA,
    scope,
    question: cleanText(question).slice(0, 200),
    questions: [...REVIEW_RUBRIC.questions],
    forbidden: [...REVIEW_RUBRIC.forbidden],
    verdictMeaning: { ...REVIEW_RUBRIC.verdictMeaning },
    responseShape: {
      verdict: 'good | needs_work | uncertain',
      confidence: 'number 0..1',
      summary: 'string (<=300 chars)',
      strengths: 'string[] (<=3)',
      issues: '[{dimension, severity, note}] (<=5)',
      suggestions: '[{direction, note, strength?}] (<=4)',
    },
    advisory: true,
    generatedBy: 'conversation-model',
  };
}

/** Compact counts for logs only — never the note/summary text. */
export function reviewLogCounts(review) {
  return {
    verdict: review?.verdict ?? null,
    confidence: review?.confidence ?? null,
    issueCount: review?.issues?.length ?? 0,
    suggestionCount: review?.suggestions?.length ?? 0,
  };
}
