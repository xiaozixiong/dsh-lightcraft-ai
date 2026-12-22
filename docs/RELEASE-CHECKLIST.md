# Release checklist — dsh-lightcraft-ai v0.1.0 (M6)

Date: 2026-12-22. Owner: cyberbear. Status: **published to GitHub** — https://github.com/xiaozixiong/dsh-lightcraft-ai (main + tag `v0.1.0`).

| Exit criterion (design §12 M6) | Evidence | Status |
|---|---|---|
| 新用户按 README 可装可用 | README has install, config, 22-tool table, actual-flow recap; fresh-demo tests cover the path | ✅ |
| LICENSE compliant with upstream, only copyright line differs | `docs/LICENSE-AUDIT.md`: normalized text equals canonical MITNC-1.0; local SHA recorded | ✅ |
| NOTICE / THIRD_PARTY_NOTICES / asset attribution complete | updated for new resource library; license texts in `resources/licenses/` | ✅ |
| CONTRIBUTING / SECURITY present | both in repo root | ✅ |
| CI configured | `.github/workflows/ci.yml` — unit on Windows + Ubuntu, engine contract on Windows (v0.23.0 SHA-verified download) | ✅ (local run; no remote runner yet) |
| Tests | `npm test` → 18 tests, 18 pass, 0 fail on 2026-12-22 | ✅ |
| Release gate | `npm run release:check` → `ok: true`, checks 40, passed 40 | ✅ |
| Package content | `npm pack --dry-run --json` → 54 entries, 1,036,233 bytes; includes resources/, docs/, scripts/, assets/, .dsh/ | ✅ |
| Version + tag | `package.json` 0.1.0, `CHANGELOG.md`, `docs/RELEASE-NOTES-v0.1.0.md`; annotated git tag `v0.1.0`; origin main pushed | ✅ |
| GitHub repository | https://github.com/xiaozixiong/dsh-lightcraft-ai — `main` branch + `v0.1.0` tag pushed 2026-12-22 | ✅ |

## Remaining external follow-ups

- GitHub Release page/assets not uploaded; only the repository refs are pushed.
- Remote CI has not actually run (the workflow is committed-ready, tested locally via unit commands only).
- Owner's own camera RAW, GPU full-resolution timing, Client panel and optional VLM review remain out of scope for v0.1.0 (see README Known limitations).

## Reproduce

```powershell
npm test
npm run release:check
npm pack --dry-run
```
