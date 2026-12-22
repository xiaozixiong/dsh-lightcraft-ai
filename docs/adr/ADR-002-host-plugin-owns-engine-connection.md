# ADR-002: One DSH Host plugin owns the engine connection and the grading kernel

- Status: Accepted (2026-12-22)

## Context

DSH can connect to an MCP server with a configuration-only bundle (`@deepseek-ai/dsh-mcp-client`), which is enough for a smoke test. But raw engine tools accept arbitrary parameters (the engine silently clamps out-of-range values), do not compute appearance metrics, do not track revisions or baselines, do not confine output paths, and cannot persist reproducible recipes. Handing those responsibilities to the LLM is unsafe and non-deterministic.

## Decision

Ship one Host-only DSH bundle, `dsh-lightcraft-ai`:

- `index.js` exports `inject = ['tools']` and `apply(ctx, config)`; it constructs a `GradingRuntime`, registers plain ToolDefinitions via `ctx.tools.register`, and closes the child process on dispose. No runtime npm dependencies and no imports from DSH internals.
- `src/core/` is a deterministic, pure kernel: canonical hashing/revision, metrics derivation, target validation/evaluation, edit-plan validation, recipe diff/validation.
- `src/engine/` is the only owner of one `lightcraft-cli mcp` child process (stdio JSON-RPC, lazy start, version handshake, structured tool-value parsing).
- `src/host/tools.js` exposes 14 guarded `grade_*` tools. Every mutation requires `expectedRevision`, checks single selection and active photo, groups edits in one interaction, reads back and verifies, and restores on verification failure.
- `src/runtime.js` resolves the CLI, owns the writable data root (`exports/`, `recipes/`, `previews/`, `logs/`, `tmp/`) and per-photo session memory.
- `.dsh/skills/lightcraft-grading/SKILL.md` is the procedural playbook for the agent.

The raw configuration-only MCP bundle is not part of the product; users who want raw access can mount it themselves for diagnostics.

## Consequences

- A single owner avoids two clients competing for a library lock or selection.
- The plugin is testable outside DSH with a tiny harness that calls the same ToolDefinitions (`test/helpers/tool-harness.mjs`).
- Client UI panel, VLM review, reference-image statistics, batch tools and an automatic numeric solver remain future work and must go through the same kernel guards.
