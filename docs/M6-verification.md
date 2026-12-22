# M6 verification — local release readiness

Date: 2026-12-22 · Version: `dsh-lightcraft-ai@0.1.0`

| Gate | Command | Observed |
|---|---|---|
| Full test suite | `npm test` | **tests 18, pass 18, fail 0** (about 33 s on this Windows x64 machine; includes real LightCraft v0.23.0 headless demo) |
| Release gate | `npm run release:check` | **ok: true, checks 40, passed 40, failed 0** |
| Package content | `npm pack --dry-run --json` | **54 entries, 1,036,233 bytes**; includes `resources/` 6 files, `docs/RELEASE-*`, `docs/LICENSE-AUDIT.md`, all src/scripts/assets |
| Tool registry | `createTools(runtime).length` | **22** (17 baseline + 5 grade_look_*) |
| Look library | release-check assertions | 20 looks, 9 families, unique ids; director sample 30 / 10 schools; MIT texts present |
| License | `docs/LICENSE-AUDIT.md` | local SHA-256 `1b4176…502d6f`; upstream SHA-256 `2090f6…9dfb71`; normalized equal after copyright line |
| Git | local repo + origin | `origin` = https://github.com/xiaozixiong/dsh-lightcraft-ai.git; `main` and annotated tag `v0.1.0` pushed 2026-12-22 (remote refs verified) |
| Remote CI | GitHub Actions `.github/workflows/ci.yml` | `CI` badge passing; latest commit checks page shows all jobs succeeded (3 job success markers) |

The release gate script is `scripts/release-check.mjs` and is safe to run offline. `docs/RELEASE-CHECKLIST.md` lists remaining external follow-ups.
