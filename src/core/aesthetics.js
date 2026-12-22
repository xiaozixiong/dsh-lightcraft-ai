import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { GradeError } from './errors.js';

const LOOKS_PATH = fileURLToPath(new URL('../../resources/looks.json', import.meta.url));
const PALETTES_PATH = fileURLToPath(new URL('../../resources/palettes.director-sample-30.json', import.meta.url));

const METRIC_OF = {
  medianLuma: 'lumaMedian',
  meanLuma: 'lumaMean',
  contrastSpread: 'lumaSpread',
  warmth: 'colorCastRB',
  greenMagenta: 'colorCastGM',
  skinShare: 'skinShare',
};
const CAP_OF = { shadowClipMax: 'shadowClip', highlightClipMax: 'highlightClip', clippedWhiteMax: 'clippedWhite', clippedBlackMax: 'clippedBlack' };
const RANGE_WEIGHT = { medianLuma: 1, meanLuma: 0.5, contrastSpread: 0.8, warmth: 1, greenMagenta: 0.8, skinShare: 0.4 };
const CAP_WEIGHT = 2;
const COLOR_FIELDS = new Set(['warmth', 'greenMagenta', 'skinShare']);

let _looks;
let _palettes;

export function loadLookLibrary() {
  if (!_looks) _looks = JSON.parse(fs.readFileSync(LOOKS_PATH, 'utf8'));
  return _looks;
}
export function loadPaletteLibrary() {
  if (!_palettes) _palettes = JSON.parse(fs.readFileSync(PALETTES_PATH, 'utf8'));
  return _palettes;
}

function lower(s) { return String(s ?? '').toLowerCase(); }
function matchesQuery(hay, query) {
  const q = lower(query).trim();
  if (!q) return true;
  if (hay.includes(q)) return true;
  const terms = q.split(/[\s,，、/]+/).filter(Boolean);
  return terms.some((t) => t.length >= 2 && hay.includes(t));
}

export function listLooks({ family, query, limit } = {}) {
  const lib = loadLookLibrary();
  const out = lib.looks
    .filter((l) => !family || l.family === family || lower(l.familyLabel ?? '') === lower(family))
    .filter((l) => matchesQuery(lower([l.id, l.name, l.nameEn, l.family, l.summary, ...(l.tags ?? [])].join(' ')), query))
    .slice(0, Math.max(1, Math.min(100, limit ?? 100)))
    .map((l) => ({ id: l.id, name: l.name, nameEn: l.nameEn, family: l.family, familyLabel: (lib.families.find((f) => f.id === l.family) ?? {}).label ?? l.family, tags: l.tags, summary: l.summary, monochrome: l.monochrome === true, paletteName: l.palette?.name }));
  return { schema: lib.schema, version: lib.version, updatedAt: lib.updatedAt, count: out.length, total: lib.looks.length, families: lib.families, looks: out };
}

export function getLook(id) {
  if (typeof id !== 'string' || !id.trim()) throw new GradeError('LOOK_NOT_FOUND', 'lookId must be a non-empty string');
  const lib = loadLookLibrary();
  const look = lib.looks.find((l) => l.id === id || l.name === id || lower(l.nameEn) === lower(id));
  if (!look) throw new GradeError('LOOK_NOT_FOUND', `look not found: ${id}`, { remediation: 'Call grade_look_list to see valid look ids.' });
  return look;
}

/** Return a fresh target object containing only grade_evaluate fields. */
export function lookTarget(id) {
  const look = typeof id === 'object' ? id : getLook(id);
  return JSON.parse(JSON.stringify(look.targets));
}

function rangeOf(value) {
  if (typeof value === 'number') return [value - 0.02, value + 0.02];
  return value;
}

/**
 * Score how close current metrics are to a look's soft target.
 * 0..100, higher is closer. This is a match score, not a grade of photographic quality.
 */
