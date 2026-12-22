# M0 engine verification — LightCraft v0.23.0 on Windows x64

Date: 2026-12-22 (Asia/Shanghai)
DSH Desktop: 0.3.0-rc.4
Host: Windows x64, Intel UHD Graphics 770 + AMD Radeon RX 6400 (GPU path not exercised by headless demo measurements in this record)

## Artifact

| Item | Value |
|---|---|
| Release | `v0.23.0` (stable, published 2026-12-13 per GitHub releases feed) |
| Asset | `lightcraft-0.23.0-windows-x64-portable.zip` |
| Bytes | 161,150,491 |
| SHA256 (expected from release `SHA256SUMS.txt`) | `e2098447cfe78dbbf4e0a52e73ea63f75eaa543b93ee5a3571cbbb0373965fe6` |
| SHA256 (actual) | `e2098447cfe78dbbf4e0a52e73ea63f75eaa543b93ee5a3571cbbb0373965fe6` — match |
| Extracted to | `.tools/lightcraft-0.23.0/lightcraft-0.23.0-windows-x64-portable/` (not committed) |
| `lightcraft-cli --version` | `lightcraft-cli 0.23.0` |

## Engine primitives exercised

All probes used `lightcraft-cli mcp --demo` (headless in-memory demo library) over stdio MCP protocol `2025-06-18`, plus `lightcraft-cli run --demo`.

| Probe | Result |
|---|---|
| MCP `initialize` | server `{"name":"lightcraft","title":"LightCraft","version":"0.23.0"}`, protocol `2025-06-18`, ~29 ms |
| `tools/list` | 16 helper tools: `command_list, command_run, command_batch, doc_inspect, render_preview, import, query_photos, select_photos, list_controls, get_develop, set_develop, apply_preset, crop, render_photo, export, agent_folders` (UI tools only with a live window / connect mode) |
| `lightcraft-cli commands --json` | 434 commands, 174,456 bytes |
| `lightcraft-cli controls --json` | 38,140 bytes (full control catalog) |
| Demo library | 4 photos; active demo photo `id=21`, `LC01347.JPG`, 4000×6000, `process=19` |
| `list_controls {section:"light"}` | includes `light.exposure` (−5..5, step 0.01), `light.contrast/highlights/shadows/whites/blacks` (−100..100), etc. |
| `photo.waveform {size:256, cells:true}` | `levels=256, columns=171, counts.length=43776`; R/G/B counts same shape; `clippedWhite/clippedBlack`; per-channel `clippedHigh/clippedLow` |
| `photo.vectorscope {size:256, cells:true}` | `gridSize=160, counts.length=25600, total=43776, skinShare, reach, skinTones` |
| `photo.labHistogram` | **Not available**: `unknown command 'photo.labHistogram'` in v0.23.0 (present only in newer development docs) |
| `render_preview {max_side:320}` | Fails with default system Temp (`cannot make a private temporary folder in C:\Users\...\Temp\: 拒绝访问 (os error 5)`). **Works when `TEMP`/`TMP` are overridden to a writable workspace directory** (adapter sets both to `<dataRoot>/tmp`). |
| `render_photo {size:320, path}` | Saves JPEG (13,987 bytes observed), returns structured `{height,width,id,path}` plus image content |
| `develop.beginInteraction` → `develop.set` → `develop.adjust` → `develop.endInteraction` | Grouped into one undo step; `history` showed `["agent probe"]`; `edit.undo` returned `{"undone":"agent probe"}` and restored exposure/shadows to 0. Note: `command_run develop.beginInteraction` returned text `ok` (not a serial object) in v0.23.0; adapter therefore uses unscoped begin/set/end sequentially and verifies photo id + read-back. |
| `develop.set {values:{"light.exposure":999}}` | **Engine silently clamped to 5** and reported `ok:true`. Our kernel rejects out-of-range values before writing (`VALUE_OUT_OF_RANGE`), verified by tests. |
| `develop.set {values:{"no.such.control":1}}` | Engine tool error `unknown control 'no.such.control'` |
| `develop.auto` | Returned changed values `{blacks:0, contrast:68, exposure:-0.78, highlights:-66, saturation:0, shadows:52, vibrance:30, whites:0}` on demo photo; ~107 ms |
| `export {path, format:"jpeg", longEdge:640, quality:85}` | Wrote 39,720-byte JPEG, structured `{files:[{path,width:427,height:640,bytes}],...}`, ~665 ms |

Observed cold/warm timings (demo, headless, this machine): first waveform measurement ~3.6–5.2 s (includes first render), subsequent vectorscope ~5 ms, render_preview cold ~3.58 s, render_photo warm ~11 ms, edit commands ~0–1 ms, export 640px ~665 ms. The integration test (full workflow incl. two measurements, export, recipe round-trip) completes in ~9 s including process start and first render.

## Repository-level end-to-end verification

Command:

```powershell
node --test test/unit/core.test.mjs test/integration/lightcraft-mcp.test.mjs
```

Result: 8/8 tests pass. The integration test drives the same ToolDefinitions the DSH Host plugin registers and verifies:

- `grade_status` / `grade_catalog` / `grade_measure` / baseline recording;
- `grade_plan_check` dry-run;
- rejection of out-of-range (`VALUE_OUT_OF_RANGE`), unknown control (`UNKNOWN_CONTROL`), stale revision (`REVISION_CONFLICT`) without changing engine state;
- atomic `grade_apply` interaction with read-back verification and real metric movement (`lumaMedian` rises after exposure +0.25 EV and shadows +15);
- `grade_evaluate` verdict + best candidate;
- `grade_export` sandbox, overwrite refusal, traversal refusal;
- `grade_recipe_save` → `grade_recipe_list` → `grade_rollback baseline` → `grade_recipe_apply` reproduces identical metrics (`deepEqual` final vs. saved state);
- cleanup of `.test-data/` afterwards.

## Not yet verified (requires user's environment / desktop interaction)

- Decoding and rendering the user's own camera RAW (quality vs camera JPEG/darktable).
- Live **open-window** mode: requires a running LightCraft desktop v0.23.0 window with `Settings › AI Agents` enabled by the user. The adapter passes `--when-closed error|headless` to `lightcraft-cli mcp`; live-path tool list includes UI tools (`ui_inspect`, `click`, …), which the GUI plugin path will use only for verification/edge cases.
- Concurrent human edits / Auto Sync propagation against a real desktop window (guards are implemented via revision tokens, single-selection checks and read-back, but not exercised live).
- GPU acceleration and full-resolution export timing on this machine.
- Behaviour with a persistent library (`--library DIR`) and library lock conflicts.

## Notes for the next session

- Any design detail that differs from v0.23.0 behaviour is listed above; the architecture doc (v0.2) has been amended accordingly (`photo.labHistogram` removed from v0.23.0 contract, metrics derived from waveform/vectorscope; engine clamping handled by kernel pre-validation).
- Keep `TEMP`/`TMP` pointing to a workspace-writable directory when launching `lightcraft-cli` (runtime does this with `<dataRoot>/tmp`).
