# dsh-lightcraft-ai resource library

Structured, read-only aesthetic knowledge used by the `grade_look_*` tools.

| File | What it is |
|---|---|
| `looks.json` | 20 built-in look directions (`dsh-color.look-library/v1`): family, tags, palette swatches, measurable target ranges, strategy notes |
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

## How the plugin uses it

- `grade_look_list` filters by family/query and returns compact previews.
- `grade_look_get` returns one look with its palette and target.
- `grade_look_recommend` measures the active photo, scores every look's target vs. current metrics (`matchScore` 0–100, with gap explanations), and returns a ranked shortlist; `intent` words add a relevance bonus.
- `grade_look_apply` runs the deterministic optimizer toward a chosen look's target (same bounded step / best-restore as `grade_optimize`).
- `grade_look_palette` returns the 30-palette director sample (filter by school).

The look scores are a structured starting point — measure the result and let the user make the final aesthetic call.
