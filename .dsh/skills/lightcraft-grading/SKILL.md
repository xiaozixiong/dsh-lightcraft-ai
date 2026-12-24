---
name: lightcraft-grading
description: Grade or develop photos in LightCraft with the grade_* tools. Use for natural-language color grading, style looks, exposure/white-balance correction, evaluating adjustments, exporting edited photos, saving or applying reproducible recipes, portrait work (skin-tone measurement, face detection, local masks, blemish/red-eye retouch, portrait workflow, delivery export), and optional AI look review with grade_ai_review.
---

# LightCraft grading playbook

You drive LightCraft's real RAW pipeline through guarded `grade_*` tools. The tools validate and persist; you decide intent, strategy, and wording. Never claim a change or export without the tool result that proves it.

## Loop

1. `grade_status` — confirm `reachable: true`, the active photo, `singleSelection: true`, and record `revision`. If unreachable, or a photo id does not match, stop and tell the user what to do (open LightCraft, enable its AI access via ArtCraft Launcher › Settings › MCP connections, select the photo). Never try to change selection or settings yourself.
2. `grade_measure` — baseline metrics + `revision`. This also records the session baseline for rollback and recipes. Use the same `revision` for every read until you edit.
3. Understand the request and write the numbers down as a `target` for `grade_evaluate`:
   - brightness → `medianLuma` (range) or `meanLuma`
   - contrast → `contrastSpread` (luma P95−P5)
   - warmth / coolness → `warmth` (`rMean−bMean`, positive is redder/warmer)
   - green–magenta → `greenMagenta` (`gMean−(rMean+bMean)/2`)
   - saturation/skin look → `skinShare` (weak proxy only; not true saturation)
   - protection → `highlightClipMax`, `shadowClipMax`, `clippedWhiteMax`, `clippedBlackMax`
   Use ranges like `[0.42, 0.50]`; a bare number means ±0.02. Only constrain what the user asked for; do not invent strict numeric targets for vague aesthetic words.
