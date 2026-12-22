import { GradingRuntime } from './src/runtime.js';
import { createTools } from './src/host/tools.js';

export const name = 'dsh-lightcraft-ai';
export const inject = ['tools'];

/**
 * DSH Host plugin entry: registers guarded grade_* tools backed by LightCraft's MCP server.
 */
export function apply(ctx, config = {}) {
  const runtime = new GradingRuntime(config);
  const disposers = [];
  for (const def of createTools(runtime)) {
    const dispose = ctx.tools.register(def);
    if (typeof dispose === 'function') disposers.push(dispose);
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
