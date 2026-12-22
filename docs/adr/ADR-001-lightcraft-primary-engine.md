# ADR-001: LightCraft as the primary grading engine

- Status: Accepted (v0.2 design baseline, 2026-12-22)
- Supersedes: v0.1 darktable-first plan

## Context

The agent must drive native-RAW color grading in real time. Candidate open-source engines were compared for headless rendering, structured edit representation, parameter introspection, feedback signals, live UI control and license.

LightCraft v0.23.0 provides native MCP, a loopback JSON-lines control channel, stable command ids with JSON parameters, `develop.controls` ranges, deterministic measurement commands (`photo.waveform`, `photo.vectorscope`), grouped undo, an authenticated open-window agent server and MIT/Apache-2.0 licensing. darktable is more mature in image quality/camera coverage but its MCP path requires a `USE_MCP` build and is absent from the Windows portable path; RawTherapee/ART have text `.pp3` sidecars but no schema-complete agent interface; vkdt is niche; a home-grown rawpy pipeline would sacrifice image quality.

## Decision

1. LightCraft is the primary engine and the only engine implemented in v0.1.x. Pin **v0.23.0** stable.
2. Integrate exclusively through `lightcraft-cli mcp` (open-window with token handshake preferred; `--headless` for batch/tests; `--connect` only for transient local debugging).
3. Do not use DSH CUA as the control channel. It remains outside the grading loop (OS dialogs/recovery only, not implemented).
4. Keep darktable as a future fallback/quality-reference option behind the same domain tool contract; do not implement it now.

## Consequences

- No GPL obligations from the engine; no compiled native dependencies in this repo.
- We inherit LightCraft alpha risks: camera color/rendering fidelity, RAW coverage gaps (HE NEF and some CR3/ORF open as embedded previews), Windows not in LightCraft CI, one-way library upgrades.
- Engine behavior must be verified against the shipped v0.23.0 catalog, not the newer development docs. Recorded deviations in `docs/M0-verification.md` (no `photo.labHistogram`; engine clamps out-of-range values).
