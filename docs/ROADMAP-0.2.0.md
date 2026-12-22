# 0.2.0 设计要点

状态：三项全部完成（2026-12-22）。第 1 项的实测记录见 `LIVE-acceptance-2026-12-22.md` · 基于 v0.1.0（`348d1d7`）

## 实现过程中偏离原设计的两处决定

- **图片不在工具结果里直接返回。** 查 DSH 源码（`dsh-client-ui-tool/src/client/tool/models/image-card-model.ts`）发现，工具结果虽然可以带图片块，但图片卡片目前只对内置的 `read_image` 工具启用，且图片块需要一个由 DSH 附件服务分配的 id，插件无法自行构造。因此改为：`grade_preview` 渲染两张图并返回路径，Agent 随后用 `read_image` 展示。效果相同，不依赖 DSH 内部接口。
- **`evaluate` 增加了 0.002 的到达容差。** 存储的增益让步长算得很准之后，落点可能离目标区间只差不到一个量化级（演示图每级约 0.0039），此时没有任何可取的控制值能填上，优化器会以"无可行步"停下。差距小于 0.002 时现在视为达标，这个量级在视觉上不可分辨。

## 目标

回答一个问题：**普通用户敢不敢在自己的真实图库上日常使用？** 0.1.0 证明了整条链路能跑通，0.2.0 要把"演示可用"变成"日常好用"。

范围只有三项，按依赖顺序排列。

| # | 项 | 解决的问题 |
|---|---|---|
| 1 | 实时模式真实图库写入验证 | 目前只在演示图库验证过"能连上、能读"，没在真实图库写过一张 |
| 2 | 调色后自动预览与前后对比 | 调完后只返回分数，用户得自己切到 LightCraft 看效果 |
| 3 | 优化器响应表持久化 | 每次新会话都从零学习参数响应，前两步偏保守 |

明确不做：多 Look 融合、场景识别、批量断点续跑、LightCraft 版本适配（留给 0.3.0 及以后）。

---

## 1. 实时模式真实图库写入验证

### 现状

- 实时模式（`mode: live`）已验证 `grade_status.reachable = true` 和 `grade_measure` 读路径。
- 所有写工具（`grade_apply` / `grade_optimize` / `grade_look_apply` / `grade_rollback`）在代码上对 live 和 headless 没有分支，走同一条 `applyEdits` → `beginInteraction` → `set` → `endInteraction` → 回读校验路径。但这条路径只在 headless demo 上跑过。
- `applyEdits` 在 `endInteraction` 失败或回读不一致时会调 `#restore` 把 `develop` 写回去。这个恢复路径在真实图库上从未触发过。

### 要验证的场景

在一个**新建的测试图库**上（不是用户的日常图库），用 `mode: live` 连接，逐项验证：

| 场景 | 操作 | 期望 |
|---|---|---|
| 正常写入 | `grade_apply` 改曝光 | LightCraft 界面立即反映；历史面板出现一条可撤销记录 |
| 撤销 | 用户在 LightCraft 里按 Ctrl+Z | `grade_measure` 读到的指标回到之前；`revision` 变化 |
| 冲突检测 | 插件持有旧 `revision` 时，用户在 LightCraft 里手动拖一个滑块 | 下一次写操作返回 `REVISION_CONFLICT`，不覆盖用户的手动改动 |
| 恢复路径 | 故意构造回读不一致（如测量中途切照片） | 返回 `APPLY_VERIFY_FAILED`，照片状态与操作前一致 |
| 多选保护 | 用户选中两张照片 | 返回 `SELECTION_NOT_SINGLE`，不写入 |
| 切换照片 | 操作中途用户切到另一张 | 返回 `PHOTO_ID_MISMATCH` 或 `REVISION_CONFLICT` |
| 重连 | 验证中途关闭再打开 LightCraft | `grade_status` 先报 `ENGINE_UNREACHABLE`，重新打开后能恢复 |

### 要改的文件

