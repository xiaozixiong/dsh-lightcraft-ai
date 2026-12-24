# Changelog

## 0.4.4 — 2026-12-24

**CI 补丁：人像集成测试不再依赖本机 YuNet 模型。** v0.4.3 的单元测试（Windows + Ubuntu）与发布检查通过，但 `engine-contract` 在 GitHub runner 上失败：runner 未安装 YuNet 人脸模型，demo 无脸人像工作流返回 `faceStatus: 'model-missing'` 与「YuNet 人脸模型未安装」警告，而测试只接受本机有模型时的「未检测到人脸」。v0.4.3 标签与 Release 保留不动，本版只修测试断言并升版本号。

- `test/integration/portrait.test.mjs`: demo 无脸用例改为接受 `faceStatus` 为 `none-detected` 或 `model-missing`，警告接受「未检测到人脸」或「YuNet 人脸模型未安装」；其余跳过步骤断言不变。
- 版本号同步为 0.4.4：`package.json`、`src/runtime.js`（`PLUGIN_VERSION`）、`client.js` 头注释、`scripts/release-check.mjs`。
- `scripts/release-check.mjs`: 增加 v0.4.4 发布说明/README/CHANGELOG 检查与 portrait 测试双分支断言检查。
- 无运行时行为变化；v0.4.3 的预览传输隐私修复（快照 v2、`previews/` 文件引用、`workspaceFiles.readBytes` 读取、命令回复无 base64）与全量 CI 配置全部保留。
- Tests: 本机 `npm test` 63/63（50 单元 + 13 集成，串行）；`npm run release:check` 通过；GitHub Actions 结果见本次推送的 Actions 记录。

## 0.4.3 — 2026-12-24

**预览传输隐私修复与 CI 补齐（复盘 v0.1.0→v0.4.2 后的 P0/P1）。** 更正一处文档与实现不符：DSH 会把命令结果文本写入会话日志 `command/done`，而 v0.4.0–v0.4.2 的 `lightcraft-panel` 快照把预览图以 base64 data URL 放进结果，导致每次打开/刷新面板都把预览字节写进会话日志。

- `src/host/panel-service.js`: `PANEL_SCHEMA` 升到 `dsh-lightcraft.panel/v2`；`dataUrlFromFile` 换为 `previewRefFromFile`，快照 `preview.current` / `preview.baseline` 只返回 `<dataRoot>/previews/` 内的绝对文件路径（越出目录、非普通文件、空文件或超过 300 KB 一律丢弃并置 `preview.unavailable`；当前+基线总计 > 500 KB 时两者都置空并附 `preview-unavailable` warning）。命令回复不再含图片字节或 base64。
- `src/host/panel-bridge.js`: 注释与命令描述说明快照只含 `previews/` 文件引用，结果不含预览图片字节；`recordInput:false` 不变。
- `client.js`: 新增 `readPreviewBytes`，通过 `remote.workspaceFiles.readBytes(sessionId, path, {}, signal)` 读取预览字节并包成 `image/jpeg` 或 `image/png` Blob；`PreviewBlock` 在路径变化时读取并 `URL.createObjectURL`，切换/卸载/竞态时 `revokeObjectURL` 并中止请求；读取失败显示「预览读取失败 / Preview could not be read」占位（新增 `preview.readFailed` 中英词条）。`inject` 增加 `remote.workspaceFiles`。
- `package.json`: version 0.4.3；`dsh.client.inject` 增补 `@deepseek-ai/dsh-api-workspace-files`；`test` / `test:integration` 加 `--test-concurrency=1`（并行启动多个 LightCraft 进程时曾出现 `memory allocation ... failed`）。
- `src/runtime.js`: `PLUGIN_VERSION` → 0.4.3。
- `.github/workflows/ci.yml`: 单元 job 在 Windows + Ubuntu 上跑 `npm run test:unit`（50 个），新增 `node --check client.js` 与 `npm run release:check`；引擎契约 job 跑 `npm run test:integration`（8 个文件，真实 LightCraft v0.23.0）。
- `scripts/release-check.mjs`: 版本 0.4.3、`PLUGIN_VERSION === pkg.version`、`dsh-api-workspace-files` 注入、client 用 `readBytes` + object URL 且无 `data:image`、panel service 无 data URL 生成、README/CHANGELOG/发布说明更正、CI 全量覆盖等断言。
- Tests: `npm test` 63/63（50 单元 + 13 集成）。新增单元回归：快照只返回 `previews/` 内文件路径、越界路径被拒、`handlePanelCommand` 回复不含 `data:image`/`base64` 且为纯元数据；客户端 `readPreview` 的 JPEG/PNG MIME、参数透传、失败与空路径分支；集成测试改为断言 v2 schema 与预览文件路径，并断言 snapshot/act 命令回复均不含 `data:image`/`base64`。
- Docs: README 更正「预览不落盘到会话日志」的错误表述并说明 v0.4.0–v0.4.2 的历史日志不会被自动清理；`docs/RELEASE-NOTES-v0.4.0.md` 加「后续更正（v0.4.3）」；新增 `docs/RELEASE-NOTES-v0.4.3.md`。