export function scoreLook(metrics, look) {
  let penalty = 0;
  let weightSum = 0;
  const gaps = [];
  const strengths = [];
  for (const [field, raw] of Object.entries(look.targets ?? {})) {
    if (look.monochrome && COLOR_FIELDS.has(field)) continue;
    if (field in CAP_OF) {
      const actual = metrics[CAP_OF[field]];
      if (typeof actual !== 'number') continue;
      weightSum += CAP_WEIGHT;
      if (actual > raw) {
        const over = actual - raw;
        penalty += CAP_WEIGHT * Math.min(3, over / Math.max(raw, 0.005));
        gaps.push({ field, actual: round4(actual), target: `<= ${raw}`, direction: 'decrease', gap: round4(over) });
      } else strengths.push(field);
      continue;
    }
    if (!(field in RANGE_WEIGHT)) continue;
    const actual = metrics[METRIC_OF[field]];
    if (typeof actual !== 'number') continue;
    const [lo, hi] = rangeOf(raw);
    const w = RANGE_WEIGHT[field];
    weightSum += w;
    if (actual >= lo - 1e-9 && actual <= hi + 1e-9) {
      strengths.push(field);
      // Gentle preference for the middle of a range so broad ranges still produce a meaningful order.
      const center = (lo + hi) / 2;
      const half = Math.max((hi - lo) / 2, 0.025);
      penalty += w * 0.12 * Math.min(1, Math.abs(actual - center) / half) ** 2;
      continue;
    }
    const gap = actual < lo ? lo - actual : actual - hi;
    const span = Math.max(hi - lo, 0.05);
    penalty += w * Math.min(3, gap / span);
    gaps.push({ field, actual: round4(actual), target: [round4(lo), round4(hi)], direction: actual < lo ? 'increase' : 'decrease', gap: round4(gap) });
  }
  const normalized = weightSum ? penalty / weightSum : 0;
  const score = Math.max(0, Math.round(100 * Math.exp(-1.25 * normalized)));
  const grade = score >= 80 ? 'strong' : score >= 60 ? 'good' : score >= 40 ? 'fair' : 'weak';
  gaps.sort((a, b) => b.gap - a.gap);
  return { matchScore: score, grade, gaps: gaps.slice(0, 4), strengths, metricsUsed: weightSum };
}

export function recommendLooks(metrics, { intent = '', family, limit = 5 } = {}) {
  const lib = loadLookLibrary();
  const q = lower(intent).trim();
  const wantsMono = /黑白|黑白片|monochrome|black\s*(and|&)?\s*white|\bb&?w\b|\bmono\b/i.test(q);
  const scored = [];
  for (const look of lib.looks) {
    if (family && look.family !== family) continue;
    if (look.monochrome && !wantsMono) continue;
    const s = scoreLook(metrics, look);
    let intentBonus = 0;
    if (q) {
      const hay = lower([look.id, look.name, look.nameEn, look.family, look.summary, ...(look.tags ?? []), ...(look.strategy ?? [])].join(' '));
      if (hay.includes(q)) intentBonus = 18;
      else if (q.split(/[\s,，、/]+/).filter(Boolean).some((t) => t.length >= 2 && hay.includes(t))) intentBonus = 12;
    }
    scored.push({
      id: look.id, name: look.name, nameEn: look.nameEn, family: look.family,
      familyLabel: lib.families.find((f) => f.id === look.family)?.label ?? look.family,
      summary: look.summary, tags: look.tags, palette: look.palette,
      target: look.targets, strategy: look.strategy, suitableFor: look.suitableFor,
      matchScore: Math.min(100, s.matchScore + intentBonus), metricScore: s.matchScore, intentBonus,
      grade: s.grade, gaps: s.gaps, strengths: s.strengths,
    });
  }
  scored.sort((a, b) => b.matchScore - a.matchScore || b.metricScore - a.metricScore);
  return scored.slice(0, Math.max(1, Math.min(20, limit ?? 5)));
}

export function listDirectorPalettes({ school, query, limit = 100 } = {}) {
  const p = loadPaletteLibrary();
  const q = lower(query).trim();
  const out = (p.palettes ?? [])
    .filter((x) => !school || x.school === school || lower(x.schoolLabel).includes(lower(school)))
    .filter((x) => !q || lower([x.name, x.school, x.schoolLabel, ...(x.colors ?? [])].join(' ')).includes(q))
    .slice(0, Math.max(1, Math.min(100, limit)))
    .map((x) => ({ slug: x.slug, name: x.name, school: x.school, schoolLabel: x.schoolLabel, colors: x.colors, url: x.url }));
  return {
    schema: 'dsh-color.palette-library/v1', version: '1.0.0', description: '30 director-inspired 6-colour palettes across 10 cinema schools (MIT sample; original data in resources/palettes.director-sample-30.json)',
    count: out.length, total: (p.palettes ?? []).length, schools: p.schools, palettes: out,
  };
}

function round4(x) { return Math.round(x * 1e4) / 1e4; }
