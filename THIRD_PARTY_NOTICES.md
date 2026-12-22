# Third-party notices

dsh-lightcraft-ai itself is licensed under MITNC-1.0 (see LICENSE). The following third-party works are used as external programs or host runtime and are **not bundled** in this repository.

| Component | License | How it is used | Notes |
|---|---|---|---|
| LightCraft v0.23.0 (`storytold/lightcraft`) | MIT OR Apache-2.0, Copyright (c) 2026 ArtCraft Team and the LightCraft contributors | External CLI + MCP server, invoked as a separate process | Not modified, not relicensed, not redistributed in this repository. Users install it from the official releases. The download script verifies the official SHA256SUMS and keeps the archive under `.tools/`. |
| DeepSeek Harness (DSH) | Governed by its own license | Host runtime and plugin API | Not bundled. |
| Node.js | MIT-style | Runtime for the plugin code | Provided by the host environment. |

## Bundled data (resource library)

| Work | License / copyright | Files | Use |
|---|---|---|---|
| [peva3/EmulsionPresets](https://github.com/peva3/EmulsionPresets) @ `4312c97` | MIT, © 2026 peva3 | `resources/licenses/EmulsionPresets.LICENSE.txt` | Taxonomy inspiration for the built-in look list; no XMP preset content copied. |
| [andrew123431/awesome-director-color-palettes](https://github.com/andrew123431/awesome-director-color-palettes) @ `0e3cd2d` | MIT, © 2026 GladCut | `resources/palettes.director-sample-30.json` (unchanged), `resources/licenses/awesome-director-color-palettes.LICENSE.txt` | 30 director-inspired 6-colour palettes, 10 cinema schools. |
| raw.pixls.us Canon EOS 40D `_MG_0153.CR2` | CC0 1.0 | `assets/raw-acceptance-canon-eos-40d-preview.jpg`, `assets/raw-acceptance-canon-eos-40d-graded.jpg` | Generated acceptance preview/graded derivative; see `assets/ATTRIBUTION.md`. |

See `resources/SOURCES.md` for commit pins, review notes and what was deliberately not used. `docs/LICENSE-AUDIT.md` records the audit.

## Runtime npm dependencies

None. `package.json` declares no dependencies.

## Assets in this repository

- `icon.svg`: original artwork created for this project, licensed with the project under MITNC-1.0.
- `assets/ai-agents-mcp-connections-enabled.png`: documentation screenshot of ArtCraft Launcher's MCP connections page (UI belongs to its authors; captured for the acceptance record).
- `assets/raw-acceptance-*`: CC0-derived preview and graded export (see attribution).
- `resources/`: look library and sourced palettes (see tables above).

## Not included

- LightCraft binaries or source code.
- LightCraft brand assets/trademarks.
- Any third-party photograph other than the CC0 acceptance derivatives above. Tests otherwise use LightCraft's procedurally generated headless demo library.

If you add a dependency or asset, update this file and `assets/ATTRIBUTION.md` in the same change.
