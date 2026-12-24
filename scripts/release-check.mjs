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
check('package version is 0.4.4', pkg.version === '0.4.4');
check('package license points to LICENSE', pkg.license === 'SEE LICENSE IN LICENSE');
check('dsh engine range is ^0.3.0-rc.4', pkg.engines?.dsh === '^0.3.0-rc.4', String(pkg.engines?.dsh));
check('no npm runtime dependencies', !pkg.dependencies || Object.keys(pkg.dependencies).length === 0);
check('client export is ./client.js', pkg.exports?.['./client'] === './client.js');
check('package files include client.js', (pkg.files ?? []).includes('client.js'));
check('dsh.client manifest targets web', pkg.dsh?.client?.platform === 'web', String(pkg.dsh?.client?.platform));
check('dsh.client.inject is non-empty', Array.isArray(pkg.dsh?.client?.inject) && pkg.dsh.client.inject.length > 0);
for (const dep of ['@deepseek-ai/dsh-api-remotes', '@deepseek-ai/dsh-api-session-controller', '@deepseek-ai/dsh-api-workspace-files', '@deepseek-ai/dsh-client-locale', '@deepseek-ai/dsh-client-ui-conversation', '@deepseek-ai/dsh-client-ui-layout', '@deepseek-ai/dsh-client-ui-session-panel', '@deepseek-ai/dsh-client-ui-sidebar-right']) {
  check(`dsh.client.inject includes ${dep}`, (pkg.dsh?.client?.inject ?? []).includes(dep));
}
for (const p of [
  'README.md', 'LICENSE', 'NOTICE', 'CHANGELOG.md', 'CONTRIBUTING.md', 'SECURITY.md', 'THIRD_PARTY_NOTICES.md',
  'index.js', 'client.js', 'cordis.patch.yml',
  'src/core/review.js', 'src/host/panel-service.js', 'src/host/panel-projection.js', 'src/host/panel-bridge.js',
  'resources/looks.json', 'resources/skin-tones.json', 'resources/palettes.director-sample-30.json', 'resources/SOURCES.md',
  'resources/licenses/EmulsionPresets.LICENSE.txt', 'resources/licenses/awesome-director-color-palettes.LICENSE.txt',
  'docs/RELEASE-NOTES-v0.4.4.md', 'docs/RELEASE-NOTES-v0.4.3.md', 'docs/RELEASE-NOTES-v0.4.2.md', 'docs/RELEASE-NOTES-v0.4.1.md', 'docs/RELEASE-NOTES-v0.4.0.md', 'docs/ROADMAP-0.4.0.md', 'docs/RELEASE-NOTES-v0.3.0.md', 'docs/ROADMAP-0.3.0.md',
  'test/unit/review.test.mjs', 'test/unit/panel.test.mjs', 'test/unit/client.test.mjs', 'test/integration/review.test.mjs', 'test/integration/panel.test.mjs',
]) check(`file: ${p}`, exists(p));
for (const p of ['src', 'resources', 'scripts', 'assets', 'docs', '.dsh']) check(`package files include ${p}`, (pkg.files ?? []).some((x) => x === p || x === `${p}/*`));

const clientJs = read('client.js');
check('client.js uses the DSH module loader', clientJs.includes('window.__ModuleLoader__.load') && clientJs.includes("id: 'dsh-lightcraft-ai'"));
check('client.js registers the sidebar tab and session section', clientJs.includes('sidebar.right.pane.tab') && clientJs.includes('conversation.session.panel.section'));
check('client.js registers the sidebar.panellist global entry and main panel', clientJs.includes('sidebar.panellist') && clientJs.includes("name: 'main'") && clientJs.includes('MAIN_PANEL_ID'));
check('client.js has the 0.4.2 layout system', clientJs.includes('lcai-layout') && clientJs.includes('@container (min-width:760px)') && clientJs.includes('lcai-seg') && clientJs.includes('lcai-callout'));
check('client.js reads preview bytes through workspaceFiles.readBytes with object URL cleanup', clientJs.includes('remote.workspaceFiles.readBytes') && clientJs.includes('URL.createObjectURL') && clientJs.includes('URL.revokeObjectURL') && !/data:image/i.test(clientJs));
check('client.js uses only --dsw-alias-* color tokens', !/--dsw-(?!alias-)/.test(clientJs));

