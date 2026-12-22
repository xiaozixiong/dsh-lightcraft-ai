# Contributing to dsh-lightcraft-ai

Thanks for helping. This project is source-available under the MIT + NO CLAUDE License (MITNC-1.0), SPDX `LicenseRef-MITNC-1.0` (see LICENSE). It is not an OSI-approved open source license.

## Ground rules

1. **Inbound = outbound.** By contributing you confirm you own the contribution or have permission to license it under MITNC-1.0. Use the Developer Certificate of Origin: add a `Signed-off-by: Your Name <you@example.com>` trailer to every commit (`git commit -s`).
2. **Keep the license intact.** Do not remove LICENSE, NOTICE, or Section 2 (NO CLAUDE EXCLUSION) from redistributions or derivative works. Do not add code or assets you cannot license this way.
3. **No upstream code copying.** LightCraft is a separate MIT/Apache-2.0 project. Do not paste its source into this repository. Integrate through its documented CLI/MCP interfaces only. Do not commit LightCraft binaries; use the fetch/extract scripts or your own install.
4. **No unknown assets.** Icons/images/fixtures must be original or carry a recorded license and attribution. Add an entry to `assets/ATTRIBUTION.md` when you add assets.
5. **No secrets.** Never commit LightCraft agent tokens, credentials, or personal photo libraries. Test data must be synthetic/public-domain.

## Development

- Runtime code is plain ESM JavaScript, Node 20+ (developed on Node 24), no runtime dependencies. Keep it that way unless there is a strong reason; open an issue first for new dependencies and confirm license compatibility.
- Deterministic kernel lives in `src/core/` (pure functions, unit-tested). Engine access goes only through `src/engine/` (one MCP child process owned by the plugin). Tools live in `src/host/tools.js` and must validate everything the model sends.
- Do not add tools that silently clamp out-of-range values, edit non-active photos, change selection, write outside the configured data root, or overwrite files without explicit consent.
- Tests:

```powershell
node --test test/unit/core.test.mjs test/integration/lightcraft-mcp.test.mjs
```

- For changes touching the engine contract, also run against LightCraft v0.23.0 (stable) and update `docs/M0-verification.md` / `docs/adr/` when behaviour or assumptions change.
- Conventional, focused commits. Describe what changed and why. Mention verification commands and results in the PR.

## Reporting issues

Include: OS, DSH version, LightCraft version and mode (live/headless/connect), the `grade_*` call arguments (redact personal paths), the error code/message, and whether the same sequence works with `lightcraft-cli` directly. Security issues: follow SECURITY.md instead of a public issue.