## 0.4.2 — 2026-12-24

**界面排版与样式优化（界面太简陋的反馈）。**

- `client.js` visual-system rework for both the full-page and right-sidebar panels: 22px title + subtitle, colour-coded status badge, photo/revision pills, section headings with an accent bar, 12px-radius cards, 19px metric values, segmented current/baseline control, callout state banner, larger rounded buttons with transitions.
- Wide-screen container query: `.lcai-panel` at ≥760px turns `.lcai-layout` into two columns (main: preview → metrics → evaluation; side: diff → history → candidate → actions); narrow right tab falls back to the same original single-column order.
- `evaluation.empty` now tells the user to run grade_evaluate; new `main.kicker` zh/en copy; no host tool/protocol/data change.
- Tests: npm test 62/62 (client source assertions include the new layout classes).

## 0.4.1 — 2026-12-24

**左侧栏直达入口（用户反馈：入口太隐蔽）。** 图形面板在左侧导航栏新增「LightCraft 调色」入口，与「赛博朋克」等全局面板并列。

- `client.js`: register a `sidebar.panellist` entry (`id: lightcraft-grading`, `order: 30`, locale label) with the matching `main` keyed-slot full page (`MainPanelPage`) — the same pattern as other global panels. Clicking opens the same preview → metrics → evaluation → diff → history → candidate → actions view as the right-sidebar tab; writing still only the two confirmed rollback buttons sharing `rollbackTo` + `expectedRevision`.
- The global page remembers the last on-screen session (subscribes to `ctx.sidebarRight.mounted`; only non-empty values update) because the root-scoped main slot has no session binding or `useProjection`; it loads via the existing `lightcraft-panel` snapshot command on mount and on Refresh (no polling). With no session it shows a short hint and a 返回对话 button (`ctx.layout.selectPanel(null)`).
- `package.json`: `dsh.client.inject` adds `@deepseek-ai/dsh-client-ui-layout`; version 0.4.1. `PLUGIN_VERSION` 0.4.1.
- Tests: `npm test` runs 62 tests (62/62 passing) — the client smoke test adds the sidebar.panellist/main id match, on-screen session memory, back-to-conversation and no-session empty state.
- README/RELEASE-NOTES-v0.4.1.md updated; `scripts/release-check.mjs` version → 0.4.1 and checks the new entry.

## 0.4.0 — 2026-12-23

**图形面板与 AI 看图评审：** 新增 DSH Web Client 原生图形面板（右侧边栏 tab + 会话面板入口）与第 36 个工具 `grade_ai_review`（默认关闭）。旧工具、Look 库与许可不变；无新增 npm 依赖。

