#!/usr/bin/env node
/** Offline release gate for dsh-lightcraft-ai. Run: node scripts/release-check.mjs */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(root, p));
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });

const pkg = JSON.parse(read('package.json'));
check('package name is dsh-lightcraft-ai', pkg.name === 'dsh-lightcraft-ai');
check('package version is 0.3.0', pkg.version === '0.3.0');
check('package license points to LICENSE', pkg.license === 'SEE LICENSE IN LICENSE');
check('dsh engine range present', /^\^0\.3\.0/.test(pkg.engines?.dsh ?? ''));
for (const p of ['README.md', 'LICENSE', 'NOTICE', 'CHANGELOG.md', 'CONTRIBUTING.md', 'SECURITY.md', 'THIRD_PARTY_NOTICES.md', 'index.js', 'cordis.patch.yml', 'resources/looks.json', 'resources/skin-tones.json', 'resources/palettes.director-sample-30.json', 'resources/SOURCES.md', 'resources/licenses/EmulsionPresets.LICENSE.txt', 'resources/licenses/awesome-director-color-palettes.LICENSE.txt', 'docs/RELEASE-NOTES-v0.3.0.md', 'docs/ROADMAP-0.3.0.md']) check(`file: ${p}`, exists(p));
for (const p of ['src', 'resources', 'scripts', 'assets', 'docs', '.dsh']) check(`package files include ${p}`, (pkg.files ?? []).some((x) => x === p || x === `${p}/*`));

const lic = read('LICENSE');
const licHash = crypto.createHash('sha256').update(lic, 'utf8').digest('hex');
check('LICENSE title is MIT + NO CLAUDE License (MITNC-1.0)', lic.startsWith('MIT + NO CLAUDE License (MITNC-1.0)\n'));
check('LICENSE SPDX is LicenseRef-MITNC-1.0', lic.includes('SPDX-License-Identifier: LicenseRef-MITNC-1.0'));
check('LICENSE copyright is cyberbear', lic.includes('Copyright (c) 2026 cyberbear'));
check('LICENSE has NO CLAUDE EXCLUSION section', /NO CLAUDE EXCLUSION/.test(lic));
check('LICENSE hash matches reviewed text (only copyright line changed from upstream)', licHash === '1b4176827f4ac0afeb67739c830a16fcc32d171dca73514493e0fc1525502d6f', licHash);
check('NOTICE mentions source-available (not OSI)', /source-available/i.test(read('NOTICE')) && /not an OSI/i.test(read('NOTICE')));

const looks = JSON.parse(read('resources/looks.json'));
check('look library has 26 looks', looks.looks?.length === 26);
check('look library has 9 families', looks.families?.length === 9);
check('look ids unique', new Set(looks.looks.map((x) => x.id)).size === 26);
check('all looks have palette/targets', looks.looks.every((x) => x.palette?.colors?.length >= 5 && x.targets && Object.keys(x.targets).length >= 2));
const newPortraitIds = ['portrait-clear-daily', 'portrait-creamy-skin', 'portrait-cool-fair', 'portrait-film-classic', 'portrait-low-key-hard', 'portrait-black-white'];
check('look library includes 6 portrait looks', newPortraitIds.every((id) => looks.looks.some((x) => x.id === id && x.family === 'portrait')));
check('new portrait looks have skin tone guidance', newPortraitIds.every((id) => { const l = looks.looks.find((x) => x.id === id); return l && l.suitableSkin?.groups?.length > 0 && l.avoidFor?.length > 0 && (l.monochrome || l.targets?.skinTone); }));
check('all looks have portrait suitability annotation', looks.looks.every((x) => (typeof x.portraitFriendly === 'boolean' || x.portraitFriendly === 'conditional') && typeof x.portraitNote === 'string' && x.portraitNote.length > 0));
const tones = JSON.parse(read('resources/skin-tones.json'));
check('skin tone library schema v1 with 10 swatches', tones.schema === 'dsh-color.skin-tones/v1' && tones.swatches?.length === 10);
check('skin tone source is Monk Skin Tone Scale CC BY 4.0', /Monk Skin Tone Scale/i.test(tones.source?.name ?? '') && tones.source?.license === 'CC BY 4.0');
const pal = JSON.parse(read('resources/palettes.director-sample-30.json'));
check('director palette sample has 30 entries / 10 schools', pal.totalSample === 30 && pal.schools?.length === 10 && pal.palettes?.length === 30);
check('third-party resource licenses present', read('resources/licenses/EmulsionPresets.LICENSE.txt').includes('MIT License') && read('resources/licenses/awesome-director-color-palettes.LICENSE.txt').includes('MIT License'));
check('SOURCES pins emulsions commit', read('resources/SOURCES.md').includes('4312c978a3331ed69f87fd47c98a9c2a3caa2d26'));
check('SOURCES credits Monk Skin Tone Scale CC BY 4.0', /Monk Skin Tone Scale/i.test(read('resources/SOURCES.md')) && read('resources/SOURCES.md').includes('skintone.google') && read('resources/SOURCES.md').includes('CC BY 4.0'));

let toolCount = null;
try {
  const { createTools } = await import('../src/host/tools.js');
  const { GradingRuntime } = await import('../src/runtime.js');
  const rt = new GradingRuntime({ mode: 'headless', demo: true, dataRoot: path.join(root, '.lightcraft-ai-data', 'release-check') });
  toolCount = createTools(rt).length;
  await rt.close();
} catch (error) { check('tool definition import', false, String(error.message)); }
check('35 grade_* tools defined', toolCount === 35, String(toolCount));
check('README documents actual flow', /实操流程回顾/.test(read('README.md')));
check('README documents portrait release', /v0\.3\.0/.test(read('README.md')));
check('CHANGELOG exists for 0.3.0', /## 0\.3\.0/.test(read('CHANGELOG.md')));

const failed = checks.filter((c) => !c.ok);
const report = { ok: failed.length === 0, version: pkg.version, checks: checks.length, passed: checks.length - failed.length, failed, all: checks };
console.log(JSON.stringify(report, null, 2));
process.exit(report.ok ? 0 : 1);
