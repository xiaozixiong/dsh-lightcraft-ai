import fs from 'node:fs';
import path from 'node:path';
import { GradingRuntime } from '../../src/runtime.js';
import { createTools } from '../../src/host/tools.js';

/** Local harness that exercises the same ToolDefinitions the DSH Host plugin registers. */
export function createHarness({ config = {}, dataRoot } = {}) {
  const root = dataRoot || path.join(process.cwd(), '.test-data', 'harness');
  const runtime = new GradingRuntime({ mode: 'headless', demo: true, dataRoot: root, engineVersion: '0.23.0', ...config });
  const tools = new Map(createTools(runtime).map((t) => [t.name, t]));
  const exec = { signal: new AbortController().signal };
  return {
    runtime,
    tools,
    root,
    call: (name, args = {}) => tools.get(name).execute(args, exec),
    async close() {
      await runtime.close();
      try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); } catch {}
    },
  };
}