- New DSH Web Client plugin (`client.js`, `dsh.client` manifest with `./client` export, web platform and non-empty inject list): registers the right-sidebar tab kind `lightcraft-grading-panel` (`keepMounted`, guide entry) and the `conversation.session.panel.section` entry. All copy goes through `ctx.locale` with `zh` + `en` dictionaries; only `--dsw-alias-*` color tokens; buttons use `aria-label`/`aria-pressed`/`aria-busy`, `role=status`, visible focus, and never rely on color alone.
- Panel layout is fixed in order preview → metrics → latest evaluation → control diff → history → best candidate → actions. Current/baseline preview switch; explicit `—` / empty-state copy; no sliders, text inputs or path editors.
- Read path: `useProjection('lightcraftGradingPanel')` (Session Projection folding committed `grade_*` tool results; no polling). First open and the Refresh button send one `lightcraft-panel {op:'snapshot'}` command; the entry section reads projection only. New command `lightcraft-panel` is registered by the Host with `recordInput:false`; each user refresh/rollback still adds `command/run` + `command/done` to the DSH session log by design.
- Write path: only two rollback buttons (baseline / best candidate) behind a confirmation that states the previous state stays in LightCraft history. They call the same `rollbackTo` core as `grade_rollback` with `expectedRevision`; `REVISION_CONFLICT` sets a sticky banner and replaces the view with the returned fresh snapshot without retrying. Unknown actions return `PANEL_ACTION_UNKNOWN`; bad JSON returns `PANEL_BAD_REQUEST`; missing command remote/value shows the “panel interface unavailable, reload/upgrade” message.
- `src/host/panel-service.js`: `buildPanelSnapshot` (read-only; status/measure/ensurePhoto/renderPreview/catalog only), `rollbackTo`, `runPanelAction`, `summarizeMetrics` (skin aggregate only), `deltaMetrics`, `diffDevelop` (labels from cached `grade_catalog`), `compactEvaluation`, `toPanelWire`; 500 ms in-memory snapshot cache keyed by session/photo/revision/activity counters; preview edge from `panel.previewLongEdge` (default 512, clamp 128–1024); per-preview data URL ≤300 KB and total ≤500 KB, otherwise `preview.unavailable` + warning; Chinese user-facing messages for `ENGINE_UNREACHABLE`, `NO_PHOTO`, `REVISION_CONFLICT`, `NO_SESSION_BASELINE`, `NO_SESSION_BEST`, `PANEL_ACTION_UNKNOWN`, `TYPE_INVALID`.
- `src/host/panel-projection.js`: Session Projection `lightcraftGradingPanel` (stateVersion 2; plain `parse()` schemas, no new dependency) folds `tool/call` + `tool/result` deterministically using `event.time`; pending-call map bounded to 64 and excluded from the client wire view; client view `panelWireView` is a whitelisted PanelWire shape with no preview data URLs, face landmarks, points or rectangles; skin carries only `status/score/band/bandLabel`. Photo switches reset derived state; `grade_session_reset` clears the folded baseline, evaluation, diff, history and candidate (current metrics are kept).
- `src/runtime.js`: per-photo `activity` ring (20) and `lastEvaluation` memory; `config.panel = {previewLongEdge:512}`, `config.review = {enabled:false, previewLongEdge:768, maxPerSession:3, ttlMinutes:10}`. Write-tool logs now carry `label` and `revisionBefore` where missing (`grade_apply`, `grade_auto`, `grade_recipe_apply`, optimize/look apply) so runtime activity records every successful write. `grade_session_reset` clears panel/review memory with the session.
- New tool `grade_ai_review` (`src/core/review.js` + handler): actions `start` / `submit` / `get` / `list` / `cancel`. Strict review schema v1 (exactly six top-level keys; unknown fields rejected with field path; limits summary ≤300, strengths ≤3×120, issues ≤5×200, suggestions ≤4×200; confidence 0..1 rounded to 2 decimals; zero-width characters stripped; text is plain data). `start` is gated by `review.enabled` before touching the engine (`REVIEW_DISABLED` with remediation), builds a ≤768-edge JPEG preview from the existing preview pipeline, returns reviewId `rv-<12hex>`, images, compact metrics, fixed 5-question rubric, 3 forbidden rules, verdict meanings, response shape, budget and privacy notice; it never edits the photo. `submit` validates and stores in session memory only, rejects duplicate submit (`REVIEW_ALREADY_SUBMITTED`), rejects changed revision (`REVIEW_STALE`), and never calls `applyEdits`. Budget default 3 starts per photo session (failed submit not deducted), one active review at a time (`REVIEW_ACTIVE_EXISTS`), cancel frees a slot, awaiting reviews expire lazily after TTL. Logs record only reviewId/revision/verdict/confidence/counts, never note/summary text.
- Privacy: panel projection/snapshot never include preview data URLs in the wire view, face rects, landmarks or per-point skin readings; review packet has no original/EXIF/face/landmark/raw skin points/paths/catalog and logs no review text. AI review stays off by default; README states prominently that when enabled and called the preview is sent to the current DSH model route with the conversation. **Correction (v0.4.3):** the snapshot's preview data URLs were returned in the `lightcraft-panel` command result, which DSH writes into `command/done` in the session log; v0.4.3 replaces them with `previews/` file references and reads bytes via `workspaceFiles.readBytes`. Old session logs still contain those historical entries.
- Fixes: `mcp-client.close()` now awaits actual child exit (kill fallback + hard cap) so integration tests no longer hit EPERM on cleanup; `grade_ai_review` no longer initializes the engine when disabled; preview pruning after review preview renders.
- Tests: `npm test` now runs 61 tests (61/61 passing): new unit tests for review schema/rubric/log counts, for panel metrics/diff/projection fold (determinism, bounds, privacy, reset)/snapshot/pure action bridge, and a `client.js` offline smoke test (module loader, slot/locale registration with zh+en dictionaries, dispose lifecycle, command bridge); new integration tests on real engine for default-disabled review, start→submit→get/list→stale→budget→cancel, and panel snapshot following measure → apply → rollback baseline → conflict → missing best. README rewritten for v0.4.0, `docs/RELEASE-NOTES-v0.4.0.md` added, `scripts/release-check.mjs` updated for version 0.4.0, 36 tools, client manifest, review default-off and docs.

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
