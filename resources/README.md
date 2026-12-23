# dsh-lightcraft-ai resource library

Structured, read-only aesthetic knowledge used by the `grade_look_*` tools.

| File | What it is |
|---|---|
| `looks.json` | 26 built-in look directions (`dsh-color.look-library/v1`): family, tags, palette swatches, measurable target ranges, strategy notes, portrait suitability. Includes 6 portrait-specific looks with `skinTone` targets. |
| `skin-tones.json` | Monk Skin Tone Scale reference (`dsh-color.skin-tones/v1`): 10 swatches, groups, source/license, skin-naturalness scoring formula and bands (soft reference only) |
| `palettes.director-sample-30.json` | 30 director-inspired 6-colour palettes across 10 cinema schools (MIT, from GladCut's sample; bundled unchanged) |
| `SOURCES.md` | provenance, commit pins, license notes and what was / was not copied |
| `licenses/` | original MIT license texts for the bundled third-party source |

## looks.json fields

- `id` — stable kebab-case id used by `grade_look_get` / `grade_look_apply`.
- `name` / `nameEn` — display names.
- `family` — one of `families[].id` (电影感, 胶片, 人像, 风光, 情绪, 风格化, 极简, 纪实, 季节).
- `tags` — search terms for `grade_look_list {query}` / `grade_look_recommend {intent}`.
- `summary` — one-line intent.
- `palette` — `{ name, roles[], colors[] }`: a color script for UI previews and discussion; not sampled from a photo.
- `targets` — soft guidance ranges in the same vocabulary as `grade_evaluate` (`medianLuma`, `contrastSpread`, `warmth`, `greenMagenta`, clip caps). These are **not** acceptance criteria and not ground truth.
- `strategy` — plain-language direction; `suitableFor` / `avoidFor` — subject hints.
- `monochrome` — when true, colour-cast fields are not scored.
- `portraitFriendly` — `true` | `"conditional"` | `false`: whether the look suits portraits, with `portraitNote` explaining why.
- `suitableSkin` — for the 6 portrait looks: `{ groups: ["light"|"medium"|"dark"], note }` — the skin-depth range the look is designed for (soft guidance, not a rule).
- `targets.skinTone` — optional portrait skin targets: `luma` / `hue` / `chroma` ranges and `minScore` (0–100 naturalness). Only scored when the photo has a `metrics.skin` reading; monochrome looks skip it.

`skin-tones.json` fields: `swatches[]` (id, group, hex, rgb, luma, hue, chroma), `groups`, `scoring` (tolerances, weights, bands), `source` (Monk Skin Tone Scale, CC BY 4.0). It is a soft reference — not a beauty standard or correctness verdict.

## How the plugin uses it

- `grade_look_list` filters by family/query and returns compact previews.
- `grade_look_get` returns one look with its palette and target.
- `grade_look_recommend` measures the active photo, scores every look's target vs. current metrics (`matchScore` 0–100, with gap explanations), and returns a ranked shortlist; `intent` words add a relevance bonus. With a known face (`portrait:true`) it boosts portrait-friendly looks and reports `portraitNote` / `suitableSkin` fit.
- `grade_look_apply` runs the deterministic optimizer toward a chosen look's target (same bounded step / best-restore as `grade_optimize`).
- `grade_look_palette` returns the 30-palette director sample (filter by school).

The look scores are a structured starting point — measure the result and let the user make the final aesthetic call.