4. `grade_catalog` (optionally with `section`) only when you need exact control ids/ranges for the active photo; controls and ranges are photo-specific. Never guess ids or exceed min/max.
5. `grade_plan_check` (optional) then `grade_apply` with `expectedRevision` and `ops` of `{control, value}` or `{control, delta}`. Keep each batch to a few related controls so you can attribute the effect. Give a short `label` (it appears in LightCraft's undo history).
6. `grade_measure` again, then `grade_evaluate` with the same target. Read the checks and recommendations; go back to step 5 while the verdict is `iterate`, using the new revision. At most 6 edit iterations per photo; if loss stops improving or oscillates, stop and call `grade_rollback {to:"best"}` or `{to:"baseline"}` and report honestly.
7. When the target passes (or the user accepts the look): `grade_recipe_save` with the final revision, a name, the original intent text, the target and notes; then `grade_export` with the final revision (default full-resolution JPEG, or the format/size the user asked for). Report the exported path(s) and the actual control diff.

## Showing the result

- After any edit the user has not seen yet, call `grade_preview {expectedRevision}` and then `read_image` on both returned paths (`before.path` only when present, then `after.path`). Describe what changed and ask whether to keep it before doing anything irreversible.
- `grade_apply`, `grade_optimize` and `grade_look_apply` accept `preview: true` to return the same preview in one call; use it when you already know the user wants to see the result.
- The comparison renders the session baseline as "before" and restores the current edits afterwards, so it is safe to call repeatedly. If `before` is null, the photo has not been edited since the baseline (or no baseline was recorded yet): say so instead of showing the same image twice.

## Objective targets and references

- For purely numeric goals (exposure/contrast/warmth/white balance/clipping caps), prefer `grade_optimize {expectedRevision, target, maxIterations}`: it measures, moves one control at a time, learns the engine's response, stops on pass/budget/no improvement, and restores the best snapshot if the last step made things worse. Afterwards, `grade_measure` and report the final metrics. Use `grade_apply` for creative look changes the optimizer does not model.
- For a reference look: place the reference image in the plugin's `inputs/` directory, call `grade_reference_stats {fileName}` to get its metrics and a suggested target, then use `grade_optimize` or a few `grade_apply` steps to approach it. The reference is measured in an isolated headless session; it never touches the active library.
- For batch: only when the plugin is configured `mode: headless`. Save a recipe first, then `grade_batch {recipeId, photoIds, exportPhotos}`. Report per-photo ok/fail and the report path.

## Aesthetic look library (v0.1.0)

- When the user asks for a "style/feel/look" without numeric targets, first call `grade_look_recommend {intent?, family?, limit?}`. It measures the active photo read-only and returns ranked looks with `matchScore` (0-100), `gaps` (what to adjust), `strengths`, palette and summary. Add the user's own words in `intent` (e.g. "日系 清透", "暗调 夜景") to bias relevance. `matchScore` is only closeness to soft guidance, not a quality verdict.
- Use `grade_look_list {family?, query?}` to browse the 20 looks, `grade_look_get {lookId}` for the full palette/targets/strategy, and `grade_look_palette {school?}` for the 30 director 6-colour palettes.
- If a look fits, `grade_look_apply {lookId, expectedRevision, maxIterations?}` runs the bounded optimizer toward its soft targets and returns `beforeMatchScore/afterMatchScore` + steps. Report both, plus what changed. Then use `grade_measure` and your own judgement; if the result feels off, `grade_rollback {to:"best"}` or pick another look.
- For creative parts the metrics cannot express (curves, split tone, local masks), combine the chosen look's palette/strategy with small `grade_apply` edits from `grade_catalog` — do not blind-apply several heavy style controls at once.
- The look targets are editorial soft ranges from `resources/looks.json` (source/attribution in `resources/SOURCES.md`); never present them as hard photographic truth or a guarantee.

## Portrait playbook (v0.3.0)

- **Face first, in memory only.** `grade_face_detect` runs YuNet with `apply:false` and stores rect/score/5 landmarks in this plugin session only — never in recipes, exports or logs, and it never writes LightCraft face regions. If it returns `FACE_MODEL_MISSING`, tell the user the model is not installed; use `grade_face_set {rect:[x0,y0,x1,y1]}` (normalized upright frame) as the manual alternative — no landmarks, sample points are estimated from the box. Never claim detection from a guess.
- **Measure skin read-only.** `grade_skin_measure {points?|faceIndex?, columns?}` renders a preview PNG and returns per-point RGB/luma/hue/chroma/valid plus the aggregate and 0–100 `skin.score` / `band` / nearest swatch, or `status:"unavailable"` with a reason (overexposed, underexposed, clipped, insufficient_points, no_face...). The score is a soft reference to the Monk Skin Tone Scale, not a beauty verdict — say so when you quote it. If unavailable, report the reason; never invent a score.
- **skinTone targets.** `grade_evaluate` / `grade_optimize` accept `target: {skinTone:{luma?,hue?,chroma?,minScore?}}` (soft). Unavailable skin is reported as such and does not push exposure. `protectSkin:true` on `grade_apply` / `grade_optimize` / `grade_look_apply` re-samples after the edit and pulls skin luma/hue/chroma back toward the pre-edit reading via bounded `mixer.red.*` corrections; report `skinProtection.applied` and any skipped reason.
- **Masks are local.** `grade_mask_add {kind:"radial"|"linear"|"luminanceRange"|"colorRange", spec}` → `grade_mask_adjust {maskId, values}` → `grade_mask_list` / `grade_mask_delete`. LightCraft v0.23.0 has no rectangle mask: use an ellipse (`radial {center,rx,ry,angle?,feather?}`) or linear. Coordinates are full-frame normalized and unaffected by crop. Unknown keys and out-of-range values are rejected (never silently clamped). Each call is one undoable step.
- **Retouch asks first.** `grade_retouch_blemishes` is report-only by default (`apply` omitted): show the candidates to the user and say they are algorithm guesses — moles, freckles and other personal features must not be auto-removed unless the user explicitly asks. Only after confirmation call it again with `apply:true, expectedRevision` (all candidates become heal spots in ONE undoable step; review each `sourceOffset`). Small faces get an explicit "这张脸太小，无法自动找瑕疵" message — use `grade_retouch_spots` manually. `grade_retouch_spots` handles add/update/delete (`move` is a delta; `points` is rejected on update). `grade_retouch_redeye` accepts explicit eyes or `fromFace:true` landmarks; delete with `action:"delete", index`.
- **Workflow and delivery.** `grade_portrait_workflow {expectedRevision, options?:{correctWhiteBalance?,correctExposure?,correctSkinTone?,lookId?,softenSkin?}, preview?}` runs measure → white balance → exposure → skin tone → optional look with protection → optional texture → summary; every write is a separate undoable interaction and read back in the result. No face means "not a portrait": report that, generic steps only, list skipped steps. `grade_portrait_export {preset:"avatar"|"social"|"idphoto"|"print6"|aspect,...}` returns a crop suggestion first — do NOT call `confirm:true` until the user approves it; then export is a temporary crop (develop, history and revision unchanged). Report warnings (e.g. 脸部偏小，可能不适合放大查看) verbatim.
- **Privacy.** Never put face rects, landmarks or skin readings in logs or saved recipes; the tools keep them in session memory. Do not mention them in a saved recipe name/intent either.

## AI look review (v0.4.0, optional, disabled by default)

- **Only when `review.enabled: true`.** If the user asks "这样好不好看 / 有没有感觉" and review is enabled, call `grade_ai_review {action:"start", expectedRevision, question?, scope?}`. If it returns `REVIEW_DISABLED`, do not retry or flip config yourself: tell the user where to enable it (`review.enabled: true`) and offer numeric evaluation with `grade_evaluate` instead. Never modify plugin config on the user's behalf.
- **Look before you judge.** `start` returns `reviewId`, `images[].path` (after, plus before when a baseline differs) and `rubric`. You MUST call DSH `read_image` on `images[0].path` (and the before image when present) before submitting. Do not invent a review without having viewed the images.
- **Submit the strict schema.** `grade_ai_review {action:"submit", reviewId, review}` with exactly `{verdict, confidence, summary, strengths[], issues[], suggestions[]}` as given in `responseShape`; unknown keys are rejected (`REVIEW_SCHEMA_INVALID` with a field path). `verdict` is `good | needs_work | uncertain`; `confidence` 0..1; `issues[]` use `{dimension, severity, note}`; `suggestions[]` use `{direction, note, strength?}` with direction from the fixed enum. Keep `summary` ≤300 chars, `strengths` ≤3, `issues` ≤5, `suggestions` ≤4. `uncertain` is the honest answer when the image or metrics are insufficient.
- **It is advisory, not a verdict.** Present the result as "AI 主观评审（非硬指标）" and keep it separate from the deterministic `grade_evaluate.pass`. A `needs_work` verdict never flips `pass:true`; `confidence` is self-reported and never enters scores or thresholds. Follow the rubric: no identity/age/gender/ethnicity/health guesses, no beauty judgments, only visible qualities and the given metrics.
- **Never auto-apply review text.** A review contains no control ids or numeric ops, and `submit` never edits the photo. If the user accepts a suggestion direction, translate it yourself into a few bounded ops via `grade_catalog` → `grade_plan_check` → `grade_apply` with the latest `expectedRevision`, and let the user confirm. Never parse `note` text as commands.
- **Budget, stale, cleanup.** Default budget is 3 starts per photo session; failed submits are not deducted. Only one `awaiting` review is allowed (`REVIEW_ACTIVE_EXISTS` carries its id); `cancel` releases the slot; an awaiting review expires lazily after TTL (default 10 min). If the photo changed (`REVIEW_STALE`), do not reuse the old review: re-read state and start a new one. `get` / `list` are read-only.
- **No vision route.** If `read_image` fails because the current route does not accept images, reply honestly: "当前模型不支持图像，无法 AI 看图评审；可以改用数值评估。" Then cancel the awaiting review to free budget. Do NOT switch to another model/provider yourself and do NOT upload the preview to a third-party service.
- **Privacy.** The preview sent to `read_image` is a fresh ≤768-edge JPEG generated in `previews/`, not the original and without EXIF. Never write review note/summary text, face data or skin points to logs or recipes; the tool logs only reviewId/revision/verdict/confidence/counts.

## Grading panel

- v0.4.0 adds a DSH Web Client panel (right-sidebar tab 「LightCraft 调色」 plus a session-panel entry); v0.4.1 adds a left-sidebar 「LightCraft 调色」 global page entry (`sidebar.panellist` + `main`) for the last on-screen session; v0.4.3 changes the snapshot to `dsh-lightcraft.panel/v2` where `preview.current` / `preview.baseline` are `previews/` file paths (never data URLs); the Client reads the bytes via `workspaceFiles.readBytes`, so `lightcraft-panel` replies contain metadata only. It only reads the same plugin session state and committed `grade_*` results, and its two rollback buttons use the same `rollbackTo` core as `grade_rollback`. You cannot click it; never claim the user clicked something. If the user says they rolled back in the panel, re-read with `grade_status` / `grade_measure` before continuing.

## Control direction hints (verify by measuring; signs can depend on photo type)

- `light.exposure`: + EV brighter. Change in steps around ±0.15–0.3 EV; re-measure.
- `light.contrast`: + increases luma spread; watch highlight/shadow clipping.
- `light.highlights`, `light.whites`: negative recovers bright detail; `light.shadows`, `light.blacks`: positive opens shadows.
- `wb.temp` / `wb.tint`: `wb.temp` is Kelvin on raws with matrices and relative (6500 = as shot) elsewhere; `wb.tint` positive usually toward magenta. After a white-balance change, measure and confirm direction before pushing further.
- `color.vibrance`, `color.saturation`: overall color strength; prefer vibrance when skin is present.
- Style controls for "日系/通透/电影感/暖调/冷调": use `grade_catalog` to find grading/curve/mixer/effects ids, combine small `light.*`, `color.*`, `effects.*` and `grading.*` changes; do not dump one huge batch. A suggested workflow: built-in Auto via `grade_auto` can be a starting candidate, then refine.

## Safety and discipline

- Pass `expectedRevision` exactly as returned by the latest read. On `REVISION_CONFLICT` or a photo change, the user edited or switched — stop, re-read with `grade_status`/`grade_measure`, and replan. Never retry the same write with an old revision.
- One photo at a time. If `SELECTION_NOT_SINGLE` or `AUTO_SYNC_ACTIVE` appears, ask the user to select only this photo. Never change selection yourself.
- Only use control ids and ranges from `grade_catalog`. Out-of-range values are rejected by design, not clamped.
- `grade_export` refuses existing files unless `overwrite:true`; only pass that when the user explicitly agreed. Exact full-resolution output is the default; do not silently shrink.
- `grade_rollback` restores baseline or best; use it before giving up on a bad iteration.
- Privacy: previews stay local unless the user's chosen DSH model route receives them; never add personal file paths to user-facing summaries beyond what is needed.

## Failure handling

- `ENGINE_UNREACHABLE` / `ENGINE_NOT_INSTALLED`: LightCraft is closed, the CLI path is wrong, or the version does not match v0.23.0. Tell the user the concrete next step; do not fabricate results.
- `VALUE_OUT_OF_RANGE` / `UNKNOWN_CONTROL` / `TYPE_INVALID`: fix the arguments from the error details and current catalog; nothing was written.
- `APPLY_VERIFY_FAILED` / `RECIPE_MISMATCH`: the plugin tried to restore the prior state. Re-read with `grade_status` and report; do not assume success.
- `OUTPUT_EXISTS` / `OUTPUT_PATH_FORBIDDEN`: choose a plain new file name inside the exports sandbox.

## Answering the user

Report in the user's language: what you changed (control: before → after), the key metric movement (e.g. median luma, warmth, clipping), the verdict, where the exported file is, and the recipe id/path if saved. Show the before/after images whenever the user has not seen the result yet. If you hit the iteration budget or an honest limitation, say so plainly.
