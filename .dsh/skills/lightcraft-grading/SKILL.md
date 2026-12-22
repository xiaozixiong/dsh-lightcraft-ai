---
name: lightcraft-grading
description: Grade or develop photos in LightCraft with the grade_* tools. Use for natural-language color grading, style looks, exposure/white-balance correction, evaluating adjustments, exporting edited photos, and saving or applying reproducible recipes.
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
