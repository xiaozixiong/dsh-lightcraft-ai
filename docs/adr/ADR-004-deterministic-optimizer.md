# ADR-004: Deterministic optimizer before LLM-driven tuning

- Status: Accepted (2026-12-22)

## Context

`grade_evaluate` can tell directionally what is wrong, but asking the LLM to guess the size of each correction is slow, inconsistent, and can oscillate. LightCraft exposes one control at a time with known ranges and fast re-rendering, so numerical targets can be solved by a bounded controller. The engine response direction/gain is not documented per camera and must be learned at runtime.

## Decision

- Add `grade_optimize`: measure → evaluate → pick **one** control → apply one interaction step → measure again → record `Δmetric / Δcontrol` as the response gain → next step uses the learned gain, with conservative default steps when unknown.
- Priorities: hard clipping limits first, then median luma / warmth / green-magenta / contrast / mean luma. Unsupported style adjustments stay with `grade_apply` and the LLM.
- Safety: clamp step to the control's min/max and per-control max step; stop on pass, `maxIterations` (default 6, max 12), no improvement for two steps, or no applicable control. Remember the best loss/state; if the last state is worse, restore the best snapshot with `applyDevelop` and verify.
- This remains deterministic and auditable: one interaction per step, every step logged; no VLM in the loop.

## Consequences

- Demo photo target reached in one step in the M0 environment; response gains are session-local and not yet a cross-camera calibration table.
- Creative looks (curves, grading wheels, masks, effects) still require `grade_apply` decisions by the LLM.
- Next step if quality demands: build a per-camera/ISO calibration corpus and persist gain tables keyed by engine version + camera profile.
