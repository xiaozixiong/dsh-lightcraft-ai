# Canon RAW acceptance — 2026-12-22

Real-RAW acceptance for dsh-lightcraft-ai on the installed LightCraft v0.23.0 (Windows x64, official build).

## Sample provenance

| Field | Value |
|---|---|
| Camera | Canon EOS 40D |
| File | `_MG_0153.CR2` (Canon CR2) |
| Source | https://raw.pixls.us/data/Canon/EOS%2040D/_MG_0153.CR2 |
| License | CC0 1.0 (public domain), per the raw.pixls.us sample archive / extract-raw-preview fixture catalog |
| Size | 10,931,826 bytes |
| SHA-256 | `775c806358fedddec7622113a5e399a3330bd5a65e35e37ae1108d8bf58067be` |

This is a public CC0 sample, not the owner's own camera RAW (still pending).

## Result — decode / measure / export probe

Command: `node scripts/raw-acceptance.mjs .lightcraft-ai-data\raw-acceptance\samples\_MG_0153.CR2`

- Decoded as **CR2**, 3888 × 2592, photoId 1, `ok: true`
- Baseline metrics: `lumaMedian 0.462745`, `lumaMean 0.421691`, `lumaSpread 0.552941`, `colorCastRB 0.282457`, `shadowClip 0.033649`, `highlightClip 0`
- Preview: `assets/raw-acceptance-canon-eos-40d-preview.jpg` (1024×683)
- Full report: `docs/raw-acceptance-canon-eos-40d-2026-12-22.json`

## Result — full grading loop through `grade_*` tools

1. `grade_measure` → baseline above, revision `sha256:cf61b2eb1215a903a5b50820bdcdb3034d1ff7cf8d0022d6141a7e58baac1c67`.
2. `grade_optimize {target: {medianLuma: [0.50, 0.56], highlightClipMax: 0.02, shadowClipMax: 0.05}, maxIterations: 4}` → **target_met in 1 iteration**, loss 0, `light.exposure +0.25 EV`.
   Final medianLuma **0.513725**, spread **0.584314**.
3. `grade_recipe_save` → recipe `rcp_0lys79r` — “Canon EOS 40D CR2 acceptance”.
4. `grade_export` → 2048×1365 JPEG, `assets/raw-acceptance-canon-eos-40d-graded.jpg`.
5. Grading report: `docs/raw-acceptance-canon-eos-40d-grading-2026-12-22.json`.

## AI Agents enablement record

1. LightCraft `Settings › AI Agents` page is informational only: it requires **ArtCraft Launcher › Settings › AI agents** (newer builds label the flag-gated page **Settings › MCP connections**).
2. Installed official ArtCraft Launcher (portable, SHA-256 verified) and updated it to v0.21.0.
3. Enabled the suite's `AI-MCP` flag in the per-user file `%LOCALAPPDATA%\ArtCraft\flags.toml`:
   `[flags]` / `AI-MCP = true` (official `craft-flags` mechanism).
4. In ArtCraft Launcher: Settings › MCP connections → **Allow MCP connections to Craft apps = true** (all 1 installed app included, i.e. LightCraft). Screenshot: `assets/ai-agents-mcp-connections-enabled.png`.
5. Restarted LightCraft. `%APPDATA%\LightCraft\agent-connection.json` now exists: version 1, pid 38412, port 51105, app "LightCraft 0.23.0".
6. Live open-window verification: `grade_status` with `mode: live, whenClosed: error` returned `reachable: true`, engine lightcraft 0.23.0, photo 21, single selection; `grade_measure` returned `lumaMedian 0.658824`. No files were written to the user's library.
