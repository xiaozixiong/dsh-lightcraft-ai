# Changelog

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
