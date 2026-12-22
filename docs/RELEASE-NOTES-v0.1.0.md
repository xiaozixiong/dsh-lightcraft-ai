# dsh-lightcraft-ai v0.1.0 — Release Notes

**Date:** 2026-12-22 · **License:** MITNC-1.0 (LicenseRef-MITNC-1.0) · **Copyright:** cyberbear

First public baseline: a DSH Host plugin that lets an AI agent grade photos in LightCraft v0.23.0 through guarded `grade_*` tools.

## Highlights

- **22 `grade_*` tools**: status, catalog, measure, evaluate, plan-check, apply, auto, rollback, export, optimize, reference stats, batch, recipe list/get/save/apply, session reset — plus the new aesthetic layer: `grade_look_list`, `grade_look_get`, `grade_look_palette`, `grade_look_recommend`, `grade_look_apply`.
- **Aesthetic look library** (`resources/`): 20 curated looks across 9 families with colour palettes, soft metric targets and strategies; 30 director-inspired 6-colour palettes across 10 cinema schools (MIT sample); provenance and license texts included.
- **Deterministic kernel**: revision-hashed edits, `expectedRevision` guards, no silent clamping, atomic interaction + read-back, Recipe v1, metrics from LightCraft `photo.waveform` / `photo.vectorscope` (v0.23.0 has no labHistogram).
- **Validated**: `npm test` 18/18; real LightCraft v0.23.0 headless demo; CC0 Canon EOS 40D CR2 acceptance 3888×2592 — `grade_optimize` target_met in 1 step; live open-window `reachable: true` after enabling ArtCraft Launcher MCP connections + `AI-MCP` flag.
- **Release gates**: `npm run release:check`, `docs/LICENSE-AUDIT.md`, `.github/workflows/ci.yml`, README actual-flow recap.

## Upgrading from an earlier local 0.1.0 dev snapshot

No persistent state schema changes. Re-install the bundle to pick up new `grade_look_*` tools and `resources/` (`package.json files` now includes `resources`).

## Known limitations

- LightCraft is alpha; colour science and RAW coverage vary by camera. Owner's own camera RAW not yet tested.
- Live open-window write paths/concurrency not exercised (read/measure reachable verified; restart documented).
- No Client panel, no VLM review, no batch resume/idempotency; optimizer gains are online per session, not a fixed camera-calibrated table.
- `photo.labHistogram` does not exist in v0.23.0 → metrics are sRGB-appearance proxies from waveform/vectorscope.

## Permission

MIT + NO CLAUDE License (MITNC-1.0) — source-available, not OSI. Section 2 (NO CLAUDE EXCLUSION) travels with all copies and derivatives. See `LICENSE`, `NOTICE`, `docs/LICENSE-AUDIT.md`.
