# Changelog

## 0.2.0 — 2026-12-22

- New `grade_preview` tool: renders the active photo as it looks now and, when a session baseline exists, temporarily applies that state to render a "before" image, then restores the current edits. The comparison leaves no entry in LightCraft's undo history and does not change the revision. Preview files are pruned to the newest 200.
- `grade_apply`, `grade_optimize` and `grade_look_apply` accept `preview: true` (and optional `previewLongEdge`) to return before/after preview paths in the same call.
- Optimizer response gains are now persisted per engine version in `<dataRoot>/calibration/<engineVersion>.json`. An entry is used to size the first step only after at least two consistent samples; unstable entries fall back to the default step. `grade_session_reset { calibration: true }` deletes the table.
- `evaluate` treats a gap smaller than 0.002 from a target range as met, so a precisely sized step no longer stops with "no applicable step" one quantisation level short of the target.
- When LightCraft is closed, tools now report `ENGINE_NOT_RUNNING` with a remediation instead of the generic `ENGINE_TOOL_ERROR`. Found during live acceptance.
- Live (open-window) mode verified against a real library: write, preview, conflict, multi-select, photo switch, UI undo and app closed all behave as designed. See `docs/LIVE-acceptance-2026-12-22.md`. New `scripts/live-acceptance.mjs` reproduces the seven scenarios.
- `npm test` now runs 27 tests (unit + real-engine integration).

## 0.1.0 — 2026-12-22

First public baseline (M0–M6): deterministic grading kernel, optimizer, reference/batch backend, aesthetic look library, release gate.

- DSH Host bundle `dsh-lightcraft-ai` with 22 guarded `grade_*` tools.
- Aesthetic look library: `resources/looks.json` (20 looks / 9 families, palettes + soft metric targets) and `resources/palettes.director-sample-30.json` (30 director 6-colour palettes / 10 schools, MIT sample). New tools: `grade_look_list`, `grade_look_get`, `grade_look_palette`, `grade_look_recommend`, `grade_look_apply`; scoring in `src/core/aesthetics.js`.
- Deterministic kernel: revision hashing, metrics from LightCraft waveform/vectorscope, target evaluation, edit validation, Recipe v1 save/get/apply, control diffs.
- Engine adapter owns one `lightcraft-cli mcp` child; supports headless demo/library, live open-window, connect; verifies engine version 0.23.0.
- `grade_optimize`: bounded deterministic numeric optimizer with online response-gain learning and best-state restore.
- `grade_reference_stats`: isolated headless reference measurement with suggested target.
- `grade_batch`: headless recipe batch with per-photo report (max 50 photos).
- Skill `lightcraft-grading` for agent procedure.
- Repo: MITNC-1.0 LICENSE (copyright cyberbear), NOTICE, third-party notices, CONTRIBUTING, SECURITY, ADRs, M0 verification record, recipe JSON Schema, metrics spec, CI workflow, fetch and RAW-acceptance scripts.
- M6 release: `docs/RELEASE-NOTES-v0.1.0.md`, `docs/RELEASE-CHECKLIST.md`, `docs/LICENSE-AUDIT.md`, `resources/SOURCES.md`, `npm run release:check`, annotated tag `v0.1.0`; repository published at https://github.com/xiaozixiong/dsh-lightcraft-ai (GitHub Actions CI green).
- Verified on Windows x64 with LightCraft v0.23.0 portable; `node --test` passes 18/18 (unit + real-engine integration).

### Known gaps

- Owner's own camera RAW not yet tested; a public CC0 Canon EOS 40D CR2 was accepted 2026-12-22 (see docs/RAW-acceptance-2026-12-22.md).
- Live open-window verified 2026-12-22 after enabling the AI-MCP flag and ArtCraft Launcher's MCP connections switch; needs that one-time setup.
- Client panel, optional VLM review, batch resume/idempotency, and automated per-camera calibration tables are not implemented.
