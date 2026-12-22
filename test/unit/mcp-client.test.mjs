import test from 'node:test';
import assert from 'node:assert/strict';
import { LightcraftMcpClient } from '../../src/engine/mcp-client.js';
import { GradeError } from '../../src/core/errors.js';

/** Drive callTool with a canned tools/call result, without spawning the CLI. */
async function callWithResult(result) {
  const client = new LightcraftMcpClient({ cliPath: 'unused' });
  client.request = async () => result;
  return client.callTool('get_status');
}

test('a "not running" tool error is reported as ENGINE_NOT_RUNNING with a remediation', async () => {
  await assert.rejects(
    callWithResult({ isError: true, content: [{ type: 'text', text: "LightCraft isn't running: open it, then try again." }] }),
    (error) => error instanceof GradeError && error.code === 'ENGINE_NOT_RUNNING' && /Open LightCraft/.test(error.remediation),
  );
});

test('other tool errors keep the generic ENGINE_TOOL_ERROR code', async () => {
  await assert.rejects(
    callWithResult({ isError: true, content: [{ type: 'text', text: 'unknown command: photo.nope' }] }),
    (error) => error.code === 'ENGINE_TOOL_ERROR' && /unknown command/.test(error.message),
  );
});
