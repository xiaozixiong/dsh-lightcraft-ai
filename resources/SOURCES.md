# Look library sources

Research date: 2026-12-22. All GitHub repositories are pinned to the commit consulted here.

| Source | Commit | License | What was taken | File |
|---|---|---|---|---|
| [peva3/EmulsionPresets](https://github.com/peva3/EmulsionPresets) | `4312c978a3331ed69f87fd47c98a9c2a3caa2d26` | MIT (© 2026 peva3) | Taxonomy of 13 preset categories (counts, category definitions, sample names/descriptions) used to design the 20 built-in look directions. No XMP preset file is bundled or converted. | `licenses/EmulsionPresets.LICENSE.txt` |
| [andrew123431/awesome-director-color-palettes](https://github.com/andrew123431/awesome-director-color-palettes) | `0e3cd2d230a8ee5c0c55088fd35de78c399668e2` | MIT (© 2026 GladCut) | The 30-palette sample (`palettes.director-sample-30.json`) republished unchanged: 10 cinema schools × 3 directors, 6 HEX colors each. | `palettes.director-sample-30.json`, `licenses/awesome-director-color-palettes.LICENSE.txt` |
| [JanLohse/spectral_film_lut](https://github.com/JanLohse/spectral_film_lut) | `dd6b3ff2131c3c52ffabcc72196d71d73e717a2c` | MIT | Reviewed for film-emulation colour-science vocabulary only; no data copied. | — |
| [seunghyuns98/VideoColorGrading](https://github.com/seunghyuns98/VideoColorGrading) | (reviewed 2026-12-22) | Apache-2.0 | Reviewed for reference-based grading terminology only; no model/code copied. | — |

## Skin tone reference

| Source | License | What was taken | File |
|---|---|---|---|
| [Monk Skin Tone Scale (MST)](https://skintone.google) — Ellis Monk, developed with Google | CC BY 4.0 | The 10 reference swatch HEX values (MST1–MST10) and their light/medium/dark grouping, with luma/hue/chroma derived from the published sRGB values. Used as a soft reference for the skin naturalness score. | `skin-tones.json` |

The scoring thresholds and formula in `skin-tones.json` (`scoring`) are original editorial choices for this project, not part of the MST publication. The scale is a colour reference, not a beauty standard; scores describe distance from a broad common range only. Attribution: Monk Skin Tone Scale by Ellis Monk, developed with Google, CC BY 4.0 (https://skintone.google).

## Reviewed but not used

- [Mark-Rouleau/Film-Emulations](https://github.com/Mark-Rouleau/Film-Emulations): repository code is MIT but its profiles/presets/recipes are CC BY-NC 4.0. Its content is not copied or transformed here.
- [changyun233/Lumix-V-log-LUTs](https://github.com/changyun233/Lumix-V-log-LUTs): README says the LUTs are collected from various creators; no clear per-file license. Referenced conceptually only; no LUT or preview copied.

## What is original here

`looks.json` — the 20 dsh-lightcraft-ai looks, their Chinese/English names, target ranges, strategies and hand-picked palette swatches — is original editorial work for this project, released with the repository under MITNC-1.0. The broad direction names are standard industry vocabulary (e.g. teal & orange, bleach bypass, golden hour) and the category list was informed by the MIT-licensed EmulsionPresets taxonomy; no text or preset value was copied from it. "Inspired by" does not mean colour-accurate reproduction, and no endorsement by any source author is implied.

All license texts remain in `resources/licenses/` and must travel with these files on redistribution.
