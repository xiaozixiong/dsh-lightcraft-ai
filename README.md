# dsh-lightcraft-ai

> AI color-grading copilot for [LightCraft](https://github.com/storytold/lightcraft), packaged as a **DeepSeek Harness (DSH)** Host plugin.
>
> 许可：[MIT + NO CLAUDE License (MITNC-1.0)](https://github.com/the-shop/mitnc) · SPDX `LicenseRef-MITNC-1.0` · 版权人 cyberbear · 详见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)
>
> 仓库：<https://github.com/xiaozixiong/dsh-lightcraft-ai> · Issues：<https://github.com/xiaozixiong/dsh-lightcraft-ai/issues>

**一句话**：在 DSH 对话里用自然语言调色。插件先用**领域审美资源库**（覆盖电影、胶片、人像、风光、情绪、风格化等）推荐 Look，再把意图变成**经过校验的 LightCraft 参数**，经 LightCraft 原生 MCP 服务写入 RAW 显影管线，读取客观指标迭代，导出成片并保存可复现的调色配方。

> 最后更新：2026-12-22 — 新增审美资源库与 `grade_look_*` 智能审美调配；M6 发布收尾（v0.1.0）。

---

## 状态

| 阶段 | 状态 |
|---|---|
| M0 引擎验证 | ✅ Windows x64 + LightCraft v0.23.0 便携版：CLI、headless MCP、`render_preview/render_photo`、`set_develop`、交互分组撤销、`export`、`waveform/vectorscope` 已实测（见 [docs/M0-verification.md](docs/M0-verification.md)） |
| M1 契约与骨架 | ✅ `src/core` 确定性内核 + `src/engine` 唯一 MCP 适配层 + 错误模型 + 修订令牌 |
| M2 Recipe 与指标 | ✅ Recipe v1 保存/读取/应用回读校验；指标由 `photo.waveform` + `photo.vectorscope` 派生 |
| M3 Host 插件 MVP | ✅ 现在共 **22 个 `grade_*` 工具** + Skill；headless demo 端到端测试通过（`npm test`） |
| M4 闭环质量 | ✅ 确定性数值优化器 `grade_optimize`（测量→单控制项调整→学习响应增益→收敛/预算/回退最佳）；真实引擎测试通过 |
| M5 参考图 / 批量 | ✅ `grade_reference_stats`（隔离 headless 参考测量）、`grade_batch`（headless 配方批量应用 + 逐张测量/导出/报告）；Client 面板与 VLM 评审未实现 |
| 审美资源库 & 智能审美调配 | ✅ `resources/`：20 个 Look（9 个家族）+ 30 组导演配色（10 个流派）+ 许可文本；`grade_look_list/get/palette/recommend/apply` 5 个新工具；MIT 来源归档见 [resources/SOURCES.md](resources/SOURCES.md) |
| M6 发布 | ✅ v0.1.0 本地发布就绪：许可审计、Release Notes、发布检查脚本 `npm run release:check`、CI、本地 tag `v0.1.0`；见 [docs/RELEASE-CHECKLIST.md](docs/RELEASE-CHECKLIST.md) |
| RAW 验收 | ✅ 2026-12-22：CC0 Canon EOS 40D CR2（3888×2592）解码/测量/优化/Recipe/导出通过，见 [docs/RAW-acceptance-2026-12-22.md](docs/RAW-acceptance-2026-12-22.md) |

**实时（open-window）模式**已在本机验证（2026-12-22）：LightCraft v0.23.0 + ArtCraft Launcher 的 `Settings › MCP connections`（AI-MCP 旗标）开关打开后，`grade_status` 返回 `reachable: true`。启用记录与注意点见 [docs/RAW-acceptance-2026-12-22.md](docs/RAW-acceptance-2026-12-22.md)。未启用时会明确报 `ENGINE_UNREACHABLE`，不会悄悄改写或切换模式。

## 实操流程回顾（2026-12-22）

这一版把这次实际跑通的路径固定下来（含踩过的坑），方便复现；逐步证据见 [docs/RAW-acceptance-2026-12-22.md](docs/RAW-acceptance-2026-12-22.md) 和 [docs/M0-verification.md](docs/M0-verification.md)。

1. **选型与设计**：对比候选后选 **LightCraft v0.23.0**（纯 Rust、MIT OR Apache-2.0、原生 RAW 场景线性管线、JSON-RPC MCP）。写《可行性方案与架构设计》v0.2：确定性内核 + LLM 只做意图/审美、revision 令牌、Recipe v1、导出沙盒。
2. **引擎摸底（M0）**：下载 Windows x64 便携版并校验 SHA-256（`e2098447…65fe6`，161,150,491 字节）；实测 `lightcraft-cli 0.23.0` 的 434 个命令、148 个控制项和 `--demo` 会话。两个关键修正：v0.23.0 **没有 `photo.labHistogram`**，指标改由 `photo.waveform(cells:true)` + `photo.vectorscope` 派生；LightCraft 的渲染私有临时目录需要可写，`TEMP/TMP` 指向 `<dataRoot>/tmp`。
3. **工程落地**：`src/core` 纯函数内核（指标、目标评估、编辑校验、修订哈希、Recipe、optimizer、aesthetics）→ `src/engine` 唯一 MCP 适配层 → `src/host/tools.js` 的 **22 个 `grade_*` 工具** + `.dsh/skills/lightcraft-grading/SKILL.md`。每一步写入都有 `expectedRevision`、边界拒绝（不静默 clamp）、原子交互和回读校验。
4. **补齐与回归**：`grade_optimize` 自动数值收敛、`grade_reference_stats` 隔离参考测量、`grade_batch` headless 批量；当时 `node --test` 为 **14/14**，本轮新增审美库测试后为 **18/18**（纯单元 + 真实 LightCraft 引擎集成）。
5. **装进 DSH**：用 `plugin_manager install_bundle` 指向本目录 → entry `include:dsh-lightcraft-ai` → `application: applied`；默认 `cordis.patch.yml` 是 `mode: headless, demo: true`，新会话即可看到全部工具（本轮增补后 22 个）。
6. **实机开启 open-window 的 AI Agents**：
   - LightCraft 的 `Edit → Settings… → AI Agents` 只是说明页，没有开关，文字明确指向 **ArtCraft Launcher › Settings › AI agents**。
   - 下载官方 **ArtCraft Launcher**（`storytold/craft-launcher` 便携版，SHA-256 校验）并升级到 **0.21.0**。
   - 这是 `craft-flags` 的 **AI-MCP 功能旗标**：在 `%LOCALAPPDATA%\ArtCraft\flags.toml` 写 `[flags]` / `AI-MCP = true`。
   - 重启 Launcher 后设置侧栏出现 **MCP connections** → 打开 **Allow MCP connections to Craft apps**（“所有 1 个已安装 app”自动包含 LightCraft）。[开关截图](assets/ai-agents-mcp-connections-enabled.png)
   - 重启 LightCraft 后 `%APPDATA%\LightCraft\agent-connection.json` 出现（version 1、pid、port、tokenFile 路径）；用 `mode: live, whenClosed: error` 实测 `grade_status.reachable = true`，`grade_measure` 读到 photo 21、`lumaMedian 0.658824`（与 headless demo 基线一致）。**只读验证，没有改用户的 LightCraft 图库。**
7. **Canon RAW 验收**：从 [raw.pixls.us 的 Canon EOS 40D 样本](https://raw.pixls.us/data/Canon/EOS%2040D/_MG_0153.CR2) 取 **CC0** 样片 `_MG_0153.CR2`（10,931,826 字节，SHA-256 `775c8063…58067be`）。`node scripts/raw-acceptance.mjs <file>` 在隔离 headless 会话解码为 **CR2 3888×2592**、`ok: true`，基线 `lumaMedian 0.462745 / lumaSpread 0.552941 / colorCastRB 0.282457`；`grade_optimize` 用目标 `medianLuma [0.50,0.56] + 裁剪上限` **1 步达标**（`light.exposure +0.25 EV` → `0.513725`，loss 0）→ 存 Recipe `rcp_0lys79r` → 导出 2048×1365 JPEG。详见 [验收报告](docs/RAW-acceptance-2026-12-22.md)、[调色成片](assets/raw-acceptance-canon-eos-40d-graded.jpg)。
8. **当时的遗留**：用户自己的相机 RAW 尚未提供；实时模式只完成了 reachable/读指标验证，未做真实图库写入与并发测试；Client 面板/VLM 评审仍未实现。
9. **审美资源库 + M6（同日增补）**：从 GitHub 调研并归档开源调色知识 —— `peva3/EmulsionPresets`（451 个 MIT 预设的 13 类分类法，只借鉴分类、不复制 XMP）与 `andrew123431/awesome-director-color-palettes`（MIT，30 组导演 6 色配色原样收录）；固化为 `resources/looks.json`（20 个我们原创编写的 Look：家族、配色色板、可量化目标、策略）+ `resources/palettes.director-sample-30.json`；在 `src/core/aesthetics.js` 实现指标匹配打分与意图加权；新增 5 个 `grade_look_*` 工具；最后完成许可审计、Release Notes、`release:check`、`npm pack` 校验和本地 `v0.1.0` tag。

## 审美资源库与智能审美调配（v0.1.0）

资源目录在 [resources/](resources/README.md)，随 npm/DSH 插件打包（`package.json files` 已加入 `resources`）。

| 资源 | 内容 | 来源 / 许可 |
|---|---|---|
| [resources/looks.json](resources/looks.json) | **20 个原创 Look**，覆盖 9 个家族：电影感、胶片、人像、风光、情绪、风格化、极简、纪实、季节；每个含中英文名、配色色板（5–6 HEX + role）、可量化软目标、策略、适用/避开场景 | 项目原创（MITNC-1.0）；分类法受 MIT 的 EmulsionPresets 启发 |
| [resources/palettes.director-sample-30.json](resources/palettes.director-sample-30.json) | **30 组 6 色配色**，10 个电影流派 × 3 位导演：noir / neon / earth / min / baroque / surreal / epic / anime / romantic / eastern | [andrew123431/awesome-director-color-palettes](https://github.com/andrew123431/awesome-director-color-palettes) @ `0e3cd2d`，MIT © 2026 GladCut，原样收录 |
| [resources/SOURCES.md](resources/SOURCES.md) + `resources/licenses/` | 来源 commit pin、许可原文、只调研未收录清单（CC BY-NC 的 Film-Emulations、来源不清的 Lumix LUT 均**未**复制） | 合规归档 |

**智能调配链路**（`src/core/aesthetics.js` + 5 个新工具）：

1. `grade_look_list {family?, query?}` —— 按家族/中英文关键词浏览 Look。
2. `grade_look_get {lookId}` —— 返回色板、软目标、策略。
3. `grade_look_palette {school?, query?}` —— 浏览 30 组导演配色。
4. `grade_look_recommend {photoId?, intent?, family?, limit?, size?}` —— 只读测量当前图 → 对每个 Look 的 `medianLuma / contrastSpread / warmth / greenMagenta / 裁剪上限` 与当前指标做归一化差距打分（`matchScore` 0–100，带 `gaps`/`strengths`/`grade`）；同时融合 `intent` 词与照片标题/关键词作为相关性加权；黑白 Look 仅在用户明确说黑白时进入候选。
5. `grade_look_apply {lookId, expectedRevision, photoId?, maxIterations?}` —— 把选中 Look 的软目标交给确定性 optimizer（逐步测量→单控制项→学习增益→预算/无改善/回退最佳），返回 `beforeMatchScore/afterMatchScore` 和全部步骤；每个步骤一个可撤销交互。
6. 需要更自由的风格化（曲线/分离色调/局部蒙版）时，仍用 `grade_apply` 由 LLM 在 Look 的调性指导下微调；`matchScore` 是“当前图与 Look 目标的接近度”，不是摄影质量评分；Look 目标只是软引导，需实测并人工审美确认。

Demo 实测（photo 21）：`grade_look_recommend` 前五 `film-portra-warm 94 / cinematic-teal-orange 91 / film-velvia-vivid 91 / street-documentary 88 / cinematic-vhs 87`；`grade_look_apply film-portra-warm` 两轮 `light.contrast -12/-14` 后 `matchScore 94→96`、`pass:true`。完整数据见 `docs/M6-verification.md`。

## 架构

```
DSH 对话 / Agent (LLM)
   │  grade_* 工具调用（受 schema 约束）
   ▼
dsh-lightcraft-ai Host 插件
   ├─ src/core      指标计算、目标评估、编辑校验、修订哈希、Recipe（纯函数，可单测）
   ├─ src/host      grade_* 工具定义（校验/回读/日志/路径沙盒）
   └─ src/engine    唯一 LightCraft MCP 客户端（stdio JSON-RPC）
   ▼
lightcraft-cli mcp（open-window 自动发现 / --headless / --connect）
   ▼
LightCraft v0.23.0 引擎（场景线性 RAW 管线、develop 参数、历史、导出）
```

设计文档：[docs/可行性方案与架构设计.md](docs/可行性方案与架构设计.md)（v0.2 基线）。

## 环境要求

- **DSH** 0.3.x（本插件在 `0.3.0-rc.4` 上开发；`engines.dsh: ^0.3.0-rc.4`）。
- **LightCraft v0.23.0 稳定版**（Windows MSI/便携版、macOS、Linux 均可；CLI 随安装包提供）。
  - 安装：<https://github.com/storytold/lightcraft/releases/tag/v0.23.0>
  - Windows 默认 CLI 路径：`%LOCALAPPDATA%\Programs\ArtCraft\LightCraft\lightcraft-cli.exe`
  - 开发机上也可放在 `<仓库>/.tools/lightcraft-0.23.0/lightcraft-0.23.0-windows-x64-portable/lightcraft-cli.exe`（自动发现；该目录不纳入版本控制）。
- **ArtCraft Launcher**（仅实时 open-window 需要）：官方 `storytold/craft-launcher` 0.21.0 便携版（SHA-256 校验）；还要打开 `%LOCALAPPDATA%\ArtCraft\flags.toml` 的 `[flags] AI-MCP = true` 旗标。完整实机步骤见“实操流程回顾”第 6 步。
- 无 npm 运行时依赖。

## 安装（DSH 插件）

1. 把本目录作为本地 bundle 安装：
   - 在 DSH 界面 **Plugins → Add plugin** 选择本目录；或
   - 由具备权限的会话执行 `plugin_manager install_bundle`，target 为本目录绝对路径。
2. 仓库自带的 `cordis.patch.yml` 默认配置为 `mode: headless`、`demo: true`：插件启动无头 demo 会话（每次进程重启重新生成演示图库），零配置即可调用 `grade_*` 工具。（注意：LightCraft CLI 不允许 `--when-closed` 与 `--demo`/`--library`/`--headless` 同用，因此默认不启用 live。）
3. 使用你自己的图库时，在 profile 的插件配置里改为以下之一：

```yaml
# A. 实时副驾（推荐日常使用）：LightCraft 打开你的图库，并在 ArtCraft Launcher 的 MCP connections 中打开 Allow MCP connections to Craft apps
mode: live
whenClosed: error        # 应用未打开或未接受 Agent 时直接报错，不替你启动应用

# B. 无头持久图库（批量/后台；该库不能被 LightCraft 桌面端同时打开）
mode: headless
libraryPath: "D:/Photos/LightCraft Library"
```

可选配置：`lightcraftCliPath`（CLI 绝对路径）、`dataRoot`（默认 `<插件目录>/.lightcraft-ai-data`）、`engineVersion`（默认 `0.23.0`）、`previewLongEdge`、`measureSize`（默认 256）、`maxIterations`（默认 6）、`maxOutputMegapixels`（默认 200）、`connectAddress`（仅 `mode: connect` 调试用）。

> 也可用环境变量 `LIGHTCRAFT_CLI`、`LIGHTCRAFT_AI_DATA` 覆盖路径。

## 工具一览

| 工具 | 读写 | 作用 |
|---|---|---|
| `grade_status` | 只读 | 引擎版本、当前激活照片、revision、选择集是否单选；不可达时返回错误码与建议 |
| `grade_catalog` | 只读 | 当前照片全部控制项（id/label/section/min/max/default/step/decimals/value） |
| `grade_look_list` | 只读 | 浏览内置审美 Look 库（20 个 / 9 家族）：id、中英文名、tags、summary |
| `grade_look_get` | 只读 | 取单个 Look：色板 HEX、软目标、策略、适用/避开场景 |
| `grade_look_palette` | 只读 | 浏览 30 组导演 6 色配色（10 个电影流派，MIT 样本） |
| `grade_look_recommend` | 只读 | 测量当前图 → 给所有 Look 打分排名（matchScore 0–100 + gaps/strengths，intent 加权） |
| `grade_look_apply` | 写入 | 用选中 Look 的软目标跑确定性 optimizer，返回 before/after matchScore 与步骤 |
| `grade_measure` | 只读 | 渲染当前编辑 → 指标 + 新 revision；首次调用记录基线；可选保存预览图 |
| `grade_evaluate` | 只读 | 按数值目标（亮度、对比、色偏、裁剪上限、skinShare）确定性评估 pass/iterate + 建议；记录最佳候选 |
| `grade_optimize` | 写入 | 确定性数值优化：逐步测量→调整一个控制项→学习响应增益，按 maxIterations/无改善停止，最终回退到历史最佳 |
| `grade_reference_stats` | 只读 | 在隔离 headless 会话测量 `inputs/` 中的参考图，返回指标与建议 TargetSpec（不触碰当前图库） |
| `grade_plan_check` | 只读 | 预演编辑批量：校验控制 id/范围/类型/重复，不写入 |
| `grade_apply` | 写入 | 原子编辑（校验→beginInteraction→set→endInteraction→回读校验）；一步撤销 |
| `grade_auto` | 写入 | 应用 LightCraft 内置 Auto 作为候选 |
| `grade_rollback` | 写入 | 显式恢复到会话基线或最佳候选（快照写入并回读校验） |
| `grade_export` | 写入文件 | 导出成片到 `exports/` 沙盒，默认全分辨率 JPEG，可指定格式/尺寸/质量/色彩空间/位深 |
| `grade_recipe_save` | 写入文件 | 保存 Recipe v1（意图/目标/引擎过程版本/基线/最终 develop 快照/控制差异/评估） |
| `grade_recipe_list` / `grade_recipe_get` | 只读 | 列出/读取已存配方 |
| `grade_recipe_apply` | 写入 | 应用配方并回读校验（不一致则恢复原状并报 `RECIPE_MISMATCH`） |
| `grade_batch` | 写入文件 | 仅在 headless 模式：把配方逐张应用到一组照片、逐张测量/可选导出，写 batch 报告到 `reports/` |
| `grade_session_reset` | 内存 | 清空插件会话基线/最佳候选（不动引擎与文件） |

所有写工具都要求 `expectedRevision`（来自最近一次读取）；照片被用户或其它客户端改动后返回 `REVISION_CONFLICT`，绝不覆盖。仅支持单选照片（避免 Auto Sync 扩散）。

## 典型对话流程

1. `grade_status` → 确认活动照片与 `revision`。
2. `grade_measure` → 基线指标（如演示图 `lumaMedian≈0.659, colorCastRB≈+0.090, skinShare≈0.583`）。
3. `grade_catalog`（按需）→ 确认控制项 id 与范围。
4. `grade_evaluate {target}` → 得到 `iterate` 与建议方向；例如提亮：`light.exposure +0.25 EV`、`light.shadows +15`。
5. `grade_apply {expectedRevision, ops:[{control:"light.exposure",delta:0.25},{control:"light.shadows",delta:15}], label:"提亮暗部"}` → 新 revision。
6. 也可用 `grade_optimize {expectedRevision, target, maxIterations}` 让确定性优化器自动做数值收敛；有审美/风格变化时仍用 `grade_apply` 手动组合。
7. `grade_measure` → `grade_evaluate` … 直到 `pass`（Skill 建议 ≤6 轮）。
8. `grade_recipe_save` + `grade_export` → 配方与成片。
9. 参考图：把参考图放进 `<dataRoot>/inputs/`，`grade_reference_stats {fileName}` 得到建议 TargetSpec。
10. 批量：在 `mode: headless` 下用 `grade_batch {recipeId, photoIds, exportPhotos}`。
11. 用户要回退：`grade_rollback {to:"baseline"}`；要复现：`grade_recipe_apply`。
12. 审美向：`grade_look_recommend {intent?}` → 选 `grade_look_get {lookId}` 看色板/目标 → `grade_look_apply {lookId, expectedRevision}`；想比色可用 `grade_look_palette {school?}`。

完整 Agent 操作手册见 [.dsh/skills/lightcraft-grading/SKILL.md](.dsh/skills/lightcraft-grading/SKILL.md)。

## 数据目录与隐私

默认数据根：`<插件目录>/.lightcraft-ai-data/`（可配置）。子目录：`exports/`（导出）、`recipes/`（配方）、`previews/`（预览）、`reports/`、`logs/events.jsonl`（审计事件，不含凭据）、`tmp/`（LightCraft 渲染私有临时目录；必须在工作区等可写位置，系统 Temp 可能被 LightCraft 拒绝）。

- 导出只能落在 `exports/`；`outName` 只是纯文件名，拒绝目录、`..`、非法字符；默认拒绝覆盖同名文件。
- 不写原图、不写 LightCraft 图库目录；不直接读图库数据库；不改 LightCraft 自身的偏好设置（`Settings › AI Agents` 只是说明页）。启用 open-window 的授权是 ArtCraft Launcher 的 `MCP connections` 开关（见“实操流程回顾”第 6 步）。
- open-window 模式使用 LightCraft 的令牌握手（`agent-control.token` 由 CLI 处理，插件不读取、不记录）；`mode: connect` 的 `--control` 端口无认证，仅限受信本机调试。
- 本版本不调用任何云端视觉模型；只把指标与预览路径返回给 DSH 会话，由用户选择的 DSH 模型路由决定会话数据去向。

## 已知限制（v0.1.0）

- **LightCraft v0.23.0 没有 `photo.labHistogram`**（该命令仅见于更新的开发文档；实测命令目录无此项）。本插件因此从 `photo.waveform(cells:true)` 派生亮度/通道统计，从 `photo.vectorscope` 取 `skinShare/reach`。没有 Lab 的 a*/b* 直方图指标。
- `grade_optimize` 的响应增益是在会话内在线学习的（初始步长偏保守）；跨相机/光线的固定标定表尚未建立。复杂的风格化（曲线、色彩混合、局部蒙版）仍由 LLM 通过 `grade_apply` 完成。
- 无 Client 面板、无可选 VLM 评审；批量只在 headless 模式可用（不支持同时操作桌面图库）。
- 实时 open-window 模式已验证 `reachable` 与 `grade_measure` 读路径（demo 图库 photo 21）；尚未验证真实图库写操作、并发编辑/自动同步冲突路径（依赖 LightCraft 的 revision 与交互语义）。首次在桌面使用请先在测试图库验证。
- LightCraft 本身处于 alpha：相机色彩标定与渲染保真度有限，部分 RAW 仅能以相机内嵌预览显影；导出前请核对成片。引擎版本严格锁定 v0.23.0。
- 指标是 sRGB 外观的描述子（不是色度学真值），用于引导调整；审美最终由用户确认。

## 开发与测试

```powershell
npm test             # node --test：全部单元 + 真实引擎集成（18 个测试）
npm run release:check
```

- 单元测试不依赖引擎（含 metrics、evaluate、edits、canonical、recipe、optimizer、aesthetics）。
- 集成测试需要 LightCraft v0.23.0 CLI（自动发现路径或 `LIGHTCRAFT_CLI`）；不可用时该测试会跳过。
- 测试数据写在仓库 `.test-data/` 并在结束时清理；不会触碰真实图库。
- 自己的 RAW 验收（用户提供 RAW 后运行）：

```powershell
node scripts/raw-acceptance.mjs D:\path\to\raw-or-folder
```

会在隔离 headless 会话中逐张测量/导出，报告写到 `.lightcraft-ai-data/raw-acceptance/reports/`。
- 下载并校验 LightCraft v0.23.0：`node scripts/fetch-lightcraft.mjs v0.23.0 .tools`（校验 SHA256，不自动执行）。

## 许可

本项目采用 **MIT + NO CLAUDE License（MITNC-1.0）**，SPDX：`LicenseRef-MITNC-1.0`。这是**源码可得（source-available）**许可，不是 OSI 认证的开源许可；GitHub 会显示为 `Other`/自定义。第 2 条排除 Anthropic, PBC 及其关联方、代理与自动化系统，并禁止向受限方转交作品；再分发/衍生必须保留第 2 条。完整条款以 [LICENSE](LICENSE) 为准，上游许可文本：<https://github.com/the-shop/mitnc>。

LightCraft 是独立的第三方程序（MIT OR Apache-2.0），本项目**不包含、不修改、不重新许可**其代码或二进制，仅通过其 CLI/MCP 调用。详见 [NOTICE](NOTICE) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 发布（v0.1.0 / M6）

- 许可审计：`docs/LICENSE-AUDIT.md`（LICENSE 与上游 MITNC 文本仅版权行不同；资源许可原文在 `resources/licenses/`）。
- 发布清单：`docs/RELEASE-CHECKLIST.md` · Release Notes：`docs/RELEASE-NOTES-v0.1.0.md` · 变更：`CHANGELOG.md`。
- 机器检查：`npm run release:check`；打包含 `resources/`、`docs/`、`scripts/`、`assets/`、`.dsh/`。
- 已发布到 GitHub：<https://github.com/xiaozixiong/dsh-lightcraft-ai>（main 分支 + annotated tag `v0.1.0`）；GitHub Actions `CI` badge passing（latest commit checks 全部 job succeeded）；GitHub Release 页面尚未创建。