const panelService = read('src/host/panel-service.js');
check('panel snapshot schema is v2 with previews/ file references only', panelService.includes("dsh-lightcraft.panel/v2") && panelService.includes('previewRefFromFile') && !panelService.includes('dataUrlFromFile') && !panelService.includes('data:${mime};base64'));
const bridgeSource = read('src/host/panel-bridge.js');
check('panel command description states replies exclude preview bytes', bridgeSource.includes('结果不含预览图片字节'));

const lic = read('LICENSE');
const licHash = crypto.createHash('sha256').update(lic, 'utf8').digest('hex');
check('LICENSE title is MIT + NO CLAUDE License (MITNC-1.0)', lic.startsWith('MIT + NO CLAUDE License (MITNC-1.0)\n'));
check('LICENSE SPDX is LicenseRef-MITNC-1.0', lic.includes('SPDX-License-Identifier: LicenseRef-MITNC-1.0'));
check('LICENSE copyright is cyberbear', lic.includes('Copyright (c) 2026 cyberbear'));
check('LICENSE has NO CLAUDE EXCLUSION section', /NO CLAUDE EXCLUSION/.test(lic));
check('LICENSE hash matches reviewed text (only copyright line changed from upstream)', licHash === '1b4176827f4ac0afeb67739c830a16fcc32d171dca73514493e0fc1525502d6f', licHash);
check('NOTICE mentions source-available (not OSI)', /source-available/i.test(read('NOTICE')) && /not an OSI/i.test(read('NOTICE')));
check('README says source-available (not OSI)', /source-available/i.test(read('README.md')) && /不是 OSI/.test(read('README.md')));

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
let reviewDisabledByDefault = null;
let panelDefaultsOk = null;
let pluginVersion = null;
try {
  const { createTools } = await import('../src/host/tools.js');
  const { GradingRuntime, PLUGIN_VERSION } = await import('../src/runtime.js');
  const rt = new GradingRuntime({ mode: 'headless', demo: true, dataRoot: path.join(root, '.lightcraft-ai-data', 'release-check') });
  toolCount = createTools(rt).length;
  reviewDisabledByDefault = rt.config.review?.enabled === false && rt.config.review?.maxPerSession === 3 && rt.config.review?.ttlMinutes === 10;
  panelDefaultsOk = rt.config.panel?.previewLongEdge === 512;
  pluginVersion = PLUGIN_VERSION;
  await rt.close();
} catch (error) { check('tool definition import', false, String(error.message)); }
check('PLUGIN_VERSION matches package version', pluginVersion === pkg.version, String(pluginVersion));
check('36 grade_* tools defined', toolCount === 36, String(toolCount));
check('AI review is disabled by default with documented limits', reviewDisabledByDefault === true);
check('panel previewLongEdge default is 512', panelDefaultsOk === true);
check('README documents actual flow', /实操流程回顾/.test(read('README.md')));
check('README documents v0.4.0', /v0\.4\.0/.test(read('README.md')));
check('README documents v0.4.1 and the sidebar entry', /v0\.4\.1/.test(read('README.md')) && /左侧栏/.test(read('README.md')));
check('README documents v0.4.2 layout polish', /v0\.4\.2/.test(read('README.md')) && /界面排版与样式优化/.test(read('README.md')));
check('README documents v0.4.3 preview transport fix', /v0\.4\.3/.test(read('README.md')) && /workspaceFiles\.readBytes/.test(read('README.md')) && /command\/done/.test(read('README.md')));
check('README documents v0.4.4 CI patch', /v0\.4\.4/.test(read('README.md')) && /YuNet/.test(read('README.md')) && /engine-contract/.test(read('README.md')));
check('README no longer claims previews never enter the session log', !/预览不落盘到会话日志/.test(read('README.md')));
check('README carries the AI review egress notice', /预览图会随 DSH 对话发送给当前模型路由/.test(read('README.md')));
check('CHANGELOG has 0.4.0 section', /## 0\.4\.0/.test(read('CHANGELOG.md')));
check('CHANGELOG has 0.4.1 section', /## 0\.4\.1/.test(read('CHANGELOG.md')));
check('CHANGELOG has 0.4.2 section', /## 0\.4\.2/.test(read('CHANGELOG.md')));
check('CHANGELOG has 0.4.3 section', /## 0\.4\.3/.test(read('CHANGELOG.md')));
check('CHANGELOG has 0.4.4 section', /## 0\.4\.4/.test(read('CHANGELOG.md')));
check('RELEASE NOTES mention the panel and review', /图形面板/.test(read('docs/RELEASE-NOTES-v0.4.0.md')) && /grade_ai_review/.test(read('docs/RELEASE-NOTES-v0.4.0.md')));
check('RELEASE NOTES 0.4.0 carry the v0.4.3 preview-log correction', /后续更正（v0\.4\.3/.test(read('docs/RELEASE-NOTES-v0.4.0.md')) && /command\/done/.test(read('docs/RELEASE-NOTES-v0.4.0.md')));
check('RELEASE NOTES 0.4.1 mention the sidebar entry', /左侧栏/.test(read('docs/RELEASE-NOTES-v0.4.1.md')) && /sidebar\.panellist/.test(read('docs/RELEASE-NOTES-v0.4.1.md')));
check('RELEASE NOTES 0.4.2 mention the layout polish', /界面排版与样式优化/.test(read('docs/RELEASE-NOTES-v0.4.2.md')) && /lcai-layout/.test(read('docs/RELEASE-NOTES-v0.4.2.md')));
check('RELEASE NOTES 0.4.3 describe the preview transport fix', /workspaceFiles\.readBytes/.test(read('docs/RELEASE-NOTES-v0.4.3.md')) && /command\/done/.test(read('docs/RELEASE-NOTES-v0.4.3.md')) && /dsh-lightcraft\.panel\/v2/.test(read('docs/RELEASE-NOTES-v0.4.3.md')));
check('RELEASE NOTES 0.4.4 describe the CI patch', /YuNet/.test(read('docs/RELEASE-NOTES-v0.4.4.md')) && /model-missing/.test(read('docs/RELEASE-NOTES-v0.4.4.md')) && /v0\.4\.3/.test(read('docs/RELEASE-NOTES-v0.4.4.md')));
const portraitIntegration = read('test/integration/portrait.test.mjs');
check('portrait demo test accepts both face-model states', portraitIntegration.includes("'model-missing'") && portraitIntegration.includes('YuNet 人脸模型未安装'));

const ciYaml = read('.github/workflows/ci.yml');
check('CI runs the full unit suite on Windows and Ubuntu', /npm run test:unit/.test(ciYaml) && /windows-latest/.test(ciYaml) && /ubuntu-latest/.test(ciYaml));
check('CI syntax-checks client.js', /node --check client\.js/.test(ciYaml));
check('CI runs release:check', /npm run release:check/.test(ciYaml));
check('CI runs the full integration suite against LightCraft v0.23.0', /npm run test:integration/.test(ciYaml) && /fetch-lightcraft\.mjs v0\.23\.0/.test(ciYaml));

const failed = checks.filter((c) => !c.ok);
const report = { ok: failed.length === 0, version: pkg.version, checks: checks.length, passed: checks.length - failed.length, failed, all: checks };
console.log(JSON.stringify(report, null, 2));
process.exit(report.ok ? 0 : 1);
