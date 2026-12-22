# Metrics specification (v0.1.0)

Metrics are deterministic appearance descriptors computed from LightCraft v0.23.0's `photo.waveform` and `photo.vectorscope` output. They are **not colorimetric ground truth**: they measure the sRGB-encoded display appearance (D65) of the stored edits, without soft proofing or hidden grading wheels.

## Inputs

`photo.waveform { size, cells: true, space? }`

- `levels` (256), `columns`, `total`, `counts` (length `levels × columns`, row-major; row 0 is the top/brightest level, row `levels-1` is the bottom/darkest).
- `red`, `green`, `blue` each have the same `counts` plus `clippedHigh`, `clippedLow`, `peak`, `low`, `high`.
- `clippedWhite`, `clippedBlack` count all-channel 255/0 pixels.

`photo.vectorscope { size, cells: true, space? }`

- `total`, `skinShare`, `reach`, `skinTones {centerDegrees, halfWidthDegrees, minChroma, maxChroma}`, `gridSize` (160), `counts` (160×160).

## Derived values (all fractions 0..1 unless stated)

| Field | Formula |
|---|---|
| `lumaMean`, `lumaMedian`, `lumaP5`, `lumaP95` | Weighted mean/percentiles of the luma histogram obtained by summing waveform `counts` across columns for each level (value = `(levels-1-row)/(levels-1)`) |
| `lumaSpread` | `lumaP95 - lumaP5` |
| `shadowClip` | share of luma at/below `clipThresholds.lumaShadow` (default 0.02) |
| `highlightClip` | share of luma at/above `clipThresholds.lumaHighlight` (default 0.98) |
| `clippedWhite`, `clippedBlack` | engine counts ÷ `total` |
| `rMean`, `gMean`, `bMean` | weighted means of each channel's waveform histogram |
| `colorCastRB` | `rMean - bMean` (positive = warmer/redder appearance) |
| `colorCastGM` | `gMean - (rMean + bMean) / 2` (positive = greener, negative = more magenta) |
| `rClipHigh`, `gClipHigh`, `bClipHigh` | per-channel `clippedHigh ÷ total` |
| `rClipLow`, `gClipLow`, `bClipLow` | per-channel `clippedLow ÷ total` |
| `skinShare` | direct from vectorscope |
| `vectorscopeReach` | direct from vectorscope |

All values are rounded to 6 decimals. Raw count matrices stay inside the adapter; only the summary vector is exposed to the model.

## Target mapping

| Target field | Metric | Notes |
|---|---|---|
| `medianLuma`, `meanLuma` | `lumaMedian`, `lumaMean` | brightness |
| `contrastSpread` | `lumaSpread` | contrast proxy |
| `warmth` | `colorCastRB` | white-balance direction proxy |
| `greenMagenta` | `colorCastGM` | tint direction proxy |
| `skinShare` | `skinShare` | weak proxy; not true saturation |
| `shadowClipMax`, `highlightClipMax` | `shadowClip`, `highlightClip` | hard caps |
| `clippedWhiteMax`, `clippedBlackMax` | `clippedWhite`, `clippedBlack` | hard caps |

Range targets accept `[min, max]` or a bare number (interpreted as ±0.02). Cap targets accept a non-negative number. Unknown fields are rejected.
