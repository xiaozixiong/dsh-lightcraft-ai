import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const source = fs.readFileSync(path.join(root, 'client.js'), 'utf8');

let loaded = null;
globalThis.window = { __ModuleLoader__: { load(def) { loaded = def; } } };
await import(pathToFileURL(path.join(root, 'client.js')).href);

const fakeReact = {
  createElement(type, props, ...children) { return { type, props: props ?? {}, children }; },
  useState(init) { return [typeof init === 'function' ? init() : init, () => {}]; },
  useEffect() {},
  useCallback(fn) { return fn; },
  useRef(v) { return { current: v }; },
};

function makeCtx() {
  const state = { effects: [], locales: {}, slotInjections: [], registrations: [], tabs: [], opened: [], commands: [], reply: undefined, reads: [], readReply: undefined };
  const ctx = {
    effect(fn) { const d = fn(); if (typeof d === 'function') state.effects.push(d); },
    locale: {
      register(ns, dicts) { state.locales[ns] = dicts; return () => { delete state.locales[ns]; }; },
      bind(ns) {
        return (key, params) => {
          const tpl = state.locales[ns]?.zh?.[key] ?? key;
          return params ? tpl.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m)) : tpl;
        };
      },
    },
    slots: {
      inject(name, cb) { state.slotInjections.push(name); const dispose = cb(); if (typeof dispose === 'function') state.effects.push(dispose); return dispose; },
      register(opts, component) {
        const record = { opts, component };
        state.registrations.push(record);
        return () => { state.registrations = state.registrations.filter((r) => r !== record); };
      },
    },
    sidebarRightTabs: {
      register(def) {
        state.tabs.push(def);
        return () => { state.tabs = state.tabs.filter((x) => x !== def); };
      },
    },
    sidebarRight: { openTab(kind) { state.opened.push(kind); }, mounted: { getSnapshot: () => state.onScreen ?? undefined, subscribe(listener) { state.mountedListener = listener; return () => { state.mountedListener = null; }; } } },
    get(service) { return service === 'layout' ? state.layout : undefined; },
    remote: {
      commands: { async execute(...args) { state.commands.push(args); return state.reply; } },
      workspaceFiles: { async readBytes(...args) { state.reads.push(args); return state.readReply; } },
    },
  };
  return { ctx, state };
}

