# Changelog

## 0.3.0 — 2026-12-23

**人像深度适配：** 新增 12 个人像工具（23 → 35 个）与 6 种人像专用 Look（20 → 26 种），新增 `resources/skin-tones.json` 肤色参考（Monk Skin Tone Scale，CC BY 4.0）。

- New `grade_skin_measure`: read-only preview-PNG sampling of forehead + both cheeks (from YuNet landmarks or a manual face rectangle) or explicit points; returns per-point RGB/luma/hue/chroma/valid/reason, aggregate median/spread and a 0-100 naturalness score with band + nearest reference swatch, or an explicit `unavailable` reason (overexposed, underexposed, clipped, insufficient points, no face). Optional `columns {left,right}` adds auxiliary waveform column-band stats. Never edits the photo.
- New `grade_face_detect` (YuNet with `apply:false`, results kept in session memory only), `grade_face_set` (manual rectangle, rect-estimated sample points), and `skinTone` soft targets in `grade_evaluate` / `grade_optimize` (luma / hue / chroma / minScore; unavailable readings never push exposure).
- New `protectSkin: true` on `grade_apply`, `grade_optimize` and `grade_look_apply`: re-samples skin after the edit and applies bounded `mixer.red.*` corrections to pull it back toward the pre-edit reading.
- New mask tools `grade_mask_add` / `grade_mask_adjust` / `grade_mask_list` / `grade_mask_delete`: radial (ellipse), linear, luminanceRange and colorRange masks; plugin-side range validation (unknown keys or out-of-range values rejected, not clamped); one undoable interaction per operation; masks round-trip through recipes. LightCraft v0.23.0 has no rectangle mask kind.
- New `grade_retouch_blemishes` (wraps `spot.findBlemishes` with add:false: report-only by default; `apply:true` adds all candidates as one undoable heal operation and returns each sourceOffset), `grade_retouch_spots` (add/update/delete; `move` is a delta; `points` is rejected on update because the engine ignores it), `grade_retouch_redeye` (explicit eyes or landmarks; delete by index).
- New `grade_portrait_workflow`: measure → skin-aware white balance → exposure/highlight/shadow (recover highlights first when overexposed; never brighten clipped skin) → mixer skin-tone correction → optional look with skin protection → optional texture softening → before/after preview + per-step readings and goal assessment. Each stage is a separate undoable interaction; no-face photos get generic-only steps and listed skip reasons.
- New `grade_portrait_export`: presets avatar 1:1 1024, social 4:5 1350, idphoto 5:7 1500, print6 3:2 1800; face-aware crop suggestion (face centre ≈ upper third, whole face inside) is returned but only exported with `confirm:true`; the crop is temporary (develop, history and revision unchanged); warns below 200 px face width and when LightCraft cannot upscale past the crop's native pixels.
- `grade_look_recommend` detects a face and returns `portrait:true` with "这张图是人像，推荐以下风格" plus portrait-friendly ranking and skin-fit notes; `grade_look_list`/`grade_look_get` expose `portraitFriendly`, `portraitNote`, `suitableSkin`; six new looks: 清透日常, 奶油肌, 冷白皮, 胶片人像, 低调硬光, 黑白人像 (last is monochrome).
- Fixes from measured data: skin-tone controls are the red mixer channels (orange mixer had no measurable effect); a positive `mixer.red.hue` delta lowers skin hue; `wb.tint` positive lowers green-magenta; no rectangle mask; linear mask feather is not stored; crop maps face coordinates but not free points; export longEdge does not upscale beyond crop pixels. `wb.tint` optimizer sign now uses the measured direction.
- Privacy: face detections, landmarks and skin readings live only in plugin session memory; never in recipes, exports or logs. No new runtime dependency (PNG decoding uses Node `zlib`).
- Tests: `npm test` now runs 43 tests; new unit tests cover PNG, skin sampler/scoring, face mapping/crop, mask validation, portrait helpers and skin targets; integration tests cover the real portrait workflow (skipped when research photos are absent).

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