- 新增 `scripts/live-acceptance.mjs`：参照 `raw-acceptance.mjs` 的结构，用 `GradingRuntime({ mode: 'live', whenClosed: 'error' })` 跑上面 7 个场景，输出报告到 `reports/live-acceptance-<ts>.json`。冲突、多选、切照片三个场景需要人工配合（脚本会提示"请在 LightCraft 中……"然后等待回车），其余自动。
- 新增 `docs/LIVE-acceptance-<date>.md`：记录每项的实际结果。
- `README.md`：状态表"实时模式"从 🟡 改为 ✅，已知限制删掉"尚未在真实图库验证写入"。
- `SECURITY.md`：如果验证中发现任何与用户手动编辑冲突的边界情况，补充说明。

### 验收标准

7 个场景全部符合期望；其中冲突检测和恢复路径两项必须有实测记录，不能只靠代码审查。

### 风险

这一项依赖 LightCraft 自身的交互语义（`beginInteraction` / `endInteraction` 在有 GUI 时的行为）。如果验证中发现 LightCraft 在 GUI 模式下的 `revision` 计算与 headless 不一致，需要先停下来记录，再决定是适配还是作为已知限制公布。

---

## 2. 调色后自动预览与前后对比

### 现状

- `grade_measure` 已支持 `includePreview: true`，会调 `render_photo` 把 JPEG 写到 `previews/` 并返回 `previewPath`。
- `render` 输出器目前只把结果 JSON 化成文本，预览图路径只是字符串，DSH 会话不会自动显示图片。
- `grade_apply` / `grade_optimize` / `grade_look_apply` 调完后只返回指标和分数。

### 设计

**新增工具 `grade_preview`**（只读）：

```
grade_preview {
  expectedRevision: string,      // 防止预览到中途被改动的状态
  longEdge?: integer (默认 1024, 上限 2048),
  compareWith?: "baseline" | "best" | { develop: object }
}
```

返回 `{ before: { path, metrics }, after: { path, metrics }, diff: [...] }`。`compareWith` 指定时，先把会话里存的 `develop` 快照临时应用、渲染、再恢复当前状态，这样能拿到真正的"调前"图。整个过程在一个 `beginInteraction` / `cancelInteraction` 里完成，不会在 LightCraft 历史里留下记录。

**输出器增加图片内容**：`tool()` 的 `output.render` 当前固定返回 `[{type:'text'}]`。改为：结果里若有 `imagePath` 字段且文件存在，额外返回 `{ type: 'image', data: base64, mimeType: 'image/jpeg' }`。这样 DSH 会话能直接显示调前 / 调后两张图。需要先用 `dsh-doc` 技能确认 DSH 工具输出是否支持 `image` 内容类型；如果不支持，退化为只返回路径并在文本里提示。

**写工具可选自动预览**：`grade_apply` / `grade_optimize` / `grade_look_apply` 增加 `preview?: boolean` 参数（默认 false），为 true 时在返回前调一次 `grade_preview` 的内部实现。默认关掉是为了不在批量场景里白白渲染。

### 要改的文件

- `src/host/tools.js`：新增 `grade_preview`；`runOptimize` 和 `grade_apply` 加 `preview` 参数；`render` 支持图片。
- `src/engine/adapter.js`：新增 `renderPreview({ photoId, longEdge })`，把 `measure` 里的预览渲染逻辑抽出来复用；新增 `withTemporaryDevelop(develop, fn)`，负责临时应用 → 执行 → 恢复。
- `src/runtime.js`：`dirs.previews` 保留；加一个清理策略，`previews/` 超过 200 个文件时删最旧的（避免长期使用后无限增长）。
- `.dsh/skills/lightcraft-grading/SKILL.md`：在"回答用户"一节加一句：调色后用 `grade_preview` 给用户看对比，再问是否保留。
- `README.md`：工具一览加 `grade_preview`；典型对话流程第 3 步改为"调完自动展示前后对比"。
- `CHANGELOG.md`。

### 验收标准

- `grade_preview` 在 demo 上返回两张实际存在的 JPEG，`before` 的指标等于会话基线指标。
- 临时应用 `develop` 再恢复后，`revision` 与调用前一致，LightCraft 历史面板不增加记录。
- `preview: true` 时 `grade_look_apply` 返回里带图片内容。
- 单元测试覆盖 `render` 对有无 `imagePath` 的两种输出；集成测试覆盖临时应用与恢复。

### 风险

`withTemporaryDevelop` 要在用户的真实图库上短暂写入一个中间状态。虽然有恢复，但如果恢复过程中 LightCraft 崩溃，照片会停在中间状态。缓解：恢复用 `set_develop` 写完整快照而不是依赖撤销；在文档里说明这个边界。

