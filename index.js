import { GradingRuntime } from './src/runtime.js';
import { createTools } from './src/host/tools.js';
import { createPanelProjectionDefinition } from './src/host/panel-projection.js';
import { createPanelCommand } from './src/host/panel-bridge.js';

export const name = 'dsh-lightcraft-ai';
export const inject = ['tools'];

/**
 * DSH Host plugin entry: registers guarded grade_* tools backed by LightCraft's MCP server,
 * plus the optional Session Projection and lightcraft-panel command that serve the 0.4.x UI panel.
 */
export function apply(ctx, config = {}) {
  const runtime = new GradingRuntime(config);
  const disposers = [];
  for (const def of createTools(runtime)) {
    const dispose = ctx.tools.register(def);
    if (typeof dispose === 'function') disposers.push(dispose);
  }

  // The Web Client panel is optional: profiles without sessionProjections/commands keep all tools.
  if (typeof ctx.inject === 'function') {
    try {
      ctx.inject(['sessionProjections'], (sc) => {
        let handle = null;
        let stopped = false;
        const ready = Promise.resolve(sc.sessionProjections.register(createPanelProjectionDefinition()))
          .then((h) => { if (stopped) { try { h?.dispose?.(); } catch {} return; } handle = h; })
          .catch((error) => runtime.log({ tool: 'panel-projection', ok: false, message: String(error?.message ?? error) }));
        const dispose = () => { stopped = true; try { handle?.dispose?.(); } catch {} };
        if (typeof sc.effect === 'function') sc.effect(() => dispose);
        else if (typeof sc.on === 'function') sc.on('dispose', dispose);
        void ready;
      });
      ctx.inject(['commands'], (sc) => {
        if (typeof sc.effect === 'function') sc.effect(() => sc.commands.register(createPanelCommand(runtime)));
        else if (typeof sc.commands?.register === 'function') sc.commands.register(createPanelCommand(runtime));
      });
    } catch (error) {
      runtime.log({ tool: 'panel-services', ok: false, message: String(error?.message ?? error) });
    }
  }

  const cleanup = () => {
    try { runtime.close(); } catch {}
  };
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => cleanup);
  } else if (typeof ctx.on === 'function') {
    ctx.on('dispose', cleanup);
  }
  return () => {
    for (const dispose of disposers) { try { dispose(); } catch {} }
    cleanup();
  };
}

export default { name, inject, apply };
