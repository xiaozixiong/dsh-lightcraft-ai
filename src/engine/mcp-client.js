import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { GradeError } from '../core/errors.js';

/**
 * Minimal MCP (JSON-RPC 2.0 over stdio, newline-delimited) client for `lightcraft-cli mcp`.
 * Owns one child process; lazily starts and re-initializes after an unexpected exit.
 */
export class LightcraftMcpClient {
  constructor({ cliPath, args = [], env = {}, cwd, defaultTimeoutMs = 180000, clientName = 'dsh-lightcraft-ai', clientVersion = '0.1.0', logger = null }) {
    this.cliPath = cliPath;
    this.args = args;
    this.env = env;
    this.cwd = cwd;
    this.defaultTimeoutMs = defaultTimeoutMs;
    this.clientName = clientName;
    this.clientVersion = clientVersion;
    this.logger = logger;
    this.child = null;
    this.rl = null;
    this.pending = new Map();
    this.nextId = 1;
    this.ready = null;
    this.serverInfo = null;
    this.stderrTail = '';
    this.closed = false;
  }

  async ensureReady() {
    if (this.ready) return this.ready;
    this.ready = this.#start().catch((error) => {
      this.ready = null;
      this.#kill('startup failed');
      throw error;
    });
    return this.ready;
  }

  async #start() {
    if (this.closed) throw new GradeError('ENGINE_UNREACHABLE', 'engine client was closed');
    const child = spawn(this.cliPath, this.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, ...this.env },
      cwd: this.cwd,
    });
    this.child = child;
    this.stderrTail = '';
    child.stderr.on('data', (chunk) => {
      this.stderrTail = (this.stderrTail + chunk.toString()).slice(-6000);
    });
    child.on('error', (error) => {
      this.#failAll(new GradeError('ENGINE_UNREACHABLE', `could not start LightCraft CLI: ${error.message}`, { remediation: 'Check lightcraftCliPath and that LightCraft v0.23.0 is installed.' }));
    });
    child.on('exit', (code, signal) => {
      const detail = this.stderrTail ? ` stderr: ${this.stderrTail.slice(-800)}` : '';
      this.#failAll(new GradeError('ENGINE_UNREACHABLE', `LightCraft MCP process exited (code=${code ?? 'null'}, signal=${signal ?? 'null'}).${detail}`, { remediation: 'Check that LightCraft is installed and that the selected mode is available.' }));
      if (this.child === child) { this.child = null; this.ready = null; }
    });
    this.rl = readline.createInterface({ input: child.stdout });
    this.rl.on('line', (line) => this.#onLine(line));

    const init = await this.#request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: this.clientName, version: this.clientVersion },
    }, { timeoutMs: 30000 });
    this.serverInfo = init?.serverInfo ?? null;
    this.#notify('notifications/initialized', {});
    return this.serverInfo;
  }

  #onLine(line) {
    if (!line || !line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.id !== undefined && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (p.signal && p.onAbort) p.signal.removeEventListener('abort', p.onAbort);
      if (msg.error) p.reject(new GradeError('ENGINE_RPC_ERROR', `MCP error ${msg.error.code ?? ''}: ${msg.error.message ?? 'unknown error'}`));
      else p.resolve(msg.result);
    }
    // Notifications (tools/list_changed etc.) are ignored: this client calls tools by name only.
  }

  #failAll(error) {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      if (p.signal && p.onAbort) p.signal.removeEventListener('abort', p.onAbort);
      p.reject(error);
    }
    this.pending.clear();
  }

  #notify(method, params) {
    if (!this.child || !this.child.stdin.writable) return;
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  #request(method, params, { timeoutMs, signal, allowBeforeReady = false } = {}) {
    return new Promise((resolve, reject) => {
      if (!this.child || !this.child.stdin.writable) {
        reject(new GradeError('ENGINE_UNREACHABLE', 'LightCraft MCP process is not running'));
        return;
      }
      if (signal?.aborted) {
        reject(new GradeError('ABORTED', 'operation cancelled'));
        return;
      }
      const id = this.nextId++;
      const timeout = timeoutMs ?? this.defaultTimeoutMs;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);
        reject(new GradeError('ENGINE_TIMEOUT', `LightCraft MCP request "${method}" timed out after ${timeout} ms`, {
          remediation: 'Check that the LightCraft window is visible (not minimized/occluded) and responsive, then re-read state before retrying any write.',
        }));
      }, timeout);
      const onAbort = signal ? () => {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new GradeError('ABORTED', 'operation cancelled'));
      } : null;
      if (signal && onAbort) signal.addEventListener('abort', onAbort, { once: true });
      this.pending.set(id, { resolve, reject, timer, signal, onAbort });
      try {
        this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new GradeError('ENGINE_UNREACHABLE', `failed to write to LightCraft MCP: ${error.message}`));
      }
    });
  }

  async request(method, params, opts = {}) {
    await this.ensureReady();
    return this.#request(method, params, opts);
  }

  /**
   * Call one MCP tool. Returns { value, content }. Throws GradeError for transport/protocol/tool errors.
   */
  async callTool(name, args = {}, { timeoutMs, signal } = {}) {
    const result = await this.request('tools/call', { name, arguments: args }, { timeoutMs, signal });
    const content = Array.isArray(result?.content) ? result.content : [];
    const textParts = content.filter((c) => c && c.type === 'text' && typeof c.text === 'string').map((c) => c.text);
    const textJoined = textParts.join('\n');
    let value;
    if (result && result.structuredContent !== undefined) {
      value = result.structuredContent;
    } else if (textParts.length) {
      try { value = JSON.parse(textJoined); } catch { value = textJoined; }
    } else if (content.some((c) => c && c.type === 'image')) {
      value = { image: true };
    } else {
      value = null;
    }
    if (result && result.isError) {
      if (/isn't running|not running|no (open )?window/i.test(textJoined)) {
        throw new GradeError('ENGINE_NOT_RUNNING', 'LightCraft is not running', {
          remediation: 'Open LightCraft and the library you want to grade, then call grade_status again.',
          details: { tool: name, engineMessage: textJoined.slice(0, 300) },
        });
      }
      throw new GradeError('ENGINE_TOOL_ERROR', textJoined || `LightCraft tool ${name} failed`, { details: { tool: name } });
    }
    return { value, content };
  }

  #kill(reason) {
    const child = this.child;
    this.child = null;
    this.ready = null;
    if (this.rl) { try { this.rl.close(); } catch {} this.rl = null; }
    if (child) {
      try { child.stdin.end(); } catch {}
      try { child.kill(); } catch {}
    }
    this.#failAll(new GradeError('ENGINE_UNREACHABLE', `LightCraft MCP connection closed (${reason})`));
  }

  async close() {
    this.closed = true;
    const child = this.child;
    this.ready = null;
    this.child = null;
    if (this.rl) { try { this.rl.close(); } catch {} this.rl = null; }
    this.#failAll(new GradeError('ENGINE_UNREACHABLE', 'LightCraft MCP connection closed'));
    if (!child) return;
    try { child.stdin.end(); } catch {}
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise((resolve) => {
      let done = false;
      const finish = () => { if (done) return; done = true; clearTimeout(killTimer); clearTimeout(capTimer); resolve(); };
      const killTimer = setTimeout(() => { try { child.kill(); } catch {} }, 1500);
      const capTimer = setTimeout(finish, 6000);
      if (killTimer.unref) killTimer.unref();
      if (capTimer.unref) capTimer.unref();
      child.once('exit', finish);
    });
  }
}