---

## 3. 优化器响应表持久化

### 现状

- `runOptimize` 里 `responses` 是函数局部变量，每次调用都从 `{}` 开始。
- `planNextStep` 用 `responses["control:metric"]` 作为增益；没有记录时用 `defaultStep`，偏保守。
- 增益跟控制项和指标有关，也跟照片本身有关（同样的曝光 +0.25，对一张欠曝图和对一张正常曝光图，`lumaMedian` 的变化量不同）。

### 设计

**存储位置**：`<dataRoot>/calibration/<profile>.json`，`profile` 默认是 `engineVersion`（`0.23.0`）。不按相机型号分，因为 `photo.inspect` 目前拿不到可靠的相机型号字段；先按引擎版本分，将来有需要再细分。

**存储格式**：

```json
{
  "schema": "dsh-color.calibration/v1",
  "profile": "0.23.0",
  "updatedAt": "2026-12-22T08:00:00Z",
  "entries": {
    "light.exposure:lumaMedian": { "gain": 0.047, "samples": 3, "variance": 0.000012 },
    "light.contrast:lumaSpread": { "gain": 0.0026, "samples": 2, "variance": 0.0000004 }
  }
}
```

**更新规则**：每次 `runOptimize` 学到一个新增益，用指数加权平均并入：`gain ← (n·gain + new) / (n+1)`，`variance` 同样更新。`variance` 相对 `gain` 过大（超过 50%）时标记为不可靠，`planNextStep` 退回默认步长。

**读取规则**：`runOptimize` 开始时从文件加载 `entries` 作为 `responses` 的初值，但只取 `samples >= 2` 的条目。运行结束后把本次学到的写回。

**失效条件**：`engineVersion` 变化时整个文件作废；用户可以用 `grade_session_reset { calibration: true }` 手动清空。

### 要改的文件

- 新增 `src/core/calibration.js`：纯函数 `mergeGain(entry, newGain)`、`isReliable(entry)`、`loadCalibration(file)`、`saveCalibration(file, entries)`。
- `src/host/tools.js`：`runOptimize` 开始时加载、结束时保存；`grade_session_reset` 加 `calibration` 参数。
- `src/runtime.js`：`dirs` 加 `calibration` 目录。
- `test/unit/calibration.test.mjs`：覆盖合并、可靠性判断、文件损坏时的降级（损坏就当空表，不报错）。
- `test/integration/advanced.test.mjs`：加一个用例，同一张图连续跑两次 `grade_optimize`，第二次的迭代步数 ≤ 第一次。
- `README.md`：已知限制删掉"每次会话内学习"；数据目录说明加 `calibration/`。
- `CHANGELOG.md`。

### 验收标准

- 单元测试覆盖合并公式、可靠性阈值、损坏文件降级。
- 集成测试证明第二次优化不比第一次慢。
- `calibration/` 目录损坏或被删除时，所有功能正常，只是优化从默认步长开始。

### 风险

不同照片的增益差异可能让平均后的值对某一张图不准。缓解：保留 `variance` 并在不可靠时退回默认步长，这样最坏情况等于现状。

---

## 顺序与依赖

```
1. 实时图库验证  ──┐
                   ├──▶ 3. 响应表持久化
2. 预览与对比  ────┘
```

先做 1，因为它可能发现 live 模式下的问题，而 2 的 `withTemporaryDevelop` 和 3 的写入都要在 live 上工作。1 的结论会决定 2 和 3 要不要加额外的保护。

2 和 3 之间没有依赖，可以并行。

## 版本与发布

- `package.json` / `src/runtime.js` 的 `PLUGIN_VERSION` 改为 `0.2.0`。
- `scripts/release-check.mjs` 的版本断言同步改。
- 完成后打 tag `v0.2.0`，Release Notes 写 `docs/RELEASE-NOTES-v0.2.0.md`。
- 0.1.0 的 `CHANGELOG` 条目保持不动。

## 留到后续版本

- 0.3.0：多 Look 融合、按场景识别推荐、用户自定义 Look。
- 按需：批量断点续跑、配方导入导出、LightCraft 版本适配（最低版本 + 能力探测）。
