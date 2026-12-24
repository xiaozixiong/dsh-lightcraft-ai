/* dsh-lightcraft-ai 0.4.4 — DSH Web Client panel (plain JS, no build step).
 * Registers: sidebar.right.pane.tab + conversation.session.panel.section + sidebar.panellist/main global page entry.
 * Read path: useProjection('lightcraftGradingPanel') (no requests); explicit snapshot commands on open/refresh only.
 * Preview bytes: snapshot carries previews/ file paths; bytes are read separately via remote.workspaceFiles.readBytes.
 * Write path: two rollback buttons -> lightcraft-panel command -> shared rollbackTo guard.
 */
window.__ModuleLoader__.load({
  id: 'dsh-lightcraft-ai',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useRef } = React;

    const NS = 'lightcraft-ai';
    const PANEL_KEY = 'lightcraftGradingPanel';
    const TAB_ID = 'dsh-lightcraft-ai/grading-panel';
    const TAB_KIND = 'lightcraft-grading-panel';
    const SECTION_ID = 'lightcraft-grading';
    const MAIN_PANEL_ID = 'lightcraft-grading';

    const zh = {
      'section.title': 'LightCraft 调色',
      'tab.title': 'LightCraft 调色',
      'guide.title': 'LightCraft 调色面板',
      'guide.description': '查看当前照片的指标、参数差异与历史，并回退到基线或最佳候选。',
      'header.photo': '照片',
      'status.unknown': '等待读数',
      'status.connected': '已连接',
      'status.disconnected': '未连接',
      'status.noPhoto': '未选照片',
      'common.refresh': '刷新',
      'common.refreshing': '读取中…',
      'common.cancel': '取消',
      'common.confirm': '确认',
      'common.working': '处理中…',
      'common.yes': '是',
      'common.no': '否',
      'common.dismiss': '关闭提示',
      'preview.title': '预览',
      'preview.current': '当前',
      'preview.baseline': '基线',
      'preview.group': '预览图来源',
      'preview.currentAlt': '当前调色效果预览',
      'preview.baselineAlt': '调色前基线预览',
      'preview.currentHint': '当前效果',
      'preview.baselineHint': '调色前基线（临时渲染）',
      'preview.empty': '暂无预览，点刷新获取。',
      'preview.pending': '正在读取预览…',
      'preview.baselineEmpty': '暂无基线预览，先让助手运行 grade_measure。',
      'preview.unavailable': '预览图暂不可用（体积超限或渲染失败），仅显示数字。',
      'preview.readFailed': '预览读取失败，仅显示数字。',
      'metrics.title': '指标',
      'metrics.empty': '还没有指标，先让助手运行 grade_measure。',
      'metrics.lumaMedian': '中位亮度',
      'metrics.lumaSpread': '对比范围',
      'metrics.colorCastRB': '暖度',
      'metrics.colorCastGM': '绿-洋红',
      'metrics.highlightClip': '高光裁切',
      'metrics.shadowClip': '阴影裁切',
      'metrics.skin': '肤色（软参考）',
      'evaluation.title': '最近评估',
      'evaluation.empty': '暂无评估；先让助手运行 grade_evaluate。',
      'evaluation.pass': '通过',
      'evaluation.fail': '待改进',
      'evaluation.loss': 'loss {loss}',
      'evaluation.checks': '检查项（{count}）',
      'evaluation.checkOk': '通过',
      'evaluation.checkFail': '未通过',
      'diff.title': '参数差异',
      'diff.empty': '没有相对基线的参数差异。',
      'diff.noBaseline': '暂无基线。',
      'history.title': '历史',
      'history.empty': '暂无操作历史。',
      'history.steps': '{count} 步',
      'candidate.title': '最佳候选',
      'candidate.empty': '暂无最佳候选',
      'candidate.line': 'loss {loss} · rev {rev}',
      'actions.title': '操作',
      'actions.rollbackBaseline': '回退到基线',
      'actions.restoreBest': '恢复最佳候选',
      'actions.note': '面板只读观测；写操作只有上面两个，均走与 grade_rollback 相同的 expectedRevision 校验。',
      'actions.confirmBaseline': '将把当前编辑换成基线；原状态保留在 LightCraft 历史。',
      'actions.confirmBest': '将把当前编辑换成最佳候选；原状态保留在 LightCraft 历史。',
      'actions.confirmAria': '确认恢复操作',
      'notice.rollbackBaseline': '已恢复基线。',
      'notice.rollbackBest': '已恢复最佳候选。',
      'conflict.message': '照片已被改动，已刷新。请确认后再操作。',
      'state.engine_unreachable': 'LightCraft 未连接；按 README 的 MCP 开关检查后重试。',
      'state.no_photo': '先在 LightCraft 选中一张照片。',
      'state.no_baseline': '暂无基线；先让助手运行 grade_measure 建立基线。',
      'state.waiting': '还没有调色读数：让助手先运行 grade_status 或 grade_measure。',
      'section.noPhoto': '让助手先运行 grade_status',
      'section.noData': '暂无调色读数',
      'section.loading': '正在读取 LightCraft 状态…',
      'section.open': '打开调色面板',
      'section.skin': '肤色',
      'sidebar.entry': 'LightCraft 调色',
      'main.kicker': 'LIGHTCRAFT · 全局面板',
      'main.empty': '还没有可显示的会话。先在左侧选择一个会话，再点「LightCraft 调色」。',
      'main.back': '返回对话',
      'err.PANEL_UNAVAILABLE': '面板接口不可用，请重载插件或升级。',
      'err.PANEL_ACTION_UNKNOWN': '不支持的面板操作。',
      'err.PANEL_BAD_REQUEST': '面板请求无效，请点刷新重试。',
      'err.ENGINE_UNREACHABLE': 'LightCraft 未连接；按 README 的 MCP 开关检查后重试。',
      'err.NO_PHOTO': '先在 LightCraft 选中一张照片。',
      'err.NO_SESSION_BASELINE': '暂无基线，先让助手运行 grade_measure。',
      'err.NO_SESSION_BEST': '暂无最佳候选。',
      'err.REVISION_CONFLICT': '照片已被改动，已刷新。请确认后再操作。',
      'err.REMOTE_ERROR': '面板请求失败，请稍后重试。',
      'err.COMMAND_ERROR': '面板命令执行失败。',
      'err.PANEL_BAD_REPLY': '面板回复无法解析，请重载插件或升级。',
      'err.PANEL_REQUEST_FAILED': '面板请求失败，请稍后重试。',
      'err.generic': '操作失败，请点刷新重试。',
    };
    const en = {
      'section.title': 'LightCraft Grading',
      'tab.title': 'LightCraft Grading',
      'guide.title': 'LightCraft grading panel',
      'guide.description': 'Review metrics, control differences and history, then restore the baseline or best candidate.',
      'header.photo': 'Photo',
      'status.unknown': 'Waiting for readings',
      'status.connected': 'Connected',
      'status.disconnected': 'Not connected',
      'status.noPhoto': 'No photo selected',
      'common.refresh': 'Refresh',
      'common.refreshing': 'Loading…',
      'common.cancel': 'Cancel',
      'common.confirm': 'Confirm',
      'common.working': 'Working…',
      'common.yes': 'Yes',
      'common.no': 'No',
      'common.dismiss': 'Dismiss',
      'preview.title': 'Preview',
      'preview.current': 'Current',
      'preview.baseline': 'Baseline',
      'preview.group': 'Preview source',
      'preview.currentAlt': 'Preview of the current grade',
      'preview.baselineAlt': 'Preview of the baseline before grading',
      'preview.currentHint': 'Current look',
      'preview.baselineHint': 'Baseline before grading (temporary render)',
      'preview.empty': 'No preview yet. Press Refresh to load one.',
      'preview.pending': 'Loading preview…',
      'preview.baselineEmpty': 'No baseline preview yet; ask the assistant to run grade_measure.',
      'preview.unavailable': 'Preview is unavailable right now (too large or render failed); showing numbers only.',
      'preview.readFailed': 'Preview could not be read; showing numbers only.',
      'metrics.title': 'Metrics',
      'metrics.empty': 'No metrics yet; ask the assistant to run grade_measure.',
      'metrics.lumaMedian': 'Median luma',
      'metrics.lumaSpread': 'Contrast spread',
      'metrics.colorCastRB': 'Warmth',
      'metrics.colorCastGM': 'Green–magenta',
      'metrics.highlightClip': 'Highlight clip',
      'metrics.shadowClip': 'Shadow clip',
      'metrics.skin': 'Skin tone (soft reference)',
      'evaluation.title': 'Latest evaluation',
      'evaluation.empty': 'No evaluation yet; ask the assistant to run grade_evaluate.',
      'evaluation.pass': 'Pass',
      'evaluation.fail': 'Needs work',
      'evaluation.loss': 'loss {loss}',
      'evaluation.checks': 'Checks ({count})',
      'evaluation.checkOk': 'pass',
      'evaluation.checkFail': 'fail',
      'diff.title': 'Control differences',
      'diff.empty': 'No control differs from the baseline.',
      'diff.noBaseline': 'No baseline yet.',
      'history.title': 'History',
      'history.empty': 'No operations recorded yet.',
      'history.steps': '{count} steps',
      'candidate.title': 'Best candidate',
      'candidate.empty': 'No best candidate yet',
      'candidate.line': 'loss {loss} · rev {rev}',
      'actions.title': 'Actions',
      'actions.rollbackBaseline': 'Roll back to baseline',
      'actions.restoreBest': 'Restore best candidate',
      'actions.note': 'The panel is read-only except for the two rollback buttons; both use the same expectedRevision guard as grade_rollback.',
      'actions.confirmBaseline': 'This replaces the current edit with the baseline; the previous state stays in LightCraft history.',
      'actions.confirmBest': 'This replaces the current edit with the best candidate; the previous state stays in LightCraft history.',
      'actions.confirmAria': 'Confirm rollback',
      'notice.rollbackBaseline': 'Restored the baseline.',
      'notice.rollbackBest': 'Restored the best candidate.',
      'conflict.message': 'The photo changed, so the panel was refreshed. Review it and try again.',
      'state.engine_unreachable': 'LightCraft is not connected. Check the MCP switch described in the README, then refresh.',
      'state.no_photo': 'Select a photo in LightCraft first.',
      'state.no_baseline': 'No baseline yet; ask the assistant to run grade_measure.',
      'state.waiting': 'No grading readings yet: ask the assistant to run grade_status or grade_measure.',
      'section.noPhoto': 'Ask the assistant to run grade_status first',
      'section.noData': 'No grading readings yet',
      'section.loading': 'Reading LightCraft status…',
      'section.open': 'Open grading panel',
      'section.skin': 'skin',
      'sidebar.entry': 'LightCraft Grading',
      'main.kicker': 'LIGHTCRAFT · GLOBAL PANEL',
      'main.empty': 'No conversation to show yet. Pick a conversation on the left, then click LightCraft Grading.',
      'main.back': 'Back to conversation',
      'err.PANEL_UNAVAILABLE': 'The panel interface is unavailable. Reload the plugin or upgrade.',
      'err.PANEL_ACTION_UNKNOWN': 'Unsupported panel action.',
      'err.PANEL_BAD_REQUEST': 'The panel request was invalid. Press Refresh and try again.',
      'err.ENGINE_UNREACHABLE': 'LightCraft is not connected. Check the MCP switch described in the README, then refresh.',
      'err.NO_PHOTO': 'Select a photo in LightCraft first.',
      'err.NO_SESSION_BASELINE': 'No baseline yet; ask the assistant to run grade_measure.',
      'err.NO_SESSION_BEST': 'No best candidate yet.',
      'err.REVISION_CONFLICT': 'The photo changed, so the panel was refreshed. Review it and try again.',
      'err.REMOTE_ERROR': 'The panel request failed. Please try again.',
      'err.COMMAND_ERROR': 'The panel command failed.',
      'err.PANEL_BAD_REPLY': 'The panel reply could not be parsed. Reload the plugin or upgrade.',
      'err.PANEL_REQUEST_FAILED': 'The panel request failed. Please try again.',
      'err.generic': 'The operation failed. Press Refresh and try again.',
    };

    const css = [
      '.lcai-panel{container-type:inline-size;display:flex;flex-direction:column;gap:18px;padding:22px 26px 28px;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base)}',
      '.lcai-mainpage{box-sizing:border-box;width:100%;max-width:1120px;margin:0 auto;padding:20px 28px 40px;display:flex;flex-direction:column;gap:14px}',
      '.lcai-pagebar{display:flex;align-items:center;justify-content:space-between;gap:12px}',
      '.lcai-pagekicker{font-size:11px;font-weight:600;letter-spacing:.1em;text-transform:uppercase;color:var(--dsw-alias-label-tertiary)}',
      '.lcai-head{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;flex-wrap:wrap;padding-bottom:16px;border-bottom:1px solid var(--dsw-alias-border-l2)}',
      '.lcai-headmain{display:flex;flex-direction:column;gap:4px;min-width:0}',
      '.lcai-titlewrap{display:flex;align-items:center;gap:10px;flex-wrap:wrap}',
      '.lcai-title{font-size:22px;line-height:1.25;font-weight:600;letter-spacing:-.01em;margin:0}',
      '.lcai-sub{font-size:12px;color:var(--dsw-alias-label-secondary);margin:0}',
      '.lcai-headmeta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end}',
      '.lcai-chip{display:inline-flex;align-items:center;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;padding:2px 9px;font-size:11px;line-height:1.5;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1)}',
      '.lcai-badge{display:inline-flex;align-items:center;gap:5px;font-size:11px;font-weight:500;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;padding:2px 9px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1)}',
      '.lcai-badge[data-status="success"]{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}',
      '.lcai-badge[data-status="warn"]{color:var(--dsw-alias-state-warn-label);border-color:var(--dsw-alias-state-warn-primary)}',
      '.lcai-badge[data-status="error"]{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}',
      '.lcai-dot{width:8px;height:8px;border-radius:50%;display:inline-block;background:var(--dsw-alias-label-caption)}',
      '.lcai-dot[data-tone="success"]{background:var(--dsw-alias-state-success-primary)}',
      '.lcai-dot[data-tone="error"]{background:var(--dsw-alias-state-error-primary)}',
      '.lcai-dot[data-tone="warn"]{background:var(--dsw-alias-state-warn-primary)}',
      '.lcai-muted{color:var(--dsw-alias-label-secondary);font-size:12px}',
      '.lcai-block{display:flex;flex-direction:column;gap:8px;min-width:0}',
      '.lcai-h{display:flex;align-items:center;gap:7px;font-size:11px;font-weight:600;margin:0;color:var(--dsw-alias-label-secondary);letter-spacing:.08em;text-transform:uppercase}',
      '.lcai-h::before{content:"";display:inline-block;width:3px;height:12px;border-radius:2px;background:var(--dsw-alias-state-business-primary)}',
      '.lcai-card{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:12px 14px;background:var(--dsw-alias-bg-layer-1)}',
      '.lcai-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(132px,1fr));gap:8px}',
      '.lcai-k{font-size:11px;color:var(--dsw-alias-label-secondary);letter-spacing:.02em}',
      '.lcai-v{font-size:19px;font-weight:600;line-height:1.3;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary)}',
      '.lcai-delta{color:var(--dsw-alias-label-tertiary);font-size:11px;font-weight:400;margin-left:4px}',
      '.lcai-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}',
      '.lcai-btn{display:inline-flex;align-items:center;justify-content:center;min-height:30px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);padding:4px 12px;cursor:pointer;font:inherit;font-weight:500;line-height:1.4;transition:background .12s ease,border-color .12s ease}',
      '.lcai-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
      '.lcai-btn:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active)}',
      '.lcai-btn:disabled{opacity:.45;cursor:default}',
      '.lcai-btn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}',
      '.lcai-btn-primary{border-color:var(--dsw-alias-button-primary-fill);background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-on-color)}',
      '.lcai-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}',
      '.lcai-btn[aria-pressed="true"]{background:var(--dsw-alias-button-ghost-active-fill);border-color:var(--dsw-alias-button-ghost-active-border);font-weight:600}',
      '.lcai-previewbar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:10px}',
      '.lcai-seg{display:inline-flex;align-items:center;gap:2px;padding:2px;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-layer-2)}',
      '.lcai-seg .lcai-btn{border-color:transparent;background:transparent;min-height:24px;padding:2px 10px;border-radius:6px}',
      '.lcai-seg .lcai-btn[aria-pressed="true"]{background:var(--dsw-alias-button-ghost-active-fill);border-color:var(--dsw-alias-button-ghost-active-border);font-weight:600}',
      '.lcai-previewwrap{display:flex;align-items:center;justify-content:center;min-height:60px}',
      '.lcai-img{display:block;max-width:100%;max-height:460px;border-radius:10px;object-fit:contain;background:var(--dsw-alias-bg-layer-2);margin:0 auto}',
      '.lcai-figs{display:flex;flex-wrap:wrap;gap:8px;align-items:flex-start}',
      '.lcai-fig{flex:1 1 140px;min-width:0;margin:0;display:flex;flex-direction:column;gap:4px}',
      '.lcai-layout{display:flex;flex-direction:column;gap:18px;min-width:0}',
      '.lcai-maincol,.lcai-sidecol{display:flex;flex-direction:column;gap:18px;min-width:0}',
      '@container (min-width:760px){.lcai-layout{display:grid;grid-template-columns:minmax(0,1.55fr) minmax(250px,1fr);column-gap:20px;align-items:start}}',
      '.lcai-list{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:2px}',
      '.lcai-mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px}',
      '.lcai-scroll{max-height:200px;overflow:auto}',
      '.lcai-warn{color:var(--dsw-alias-state-warn-label,var(--dsw-alias-label-primary))}',
      '.lcai-callout{display:flex;align-items:center;gap:8px;border:1px solid var(--dsw-alias-border-l2);border-left:3px solid var(--dsw-alias-state-business-primary);border-radius:10px;padding:10px 14px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font-size:12px}',
      '.lcai-err{color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-state-error-primary);border-radius:10px;padding:8px 12px}',
      '.lcai-sticky{position:sticky;top:0;z-index:2;border:1px solid var(--dsw-alias-state-warn-primary);border-radius:10px;padding:8px 12px;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}',
      '.lcai-notice{color:var(--dsw-alias-state-success-secondary)}',
      '.lcai-sec{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;line-height:1.4;color:var(--dsw-alias-label-primary)}',
      '.lcai-sec-name{font-weight:600;max-width:14em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.lcai-photo{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}',
      '.lcai-details summary{cursor:pointer;color:var(--dsw-alias-label-secondary);font-size:12px}',
      '.lcai-confirm{display:flex;flex-direction:column;gap:6px;border:1px solid var(--dsw-alias-state-warn-primary);border-radius:10px;padding:10px 12px;background:var(--dsw-alias-bg-layer-1)}',
    ].join('');

    function formatNumber(v) {
      return Number.isFinite(v) ? String(Math.round(v * 1000) / 1000) : '—';
    }
    function fmt(v, t) {
      if (v === null || v === undefined) return '—';
      if (typeof v === 'number') return formatNumber(v);
      if (typeof v === 'boolean') return v ? t('common.yes') : t('common.no');
      if (Array.isArray(v)) return v.map((x) => fmt(x, t)).join(', ');
      if (typeof v === 'object') return JSON.stringify(v);
      return String(v);
    }
    function clock(iso) {
      const s = typeof iso === 'string' ? iso : '';
      return /^\d{4}-\d{2}-\d{2}T/.test(s) ? s.slice(11, 19) : '—';
    }
    function shortRev(rev) {
      return rev ? String(rev).slice(-8) : '—';
    }
    function errorText(t, code, message) {
      if (code) {
        const key = 'err.' + code;
        const localized = t(key);
        if (localized !== key) return localized;
      }
      return message || t('err.generic');
    }

    async function callPanel(ctx, sessionId, request) {
      if (!sessionId) return { ok: false, code: 'PANEL_REQUEST_FAILED' };
      try {
        const commands = ctx.remote && ctx.remote.commands;
        if (!commands || typeof commands.execute !== 'function') return { ok: false, code: 'PANEL_UNAVAILABLE' };
        const res = await commands.execute(sessionId, '/lightcraft-panel ' + JSON.stringify(request), []);
        if (res === undefined) return { ok: false, code: 'PANEL_UNAVAILABLE' };
        if (!res || res.ok !== true) {
          const err = res && res.error;
          return { ok: false, code: 'REMOTE_ERROR', message: (err && (err.message || err.code)) || '' };
        }
        const ex = res.value;
        if (ex === undefined) return { ok: false, code: 'PANEL_UNAVAILABLE' };
        if (!ex.result || ex.result.kind !== 'success') return { ok: false, code: 'COMMAND_ERROR', message: ex.result && ex.result.text ? ex.result.text : '' };
        try {
          const parsed = JSON.parse(ex.result.text || '');
          if (!parsed || typeof parsed !== 'object') return { ok: false, code: 'PANEL_BAD_REPLY' };
          return parsed;
        } catch { return { ok: false, code: 'PANEL_BAD_REPLY' }; }
      } catch (error) {
        return { ok: false, code: 'PANEL_REQUEST_FAILED', message: String((error && error.message) || error) };
      }
    }

    async function readPreviewBytes(ctx, sessionId, path, signal) {
      if (!sessionId || !path) return { ok: false, code: 'PREVIEW_UNAVAILABLE' };
      try {
        const files = ctx.remote && ctx.remote.workspaceFiles;
        if (!files || typeof files.readBytes !== 'function') return { ok: false, code: 'PREVIEW_UNAVAILABLE' };
        const res = await files.readBytes(sessionId, path, {}, signal);
        if (!res || res.ok !== true) return { ok: false, code: 'PREVIEW_UNAVAILABLE' };
        const data = res.value && res.value.data;
        if (!data) return { ok: false, code: 'PREVIEW_UNAVAILABLE' };
        const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
        if (!bytes.length) return { ok: false, code: 'PREVIEW_UNAVAILABLE' };
        const mime = String(path).toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
        return { ok: true, blob: new Blob([bytes], { type: mime }) };
      } catch {
        return { ok: false, code: 'PREVIEW_UNAVAILABLE' };
      }
    }

    function usePanelData({ sessionId, useProjection, requestSnapshot, auto = true }) {
      const projected = typeof useProjection === 'function' ? useProjection(PANEL_KEY) : undefined;
      const projectedRef = useRef(projected);
      projectedRef.current = projected;
      const requestRef = useRef(requestSnapshot);
      requestRef.current = requestSnapshot;
      const seqRef = useRef(0);
      const mountedRef = useRef(false);
      const [snapshot, setSnapshot] = useState(null);
      const [loading, setLoading] = useState(false);
      const [error, setError] = useState(null);

      const refresh = useCallback(async () => {
        if (!sessionId) return;
        const seq = ++seqRef.current;
        setLoading(true);
        let r;
        try {
          r = typeof requestRef.current === 'function' ? await requestRef.current() : { ok: false, code: 'PANEL_UNAVAILABLE' };
        } catch (e) {
          r = { ok: false, code: 'PANEL_REQUEST_FAILED', message: String((e && e.message) || e) };
        }
        if (!mountedRef.current || seq !== seqRef.current) return;
        setLoading(false);
        if (r && r.ok && r.snapshot) {
          setSnapshot({ data: r.snapshot, seenProjectedRevision: projectedRef.current ? (projectedRef.current.revision ?? null) : null });
          setError(null);
        } else {
          setError(r || { ok: false, code: 'PANEL_REQUEST_FAILED' });
        }
      }, [sessionId]);

      const acceptSnapshot = useCallback((data) => {
        if (!data) return;
        seqRef.current++;
        setLoading(false);
        setSnapshot({ data, seenProjectedRevision: projectedRef.current ? (projectedRef.current.revision ?? null) : null });
        setError(null);
      }, []);

      useEffect(() => {
        mountedRef.current = true;
        if (auto) refresh();
        return () => { mountedRef.current = false; };
      }, [refresh, auto]);

      const snap = snapshot ? snapshot.data : null;
      const snapRev = snap ? (snap.revision ?? null) : null;
      const projRev = projected ? (projected.revision ?? null) : null;
      const seenRev = snapshot ? snapshot.seenProjectedRevision : null;
      const projectedIsNewer = Boolean(projected) && ((projRev !== snapRev && projRev !== seenRev) || (projected.state === 'no_baseline' && Boolean(snap && snap.baseline)));
      let view;
      if (projected && (projectedIsNewer || !snap)) {
        view = { ...projected, preview: snap && snapRev === projRev ? snap.preview : null };
      } else if (snap) {
        view = snap;
      } else {
        view = null;
      }
      return { view, projected, loading, error, refresh, acceptSnapshot };
    }

    function section(title) {
      return h('h3', { className: 'lcai-h' }, title);
    }

    function PanelNavIcon({ size = 16 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true, focusable: false },
        h('path', { d: 'M4 5h16v14H4z', stroke: 'currentColor', strokeWidth: '1.6', strokeLinejoin: 'round' }),
        h('path', { d: 'M7.5 15 10 9.5l2.4 2.6 3-3.6 1.5 2.6', stroke: 'currentColor', strokeWidth: '1.6', strokeLinecap: 'round', strokeLinejoin: 'round' }));
    }

    function PreviewBlock({ view, loading, t, readPreview }) {
      const [which, setWhich] = useState('current');
      const readRef = useRef(readPreview);
      readRef.current = readPreview;
      const p = (view && view.preview) || {};
      const paths = {
        current: typeof p.current === 'string' ? p.current : null,
        baseline: typeof p.baseline === 'string' ? p.baseline : null,
      };
      const hasBaseline = Boolean(paths.baseline);
      const selectedPath = which === 'baseline' ? paths.baseline : paths.current;
      const [image, setImage] = useState({ path: null, url: null, status: 'idle' });

      useEffect(() => {
        if (!selectedPath) {
          setImage({ path: null, url: null, status: 'idle' });
          return undefined;
        }
        if (typeof readRef.current !== 'function') {
          setImage({ path: selectedPath, url: null, status: 'error' });
          return undefined;
        }
        let active = true;
        let objectUrl = null;
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        setImage({ path: selectedPath, url: null, status: 'loading' });
        (async () => {
          let r;
          try {
            r = await readRef.current(selectedPath, controller ? controller.signal : undefined);
          } catch {
            r = { ok: false };
          }
          if (!active) return;
          if (!r || !r.ok || !r.blob) {
            setImage({ path: selectedPath, url: null, status: 'error' });
            return;
          }
          try {
            objectUrl = URL.createObjectURL(r.blob);
          } catch {
            setImage({ path: selectedPath, url: null, status: 'error' });
            return;
          }
          if (!active) {
            URL.revokeObjectURL(objectUrl);
            objectUrl = null;
            return;
          }
          setImage({ path: selectedPath, url: objectUrl, status: 'ready' });
        })();
        return () => {
          active = false;
          if (controller) {
            try { controller.abort(); } catch {}
          }
          if (objectUrl) {
            try { URL.revokeObjectURL(objectUrl); } catch {}
            objectUrl = null;
          }
        };
      }, [selectedPath]);

      const matched = image.path === selectedPath;
      let body;
      if (p.unavailable) body = h('div', { className: 'lcai-muted' }, t('preview.unavailable'));
      else if (selectedPath && matched && image.status === 'ready' && image.url) body = h('img', { className: 'lcai-img', src: image.url, alt: which === 'baseline' ? t('preview.baselineAlt') : t('preview.currentAlt') });
      else if (selectedPath && matched && image.status === 'error') body = h('div', { className: 'lcai-muted' }, t('preview.readFailed'));
      else if (selectedPath || loading) body = h('div', { className: 'lcai-muted' }, t('preview.pending'));
      else if (which === 'baseline' && view && view.baseline) body = h('div', { className: 'lcai-muted' }, t('preview.baselineEmpty'));
      else body = h('div', { className: 'lcai-muted' }, t('preview.empty'));
      return h('section', { className: 'lcai-block', 'aria-label': t('preview.title') },
        section(t('preview.title')),
        h('div', { className: 'lcai-card' },
          h('div', { className: 'lcai-previewbar' },
            h('div', { className: 'lcai-seg', role: 'group', 'aria-label': t('preview.group') },
              h('button', { type: 'button', className: 'lcai-btn', 'aria-pressed': which === 'current', onClick: () => setWhich('current') }, t('preview.current')),
              h('button', { type: 'button', className: 'lcai-btn', 'aria-pressed': which === 'baseline', disabled: !hasBaseline, onClick: () => setWhich('baseline') }, t('preview.baseline'))),
            h('span', { className: 'lcai-muted' }, which === 'baseline' ? t('preview.baselineHint') : t('preview.currentHint'))),
          h('div', { className: 'lcai-previewwrap' }, body)));
    }

    function MetricsBlock({ view, t }) {
      const m = (view && view.metrics) || {};
      const cur = m.current || null;
      const delta = m.delta || null;
      if (!cur) return h('section', { className: 'lcai-block', 'aria-label': t('metrics.title') }, section(t('metrics.title')), h('div', { className: 'lcai-card lcai-muted' }, t('metrics.empty')));
      const cells = [
        ['metrics.lumaMedian', 'lumaMedian'],
        ['metrics.lumaSpread', 'lumaSpread'],
        ['metrics.colorCastRB', 'colorCastRB'],
        ['metrics.colorCastGM', 'colorCastGM'],
        ['metrics.highlightClip', 'highlightClip'],
        ['metrics.shadowClip', 'shadowClip'],
      ];
      const nodes = cells.map(([key, field]) => h('div', { key: field, className: 'lcai-card' },
        h('div', { className: 'lcai-k' }, t(key)),
        h('div', { className: 'lcai-v' }, fmt(cur[field], t),
          delta && typeof delta[field] === 'number' ? h('span', { className: 'lcai-delta' }, 'Δ' + (delta[field] > 0 ? '+' : '') + fmt(delta[field], t)) : null)));
      const skin = cur.skin || null;
      const skinValue = skin && skin.score !== undefined && skin.score !== null ? fmt(skin.score, t) : '—';
      const skinNote = skin ? (skin.bandLabel || skin.band || skin.status || '') : '';
      nodes.push(h('div', { key: 'skin', className: 'lcai-card' },
        h('div', { className: 'lcai-k' }, t('metrics.skin')),
        h('div', { className: 'lcai-v' }, skinValue, skinNote ? h('span', { className: 'lcai-delta' }, String(skinNote)) : null)));
      return h('section', { className: 'lcai-block', 'aria-label': t('metrics.title') }, section(t('metrics.title')), h('div', { className: 'lcai-grid' }, nodes));
    }

    function EvaluationBlock({ view, t }) {
      const ev = view && view.evaluation ? view.evaluation : null;
      if (!ev) return h('section', { className: 'lcai-block', 'aria-label': t('evaluation.title') }, section(t('evaluation.title')), h('div', { className: 'lcai-card lcai-muted' }, t('evaluation.empty')));
      const checks = Array.isArray(ev.checks) ? ev.checks : [];
      return h('section', { className: 'lcai-block', 'aria-label': t('evaluation.title') }, section(t('evaluation.title')),
        h('div', { className: 'lcai-card' },
          h('div', { className: 'lcai-row' },
            h('span', { className: 'lcai-badge' }, h('span', { className: 'lcai-dot', 'data-tone': ev.pass ? 'success' : 'warn', 'aria-hidden': 'true' }), ev.pass ? t('evaluation.pass') : t('evaluation.fail')),
            h('span', { className: 'lcai-muted' }, t('evaluation.loss', { loss: fmt(ev.loss, t) })),
            ev.summary ? h('span', { className: 'lcai-muted' }, String(ev.summary)) : null),
          checks.length ? h('details', { className: 'lcai-details' },
            h('summary', null, t('evaluation.checks', { count: checks.length })),
            h('ul', { className: 'lcai-list lcai-mono' }, checks.map((c, i) => h('li', { key: i },
              `${c.field || c.metric || 'check'} · ${c.ok ? t('evaluation.checkOk') : t('evaluation.checkFail')} · ${fmt(c.actual, t)}`)))) : null));
    }

    function DiffBlock({ view, t }) {
      const diff = view && Array.isArray(view.diff) ? view.diff : [];
      let body;
      if (!view || !view.baseline) body = h('div', { className: 'lcai-card lcai-muted' }, t('diff.noBaseline'));
      else if (!diff.length) body = h('div', { className: 'lcai-card lcai-muted' }, t('diff.empty'));
      else body = h('div', { className: 'lcai-card' }, h('ul', { className: 'lcai-list lcai-mono' }, diff.slice(0, 20).map((d, i) => h('li', { key: (d && d.control) || i },
        `${(d && (d.label || d.control)) || '(root)'}: ${fmt(d && d.before, t)} → ${fmt(d && d.after, t)}`))));
      return h('section', { className: 'lcai-block', 'aria-label': t('diff.title') }, section(t('diff.title')), body);
    }

    function HistoryBlock({ view, t }) {
      const hist = view && Array.isArray(view.history) ? view.history : [];
      return h('section', { className: 'lcai-block', 'aria-label': t('history.title') }, section(t('history.title')),
        hist.length
          ? h('div', { className: 'lcai-card lcai-scroll' }, h('ul', { className: 'lcai-list' }, hist.slice(-20).reverse().map((x, i) => h('li', { key: x.id || i },
            `${clock(x.at)} · ${x.tool || '—'}${x.label ? ' · ' + x.label : ''} · ${t('history.steps', { count: Number.isInteger(x.opCount) ? x.opCount : 0 })}` ))))
          : h('div', { className: 'lcai-card lcai-muted' }, t('history.empty')));
    }

    function CandidateBlock({ view, t }) {
      const c = view && view.candidate ? view.candidate : null;
      return h('section', { className: 'lcai-block', 'aria-label': t('candidate.title') }, section(t('candidate.title')),
        c
          ? h('div', { className: 'lcai-card' }, h('div', { className: 'lcai-v' }, t('candidate.line', { loss: fmt(c.loss, t), rev: shortRev(c.revision) })))
          : h('div', { className: 'lcai-card lcai-muted' }, t('candidate.empty')));
    }

    function PanelBody(props) {
      const { t, sessionId, useProjection, requestSnapshot, runAction, readPreview } = props;
      const data = usePanelData({ sessionId, useProjection, requestSnapshot });
      const view = data.view || {};
      const [busy, setBusy] = useState(false);
      const [confirm, setConfirm] = useState(null);
      const [notice, setNotice] = useState(null);
      const [conflict, setConflict] = useState(null);
      const loading = data.loading;
      const refresh = data.refresh;
      const acceptSnapshot = data.acceptSnapshot;
      const state = data.view ? view.state : null;
      const reachable = Boolean(view.engine && view.engine.reachable) && state !== 'engine_unreachable';
      const hasPhoto = Boolean(view.photo);
      let statusText = t('status.unknown');
      let statusTone = 'muted';
      if (data.view) {
        if (state === 'engine_unreachable') { statusText = t('status.disconnected'); statusTone = 'error'; }
        else if (state === 'no_photo' || !hasPhoto) { statusText = t('status.noPhoto'); statusTone = 'warn'; }
        else if (reachable) { statusText = t('status.connected'); statusTone = 'success'; }
      }
      const hasBaseline = Boolean(view.baseline);
      const hasBest = Boolean(view.candidate);
      const disabled = busy || loading || !sessionId || !view.revision || state === 'engine_unreachable' || state === 'no_photo';
      const openBlocked = disabled || !hasBaseline;
      const bestBlocked = disabled || !hasBest;

      const doAct = useCallback(async (to) => {
        setBusy(true);
        setNotice(null);
        setConfirm(null);
        let r;
        try {
          r = typeof runAction === 'function' ? await runAction(to, view.revision) : { ok: false, code: 'PANEL_UNAVAILABLE' };
        } catch (e) {
          r = { ok: false, code: 'PANEL_REQUEST_FAILED', message: String((e && e.message) || e) };
        }
        setBusy(false);
        if (r && r.ok) {
          if (r.snapshot) acceptSnapshot(r.snapshot);
          setConflict(null);
          setNotice({ kind: 'ok', text: to === 'baseline' ? t('notice.rollbackBaseline') : t('notice.rollbackBest') });
        } else if (r && r.code === 'REVISION_CONFLICT') {
          if (r.snapshot) acceptSnapshot(r.snapshot);
          setConflict({ code: r.code });
          setNotice(null);
        } else if (r) {
          if (r.snapshot) acceptSnapshot(r.snapshot);
          setNotice({ kind: 'error', text: errorText(t, r.code, r.message) });
        }
      }, [runAction, view.revision, acceptSnapshot, t]);

      let stateBanner = null;
      if (state === 'engine_unreachable') stateBanner = t('state.engine_unreachable');
      else if (state === 'no_photo') stateBanner = t('state.no_photo');
      else if (!data.view) stateBanner = loading ? t('section.loading') : (data.error ? null : t('state.waiting'));
      else if (state === 'no_baseline') stateBanner = t('state.no_baseline');

      const confirmText = confirm === 'baseline' ? t('actions.confirmBaseline') : confirm === 'best' ? t('actions.confirmBest') : '';
      const noticeTone = notice && notice.kind === 'error' ? 'lcai-err' : 'lcai-notice';

      return h('div', { className: 'lcai-panel', 'data-lcai-panel': '1' },
        h('style', null, css),
        h('header', { className: 'lcai-head' },
          h('div', { className: 'lcai-headmain' },
            h('div', { className: 'lcai-titlewrap' },
              h('h2', { className: 'lcai-title' }, t('tab.title')),
              h('span', { className: 'lcai-badge', 'data-status': statusTone }, h('span', { className: 'lcai-dot', 'data-tone': statusTone, 'aria-hidden': 'true' }), statusText)),
            h('p', { className: 'lcai-sub' }, t('guide.description'))),
          (view.photo || view.revision) ? h('div', { className: 'lcai-headmeta' },
            view.photo ? h('span', { className: 'lcai-chip lcai-mono lcai-photo' }, `#${view.photo.id} ${view.photo.filename || ''}${view.photo.width && view.photo.height ? ' · ' + view.photo.width + '×' + view.photo.height : ''}`) : null,
            view.revision ? h('span', { className: 'lcai-chip lcai-mono' }, 'rev ' + shortRev(view.revision)) : null) : null),
        conflict ? h('div', { className: 'lcai-sticky', role: 'alert' },
          h('span', null, conflict.message || t('conflict.message')),
          h('button', { type: 'button', className: 'lcai-btn', 'aria-label': t('common.dismiss'), onClick: () => setConflict(null) }, t('common.dismiss'))) : null,
        data.error ? h('div', { className: 'lcai-err', role: 'alert' }, errorText(t, data.error.code, data.error.message)) : null,
        stateBanner ? h('div', { className: 'lcai-callout' }, stateBanner) : null,
        h('div', { role: 'status', 'aria-live': 'polite', className: loading ? 'lcai-muted' : (notice ? noticeTone : '') },
          loading ? t('common.refreshing') : (notice ? notice.text : '')),
        h('div', { className: 'lcai-layout' },
          h('div', { className: 'lcai-maincol' },
            h(PreviewBlock, { view: data.view, loading, t, readPreview }),
            h(MetricsBlock, { view: data.view, t }),
            h(EvaluationBlock, { view: data.view, t })),
          h('div', { className: 'lcai-sidecol' },
            h(DiffBlock, { view: data.view, t }),
            h(HistoryBlock, { view: data.view, t }),
            h(CandidateBlock, { view: data.view, t }),
            h('section', { className: 'lcai-block', 'aria-label': t('actions.title') }, section(t('actions.title')),
              h('div', { className: 'lcai-row' },
                h('button', { type: 'button', className: 'lcai-btn lcai-btn-primary', disabled: openBlocked, 'aria-label': t('actions.rollbackBaseline'), 'aria-busy': busy, onClick: () => setConfirm('baseline') }, t('actions.rollbackBaseline')),
                h('button', { type: 'button', className: 'lcai-btn', disabled: bestBlocked, 'aria-label': t('actions.restoreBest'), 'aria-busy': busy, onClick: () => setConfirm('best') }, t('actions.restoreBest')),
                h('button', { type: 'button', className: 'lcai-btn', disabled: loading || busy || !sessionId, 'aria-busy': loading, 'aria-label': t('common.refresh'), onClick: refresh }, loading ? t('common.refreshing') : t('common.refresh'))),
              confirm ? h('div', { className: 'lcai-confirm', role: 'group', 'aria-label': t('actions.confirmAria') },
                h('div', null, confirmText),
                h('div', { className: 'lcai-row' },
                  h('button', { type: 'button', className: 'lcai-btn lcai-btn-primary', disabled: busy, onClick: () => doAct(confirm) }, busy ? t('common.working') : t('common.confirm')),
                  h('button', { type: 'button', className: 'lcai-btn', disabled: busy, onClick: () => setConfirm(null) }, t('common.cancel')))) : null,
              h('div', { className: 'lcai-muted' }, t('actions.note'))))));
    }

    function SummarySection(props) {
      const { t, sessionId, useProjection, requestSnapshot, openPanel } = props;
      const data = usePanelData({ sessionId, useProjection, requestSnapshot, auto: false });
      if (!sessionId) return null;
      const open = () => { if (typeof openPanel === 'function') openPanel(); };
      const view = data.view || null;
      const state = view ? view.state : null;
      let tone = 'muted';
      let label = null;
      if (!view) label = data.error ? errorText(t, data.error.code, data.error.message) : (data.loading ? t('section.loading') : t('section.noData'));
      else if (state === 'engine_unreachable') { tone = 'error'; label = t('status.disconnected'); }
      else if (state === 'no_photo' || !view.photo) { tone = 'warn'; label = t('section.noPhoto'); }
      else { tone = 'success'; }
      const cur = (view && view.metrics && view.metrics.current) || null;
      const skinScore = cur && cur.skin && cur.skin.score !== undefined && cur.skin.score !== null ? fmt(cur.skin.score, t) : '—';
      const summary = `mid Luma ${fmt(cur ? cur.lumaMedian : null, t)} · ${t('section.skin')} ${skinScore}`;
      return h('div', { className: 'lcai-sec', 'data-lcai-section': '1' },
        h('style', null, css),
        h('span', { className: 'lcai-dot', 'data-tone': tone, 'aria-hidden': 'true' }),
        view && view.photo
          ? h('span', { className: 'lcai-sec-name', title: view.photo.filename || ('#' + view.photo.id) }, view.photo.filename || ('#' + view.photo.id))
          : null,
        label
          ? h('span', { className: tone === 'error' ? 'lcai-warn' : 'lcai-muted' }, label)
          : h('span', { className: 'lcai-muted' }, summary),
        h('button', { type: 'button', className: 'lcai-btn', onClick: open }, t('section.open')));
    }

    function MainPanelPage(props) {
      const { t, getSessionId, requestSnapshotFor, runActionFor, readPreviewFor, openConversation } = props;
      const sessionId = typeof getSessionId === 'function' ? getSessionId() : null;
      const pageBar = h('div', { className: 'lcai-pagebar' },
        h('span', { className: 'lcai-pagekicker' }, t('main.kicker')),
        h('button', { type: 'button', className: 'lcai-btn', onClick: openConversation }, '← ' + t('main.back')));
      if (!sessionId) {
        return h('div', { className: 'lcai-mainpage', 'data-lcai-mainpage': '1' },
          h('style', null, css),
          pageBar,
          h('div', { className: 'lcai-panel' },
            h('h2', { className: 'lcai-title' }, t('tab.title')),
            h('div', { className: 'lcai-callout' }, t('main.empty'))));
      }
      return h('div', { className: 'lcai-mainpage', 'data-lcai-mainpage': '1' },
        pageBar,
        h(PanelBody, { t, sessionId, requestSnapshot: () => requestSnapshotFor(sessionId), runAction: (to, rev) => runActionFor(sessionId, to, rev), readPreview: (path, signal) => readPreviewFor(sessionId, path, signal) }));
    }

    return {
      inject: ['slots', 'remote', 'remote.commands', 'remote.workspaceFiles', 'locale', 'sidebarRight', 'sidebarRightTabs'],
      apply(ctx) {
        const t = ctx.locale.bind(NS);
        const layout = (typeof ctx.get === 'function' ? ctx.get('layout') : null) || ctx.layout || null;
        const openPanel = () => { try { if (ctx.sidebarRight && typeof ctx.sidebarRight.openTab === 'function') ctx.sidebarRight.openTab(TAB_KIND); } catch {} };
        const openConversation = () => { try { if (layout && typeof layout.selectPanel === 'function') layout.selectPanel(null); } catch {} };
        let lastSessionId = null;
        try {
          const mounted = ctx.sidebarRight && ctx.sidebarRight.mounted;
          const remember = () => { try { const id = mounted && typeof mounted.getSnapshot === 'function' ? mounted.getSnapshot() : undefined; if (typeof id === 'string' && id) lastSessionId = id; } catch {} };
          remember();
          if (mounted && typeof mounted.subscribe === 'function') ctx.effect(() => mounted.subscribe(remember), 'lightcraft-ai: remember on-screen session');
        } catch {}
        const getSessionId = () => lastSessionId;
        const bindSession = (sessionId) => ({
          sessionId,
          requestSnapshot: () => callPanel(ctx, sessionId, { op: 'snapshot' }),
          runAction: (to, expectedRevision) => callPanel(ctx, sessionId, { op: 'act', action: 'rollback', to, expectedRevision }),
          readPreview: (path, signal) => readPreviewBytes(ctx, sessionId, path, signal),
          openPanel,
        });
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'lightcraft-ai: dictionaries');
        ctx.slots.inject('conversation.session.panel.section', () => ctx.slots.register({
          name: 'conversation.session.panel.section',
          id: SECTION_ID,
          order: 150,
          label: () => t('section.title'),
          locale: NS,
          inject: bindSession,
        }, SummarySection));
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: TAB_ID,
          kind: TAB_KIND,
          title: () => t('tab.title'),
          keepMounted: true,
          guide: [{
            id: 'lightcraft-grading-panel',
            order: 90,
            title: () => t('guide.title'),
            description: () => t('guide.description'),
          }],
        }), 'lightcraft-ai: sidebar tab type');
        ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: TAB_ID,
          locale: NS,
          inject: bindSession,
        }, PanelBody));
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: MAIN_PANEL_ID,
          locale: NS,
          inject: () => ({
            getSessionId,
            requestSnapshotFor: (sid) => callPanel(ctx, sid, { op: 'snapshot' }),
            runActionFor: (sid, to, expectedRevision) => callPanel(ctx, sid, { op: 'act', action: 'rollback', to, expectedRevision }),
            readPreviewFor: (sid, path, signal) => readPreviewBytes(ctx, sid, path, signal),
            openConversation,
          }),
        }, MainPanelPage));
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: MAIN_PANEL_ID,
          order: 30,
          locale: NS,
          label: () => t('sidebar.entry'),
        }, PanelNavIcon));
      },
    };
  },
});
