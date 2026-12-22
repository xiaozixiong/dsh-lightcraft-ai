# ADR-003: Project license MITNC-1.0 (MIT + NO CLAUDE)

- Status: Accepted (2026-12-22)
- Owner copyright line: `Copyright (c) 2026 cyberbear`

## Context

The owner chose the MIT + NO CLAUDE License, version MITNC-1.0, maintained at https://github.com/the-shop/mitnc, for this source-available project.

## Facts about the license (from upstream README/LICENSE, checked 2026-12-22)

- Name: MIT + NO CLAUDE License (MITNC-1.0); SPDX custom identifier `LicenseRef-MITNC-1.0` (bare `MITNC-1.0` must not be used in SPDX fields).
- It is MIT-style permissive for everyone except an "Excluded Party": Anthropic, PBC, its affiliates, personnel/contractors/agents acting for it, and Anthropic-operated crawlers/training/evaluation pipelines/models/products including Claude, Claude Code, ClaudeBot, Claude-Web, Claude-User, Claude-SearchBot and anthropic-ai.
- Section 1 requires copyright + permission notices + Section 2 in all copies/substantial portions; redistributions, sublicenses and derivatives (including weights/datasets/benchmarks derived from the Work) stay subject to Section 2; purported sublicenses to Excluded Parties are void. No licensee may knowingly provide the Work or derivatives to an Excluded Party.
- Section 2 is a reservation of rights and a machine-readable opt-out from text and data mining, including EU DSM Directive 2019/790 Art. 4(3).
- Section 3 disclaims warranties.
- It is **source-available, not OSI Open Source or FSF Free Software** (OSD §5 forbids discrimination against persons/groups); GitHub shows `Other`/custom license.
- Never strip upstream MIT/Apache/BSD/GPL notices from third-party works.

## Decision

1. The repository's own code, documentation and original assets are licensed MITNC-1.0. `LICENSE` is a verbatim copy of the upstream text with only the copyright line changed to `Copyright (c) 2026 cyberbear`.
2. `package.json` uses `"license": "SEE LICENSE IN LICENSE"`. Any future Python package uses PEP 639 `license = "LicenseRef-MITNC-1.0"` + `license-files = ["LICENSE"]`; any Rust crate uses `license-file = "LICENSE"` without a `license` key. Source headers may carry `SPDX-License-Identifier: LicenseRef-MITNC-1.0`.
3. NOTICE and README state the license, link to upstream, include the badge/canonical link, and explicitly say "source-available, not OSI-approved open source".
4. LightCraft is NOT bundled, modified or relicensed. It is MIT OR Apache-2.0 and is invoked as a separate program. DSH is the host runtime and is not bundled. No third-party binaries or assets are committed.
5. Contributions are inbound=outbound under MITNC-1.0 with DCO sign-off; contributors must have the right to license their work this way.
6. Releases/redistributions must include LICENSE, NOTICE and keep Section 2 intact.

## Consequences

- The project cannot be described as OSI open source; use "source-available".
- Some organizations' automated license scanners will flag the custom license (`Other`). That is expected.
- This is not legal advice; the owner should consult counsel for enforcement questions.
