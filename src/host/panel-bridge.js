import { buildPanelSnapshot, runPanelAction } from './panel-service.js';

/**
 * Handle one `lightcraft-panel` command request. rawInput is JSON:
 *   {"op":"snapshot"}  -> {ok:true, snapshot}
 *   {"op":"act","action":"rollback","to":"baseline","expectedRevision":"..."} -> {ok:true, snapshot, ...}
 * Snapshot preview fields are previews/ file references, never data URLs, so DSH's command/done
 * record contains only structured metadata. Preview bytes are read separately by the Client
 * through workspaceFiles.readBytes. Never called from a timer: DSH writes command/run + command/done
 * to the session log per accepted command.
 */
export async function handlePanelCommand(runtime, rawInput, options = {}) {
  const reply = async (value) => ({ kind: 'success', text: JSON.stringify(value) });
  let req;
  try {
    const text = typeof rawInput === 'string' ? rawInput.trim() : '';
    req = text ? JSON.parse(text) : { op: 'snapshot' };
  } catch {
    return reply({ ok: false, code: 'PANEL_BAD_REQUEST', message: 'lightcraft-panel: rawInput 必须是 JSON。' });
  }
  if (!req || typeof req !== 'object' || Array.isArray(req)) {
    return reply({ ok: false, code: 'PANEL_BAD_REQUEST', message: 'lightcraft-panel: request 必须是对象。' });
  }
  try {
    if (req.op === 'snapshot') {
      const snapshot = await buildPanelSnapshot(runtime, options);
      return reply({ ok: true, snapshot });
    }
    if (req.op === 'act') {
      const result = await runPanelAction(runtime, req, options);
      return reply(result);
    }
    return reply({ ok: false, code: 'PANEL_BAD_REQUEST', message: 'lightcraft-panel: op 必须是 snapshot 或 act。' });
  } catch (error) {
    return reply({ ok: false, code: 'PANEL_BAD_REQUEST', message: String(error?.message ?? error) });
  }
}

export function createPanelCommand(runtime) {
  return {
    name: 'lightcraft-panel',
    description: 'LightCraft 调色面板的数据接口（仅 Client 面板使用；每次调用会记入会话命令记录，结果不含预览图片字节）',
    input: { hint: '{"op":"snapshot"} 或 {"op":"act",…}' },
    recordInput: false,
    handler: ({ rawInput, agent }) => handlePanelCommand(runtime, rawInput, { sessionId: agent?.session?.id ?? null }),
  };
}
