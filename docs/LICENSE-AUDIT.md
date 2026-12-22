# License audit — 2026-12-22

Scope: dsh-lightcraft-ai v0.1.0 repository contents.

## Project license

- File: `LICENSE` — **MIT + NO CLAUDE License (MITNC-1.0)**, SPDX `LicenseRef-MITNC-1.0`.
- Copyright: `Copyright (c) 2026 cyberbear`.
- Canonical text: <https://github.com/the-shop/mitnc> → `main/LICENSE` fetched 2026-12-22.
- Upstream: 5,168 bytes, SHA-256 `2090f6c6012b88de074e5c60de0a0fcd54bccae4b6250be747ebe0e90c9dfb71`.
- Local: 5,169 bytes, SHA-256 `1b4176827f4ac0afeb67739c830a16fcc32d171dca73514493e0fc1525502d6f`.
- After normalising the single copyright line (`Copyright (c) YEAR HOLDER`) the two texts are byte-identical. No other change.
- This is a **source-available** license, not an OSI-approved open-source license. `NOTICE` says so.
- Section 2 (NO CLAUDE EXCLUSION) is preserved in `LICENSE`, `NOTICE` and the README statement.

## Third-party works bundled as data (new in this version)

| Work | License | Bundled files | License file |
|---|---|---|---|
| [peva3/EmulsionPresets](https://github.com/peva3/EmulsionPresets) @ `4312c978a3331ed69f87fd47c98a9c2a3caa2d26` | MIT, © 2026 peva3 | Taxonomy inspiration only; no preset/XMP content copied | `resources/licenses/EmulsionPresets.LICENSE.txt` |
| [andrew123431/awesome-director-color-palettes](https://github.com/andrew123431/awesome-director-color-palettes) @ `0e3cd2d230a8ee5c0c55088fd35de78c399668e2` | MIT, © 2026 GladCut | `resources/palettes.director-sample-30.json` unchanged (30 palettes, 10 schools) | `resources/licenses/awesome-director-color-palettes.LICENSE.txt` |

Reviewed but not bundled: JanLohse/spectral_film_lut (MIT); seunghyuns98/VideoColorGrading (Apache-2.0); Mark-Rouleau/Film-Emulations content is CC BY-NC 4.0 → not used; changyun233/Lumix-V-log-LUTs has no clear per-file license → not used. Details: `resources/SOURCES.md`.

## Assets

- `assets/raw-acceptance-canon-eos-40d-preview.jpg`, `assets/raw-acceptance-canon-eos-40d-graded.jpg`: generated from raw.pixls.us CC0 1.0 Canon EOS 40D sample `_MG_0153.CR2`. Attribution: `assets/ATTRIBUTION.md`.
- `assets/ai-agents-mcp-connections-enabled.png`: screenshot taken for documentation.
- `icon.svg`: original artwork, project license.

## Machine check

`node scripts/release-check.mjs` verifies the LICENSE hash/first lines, required notices, resource counts and the 22-tool registry. A green run is part of the M6 release checklist.