test('client.js loads through __ModuleLoader__, registers tab + section with locale, and disposes cleanly', () => {
  assert.equal(loaded.id, 'dsh-lightcraft-ai');
  const mod = loaded.factory((name) => { assert.equal(name, 'react'); return fakeReact; });
  for (const svc of ['slots', 'remote', 'remote.commands', 'remote.workspaceFiles', 'locale', 'sidebarRight', 'sidebarRightTabs']) assert.ok(mod.inject.includes(svc), svc);

  const { ctx, state } = makeCtx();
  mod.apply(ctx);

  const dicts = state.locales['lightcraft-ai'];
  assert.ok(dicts && dicts.zh && dicts.en);
  assert.deepEqual(Object.keys(dicts.zh).sort(), Object.keys(dicts.en).sort());
  for (const [k, v] of Object.entries(dicts.zh)) assert.ok(typeof v === 'string' && v.length > 0, k);
  for (const [k, v] of Object.entries(dicts.en)) assert.ok(typeof v === 'string' && v.length > 0, k);
  const referenced = new Set([...source.matchAll(/\bt\('([A-Za-z0-9_.]+)'/g)].map((m) => m[1]).filter((k) => !k.endsWith('.')));
  assert.ok(referenced.size > 40);
  for (const key of referenced) {
    assert.ok(key in dicts.zh, `zh missing ${key}`);
    assert.ok(key in dicts.en, `en missing ${key}`);
  }
  for (const code of ['PANEL_UNAVAILABLE', 'PANEL_ACTION_UNKNOWN', 'PANEL_BAD_REQUEST', 'ENGINE_UNREACHABLE', 'NO_PHOTO', 'NO_SESSION_BASELINE', 'NO_SESSION_BEST', 'REVISION_CONFLICT', 'REMOTE_ERROR', 'COMMAND_ERROR', 'PANEL_BAD_REPLY', 'PANEL_REQUEST_FAILED']) {
    assert.ok(`err.${code}` in dicts.zh, `zh missing err.${code}`);
    assert.ok(`err.${code}` in dicts.en, `en missing err.${code}`);
  }

  assert.deepEqual(state.slotInjections, ['conversation.session.panel.section', 'sidebar.right.pane.tab', 'main', 'sidebar.panellist']);
  assert.equal(state.registrations.length, 4);
  const section = state.registrations.find((r) => r.opts.name === 'conversation.session.panel.section');
  const body = state.registrations.find((r) => r.opts.name === 'sidebar.right.pane.tab');
  const main = state.registrations.find((r) => r.opts.name === 'main');
  const sideEntry = state.registrations.find((r) => r.opts.name === 'sidebar.panellist');
  assert.equal(main.opts.key, 'lightcraft-grading');
  assert.equal(sideEntry.opts.id, main.opts.key);
  assert.equal(sideEntry.opts.order, 30);
  assert.equal(sideEntry.opts.locale, 'lightcraft-ai');
  assert.equal(sideEntry.opts.label(), 'LightCraft 调色');
  assert.equal(typeof main.opts.inject, 'function');
  assert.equal(typeof state.mountedListener, 'function');
  assert.equal(section.opts.id, 'lightcraft-grading');
  assert.equal(section.opts.order, 150);
  assert.equal(section.opts.locale, 'lightcraft-ai');
  assert.equal(section.opts.label(), 'LightCraft 调色');
  assert.equal(typeof section.opts.inject, 'function');
  assert.equal(body.opts.key, state.tabs[0].id);
  assert.equal(body.opts.locale, 'lightcraft-ai');
  assert.equal(state.tabs.length, 1);
  const tab = state.tabs[0];
  assert.equal(tab.id, 'dsh-lightcraft-ai/grading-panel');
  assert.equal(tab.kind, 'lightcraft-grading-panel');
  assert.equal(tab.keepMounted, true);
  assert.equal(tab.title(), 'LightCraft 调色');
  assert.equal(tab.guide.length, 1);
  assert.equal(typeof tab.guide[0].title(), 'string');
  assert.equal(typeof tab.guide[0].description(), 'string');

  for (const dispose of state.effects) dispose();
  assert.equal(state.registrations.length, 0);
  assert.equal(state.tabs.length, 0);
});

test('client inject factory wires snapshot/rollback to the lightcraft-panel command and reports unavailable cleanly', async () => {
  const mod = loaded.factory(() => fakeReact);
  const { ctx, state } = makeCtx();
  mod.apply(ctx);
  const section = state.registrations.find((r) => r.opts.name === 'conversation.session.panel.section');
  const injected = section.opts.inject('sess-1');
  assert.equal(injected.sessionId, 'sess-1');
  injected.openPanel();
  assert.deepEqual(state.opened, ['lightcraft-grading-panel']);

  const snapshot = { schema: 'dsh-lightcraft.panel/v2', state: 'ok', revision: 'rev-1' };
  state.reply = { ok: true, value: { commandId: 'c1', result: { kind: 'success', text: JSON.stringify({ ok: true, snapshot }) } } };
  const snap = await injected.requestSnapshot();
  assert.deepEqual(snap, { ok: true, snapshot });
  const [sid, line, attachments] = state.commands.at(-1);
  assert.equal(sid, 'sess-1');
  assert.deepEqual(attachments, []);
  assert.ok(line.startsWith('/lightcraft-panel '));
  assert.deepEqual(JSON.parse(line.slice('/lightcraft-panel '.length)), { op: 'snapshot' });

  const actReply = { ok: true, snapshot: { ...snapshot, revision: 'rev-2' } };
  state.reply = { ok: true, value: { result: { kind: 'success', text: JSON.stringify(actReply) } } };
  const acted = await injected.runAction('best', 'rev-1');
  assert.deepEqual(acted, actReply);
  assert.deepEqual(JSON.parse(state.commands.at(-1)[1].slice('/lightcraft-panel '.length)), { op: 'act', action: 'rollback', to: 'best', expectedRevision: 'rev-1' });

  state.reply = { ok: true, value: { result: { kind: 'error', text: 'nope' } } };
  assert.equal((await injected.requestSnapshot()).code, 'COMMAND_ERROR');
  state.reply = { ok: true, value: { result: { kind: 'success', text: 'not json' } } };
  assert.equal((await injected.requestSnapshot()).code, 'PANEL_BAD_REPLY');
  state.reply = { ok: false, error: { message: 'boom', code: 'X' } };
  assert.equal((await injected.requestSnapshot()).code, 'REMOTE_ERROR');

  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  state.readReply = { ok: true, value: { data: bytes, absolutePath: 'C:/previews/p.jpg', offset: 0, eof: true } };
  const controller = new AbortController();
  const read = await injected.readPreview('C:/previews/p.jpg', controller.signal);
  assert.equal(read.ok, true);
  assert.equal(read.blob.type, 'image/jpeg');
  assert.equal(read.blob.size, 4);
  assert.deepEqual(Array.from(new Uint8Array(await read.blob.arrayBuffer())), [255, 216, 255, 217]);
  const [rsid, rpath, ropts, rsig] = state.reads.at(-1);
  assert.equal(rsid, 'sess-1');
  assert.equal(rpath, 'C:/previews/p.jpg');
  assert.deepEqual(ropts, {});
  assert.equal(rsig, controller.signal);

  state.readReply = { ok: true, value: { data: new Uint8Array([1, 2]) } };
  const png = await injected.readPreview('C:/previews/p.png');
  assert.equal(png.ok, true);
  assert.equal(png.blob.type, 'image/png');

  state.readReply = { ok: false, error: { code: 'ENOENT' } };
  assert.equal((await injected.readPreview('C:/previews/p.jpg')).code, 'PREVIEW_UNAVAILABLE');
  state.readReply = { ok: true, value: { data: new Uint8Array(0) } };
  assert.equal((await injected.readPreview('C:/previews/p.jpg')).code, 'PREVIEW_UNAVAILABLE');
  state.readReply = { ok: true, value: {} };
  assert.equal((await injected.readPreview('C:/previews/p.jpg')).code, 'PREVIEW_UNAVAILABLE');
  assert.equal((await injected.readPreview('')).code, 'PREVIEW_UNAVAILABLE');
  assert.equal(state.reads.length, 5, 'empty path must not call readBytes');

  const savedFiles = ctx.remote.workspaceFiles;
  ctx.remote.workspaceFiles = undefined;
  assert.equal((await injected.readPreview('C:/previews/p.jpg')).code, 'PREVIEW_UNAVAILABLE');
  ctx.remote.workspaceFiles = savedFiles;
  ctx.remote = undefined;
  assert.equal((await injected.requestSnapshot()).code, 'PANEL_UNAVAILABLE');
  assert.equal((await injected.readPreview('C:/previews/p.jpg')).code, 'PREVIEW_UNAVAILABLE');
});

test('sidebar.panellist entry and main page share an id, remember the last on-screen session, and go back', async () => {
  const mod = loaded.factory(() => fakeReact);
  const { ctx, state } = makeCtx();
  const pos = state.slotInjections.length;
  state.onScreen = 'sess-onscreen';
  state.layout = { selectPanel(id) { state.selected = id; } };
  mod.apply(ctx);
  assert.ok(state.slotInjections.length >= pos + 4);
  const main = state.registrations.find((r) => r.opts.name === 'main');
  const sideEntry = state.registrations.find((r) => r.opts.name === 'sidebar.panellist');
  assert.equal(sideEntry.opts.id, main.opts.key);
  assert.equal(sideEntry.opts.label(), 'LightCraft 调色');
  const inj = main.opts.inject();
  assert.equal(inj.getSessionId(), 'sess-onscreen');
  state.onScreen = 'sess-next';
  state.mountedListener();
  assert.equal(inj.getSessionId(), 'sess-next');

  state.reply = { ok: true, value: { result: { kind: 'success', text: JSON.stringify({ ok: true, snapshot: { schema: 'dsh-lightcraft.panel/v2', state: 'ok' } }) } } };
  const snap = await inj.requestSnapshotFor('sess-next');
  assert.equal(snap.ok, true);
  assert.equal(state.commands.at(-1)[0], 'sess-next');
  assert.deepEqual(JSON.parse(state.commands.at(-1)[1].slice('/lightcraft-panel '.length)), { op: 'snapshot' });

  state.readReply = { ok: true, value: { data: new Uint8Array([9, 8, 7]) } };
  const mainPreview = await inj.readPreviewFor('sess-next', 'C:/previews/b.png', undefined);
  assert.equal(mainPreview.ok, true);
  assert.equal(mainPreview.blob.type, 'image/png');
  assert.equal(state.reads.at(-1)[0], 'sess-next');
  assert.equal(state.reads.at(-1)[1], 'C:/previews/b.png');

  inj.openConversation();
  assert.equal(state.selected, null);

  const t = ctx.locale.bind('lightcraft-ai');
  const tree = main.component({ t, ...inj });
  assert.ok(tree && tree.type === 'div');
  const empty = main.component({ ...inj, getSessionId: () => null, t });
  assert.ok(empty && empty.type === 'div');
});

test('client.js source keeps theme and a11y constraints', () => {
  assert.equal(/--dsw-(?!alias-)/.test(source), false);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(source.replace(/'[^']*'/g, "''")), false);
  for (const attr of ['aria-label', 'aria-pressed', 'aria-busy', 'aria-live', 'aria-hidden']) assert.ok(source.includes(attr), attr);
  assert.ok(source.includes("type: 'button'"));
  assert.ok(source.includes("role: 'status'"));
  assert.ok(!/setInterval|setTimeout/.test(source));
  assert.ok(source.includes("typeof ctx.sidebarRight.openTab === 'function'"));
  assert.ok(source.includes("className: 'lcai-layout'"));
  assert.ok(source.includes('@container (min-width:760px)'));
  assert.ok(source.includes("className: 'lcai-mainpage'"));
  assert.ok(source.includes("className: 'lcai-seg'"));
  assert.ok(source.includes('remote.workspaceFiles.readBytes'));
  assert.ok(source.includes('URL.createObjectURL') && source.includes('URL.revokeObjectURL'));
  assert.equal(/data:image/i.test(source), false);
  assert.equal(/data:[a-z]+\/[a-z0-9.+-]+;base64/i.test(source), false);
});
