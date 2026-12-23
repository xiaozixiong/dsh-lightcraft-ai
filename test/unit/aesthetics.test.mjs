import test from 'node:test';
import assert from 'node:assert/strict';
import { loadLookLibrary, listLooks, getLook, lookTarget, scoreLook, recommendLooks, listDirectorPalettes } from '../../src/core/aesthetics.js';
import { validateTarget } from '../../src/core/evaluate.js';

const metrics = { lumaMedian: 0.6, lumaSpread: 0.52, colorCastRB: 0.05, colorCastGM: 0.0, skinShare: 0.5, highlightClip: 0.001, shadowClip: 0.001 };

test('look library loads 26 unique looks, 9 families, valid targets and palettes', () => {
  const lib = loadLookLibrary();
  assert.equal(lib.schema, 'dsh-color.look-library/v1');
  assert.equal(lib.looks.length, 26);
  assert.equal(lib.families.length, 9);
  assert.equal(new Set(lib.looks.map((l) => l.id)).size, 26);
  for (const look of lib.looks) {
    assert.ok(look.name && look.nameEn && look.summary && look.family);
    assert.ok(look.palette.colors.length >= 5);
    for (const hex of look.palette.colors) assert.match(hex, /^#[0-9A-Fa-f]{6}$/);
    assert.doesNotThrow(() => validateTarget(look.targets), look.id);
    assert.ok(look.strategy.length >= 1);
    assert.ok([true, false, 'conditional'].includes(look.portraitFriendly), `${look.id} portraitFriendly`);
    assert.ok(typeof look.portraitNote === 'string' && look.portraitNote.length > 0);
  }
  assert.ok(new Set(lib.looks.map((l) => l.family)).size >= 8);
  const portraitLooks = lib.looks.filter((l) => l.family === 'portrait');
  assert.equal(portraitLooks.length, 8);
  const newPortraitIds = ['portrait-clear-daily', 'portrait-creamy-skin', 'portrait-cool-fair', 'portrait-film-classic', 'portrait-low-key-hard', 'portrait-black-white'];
  for (const id of newPortraitIds) {
    const look = lib.looks.find((l) => l.id === id);
    assert.ok(look, id);
    assert.ok(look.suitableSkin?.groups?.length, `${id} suitableSkin`);
    assert.ok(look.avoidFor.length > 0, `${id} avoidFor`);
    if (!look.monochrome) assert.ok(look.targets.skinTone, `${id} skinTone target`);
  }
  assert.equal(lib.looks.filter((l) => l.monochrome === true).length, 2);
});

test('look recommendation is metric-driven, explanatory and intent-aware', () => {
  const all = recommendLooks(metrics, { limit: 100 });
  assert.equal(all.length, 20, 'limit caps at 20; both monochrome looks are opt-in');
  assert.equal(recommendLooks(metrics, { intent: '黑白', limit: 100 }).length, 20);
  assert.ok(all[0].matchScore >= all[all.length - 1].matchScore);
  assert.ok(all[0].gaps !== undefined && all[0].strengths !== undefined);
  const jp = recommendLooks(metrics, { intent: '日系 清透', limit: 3 })[0];
  assert.equal(jp.id, 'film-pro400h-airy');
  assert.ok(jp.intentBonus > 0);
  assert.ok(recommendLooks(metrics, { intent: '黑白', limit: 3 }).some((x) => x.id === 'film-black-white'));
  const noMono = recommendLooks(metrics, { limit: 100 });
  assert.equal(noMono.some((x) => x.id === 'film-black-white'), false, 'monochrome candidate is only shown when asked');
  assert.equal(noMono.some((x) => x.id === 'portrait-black-white'), false);
});

test('portrait recommendation boosts portrait-friendly looks and reads skin targets', () => {
  const skinMetrics = { ...metrics, skin: { status: 'ok', luma: 210, hue: 11, chroma: 0.106, score: 96, band: 'natural', nearest: { id: 'MST2' } } };
  const portrait = recommendLooks(skinMetrics, { portrait: true, limit: 100 });
  assert.ok(portrait.some((x) => x.portraitBonus > 0));
  assert.ok(portrait.filter((x) => x.portraitFriendly === true).length >= 10);
  const scores = scoreLook(skinMetrics, { ...getLook('portrait-clear-daily'), targets: { ...getLook('portrait-clear-daily').targets } });
  assert.ok(scores.metricsUsed > 0);
  const bad = { ...skinMetrics, skin: { ...skinMetrics.skin, hue: 300, score: 10, chroma: 0.6 } };
  const badScore = scoreLook(bad, getLook('portrait-clear-daily'));
  assert.ok(badScore.gaps.some((g) => g.field.startsWith('skinTone.')));
});

test('look target is a fresh clone and director palettes sample is complete', () => {
  const l = getLook('cinematic-teal-orange');
  const t = lookTarget(l);
  t.medianLuma[0] = 99;
  assert.notEqual(l.targets.medianLuma[0], 99);
  assert.throws(() => getLook('nope'), (error) => error.code === 'LOOK_NOT_FOUND');
  const p = listDirectorPalettes({});
  assert.equal(p.total, 30);
  assert.equal(p.schools.length, 10);
  assert.equal(listDirectorPalettes({ school: 'neon' }).palettes.length, 3);
  assert.ok(p.palettes.every((x) => x.colors.length === 6 && x.colors.every((c) => /^#[0-9A-F]{6}$/i.test(c))));
  assert.ok(listLooks({ query: '日系' }).looks.some((x) => x.id === 'film-pro400h-airy'));
});
