# dsh-lightcraft-ai

> AI color-grading copilot for [LightCraft](https://github.com/storytold/lightcraft), packaged as a **DeepSeek Harness (DSH)** Host plugin.
>
> 许可：[MIT + NO CLAUDE License (MITNC-1.0)](https://github.com/the-shop/mitnc) · 版权人 cyberbear · 详见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)
>
> 仓库：<https://github.com/xiaozixiong/dsh-lightcraft-ai> · Issues：<https://github.com/xiaozixiong/dsh-lightcraft-ai/issues>

**用自然语言给照片调色。** 在 DSH 对话里说“这张想要日系清透的感觉”，插件会从内置的 26 种风格（含 6 种人像专用）中挑出合适的，把你的意图翻译成 LightCraft 的参数，读取画面指标反复校正，给你看调前调后的对比，然后导出成片并保存可复用的配方。

> 当前版本 **v0.4.4**（2026-12-24）。

---

## 状态

| 能力 | 状态 |
|---|---|
| 基础调色（曝光、对比、白平衡、裁剪保护） | ✅ 可用 |
| 风格推荐与一键套用（26 种 Look、30 组导演配色） | ✅ 可用 |
| 自动数值优化、回滚、配方保存与复用 | ✅ 可用，优化器会记住每次学到的参数响应，越用越快 |
| 调前 / 调后对比预览 | ✅ 可用 |
| 参考图取色、无头批量处理 | ✅ 可用 |
| RAW 处理 | ✅ 已用 Canon EOS 40D CR2 验收，见 [验收报告](docs/RAW-acceptance-2026-12-22.md) |
| 实时模式（LightCraft 打开时直接操作当前图库） | ✅ 已在真实图库上验证写入、冲突检测、多选保护、撤销，见 [验收记录](docs/LIVE-acceptance-2026-12-22.md) |
| 人像深度适配（肤色测量、人脸定位、蒙版、修饰、人像风格、工作流、交付导出） | ✅ 可用（v0.3.0） |
| 图形面板（左侧栏「LightCraft 调色」入口 + 右侧「LightCraft 调色」tab + 会话面板入口） | ✅ 可用（v0.4.0 起，v0.4.1 增加左侧栏入口，v0.4.2 界面排版与样式优化，v0.4.3 预览改为 `previews/` 文件引用 + `workspaceFiles.readBytes` 读取，v0.4.4 修复 CI 人像测试；只读观测 + 两个回退按钮） |
| AI 看图评审（`grade_ai_review`） | ✅ 可用（v0.4.0，**默认关闭**，需在配置里开启；只给建议、不改图） |

测试 63/63 通过（50 单元 + 13 集成），GitHub Actions CI 运行全量单元测试、发布检查与真实引擎集成测试。详细过程记录见 [docs/可行性方案与架构设计.md](docs/可行性方案与架构设计.md)。

## v0.4.4 更新（2026-12-24）

**CI 补丁：人像集成测试不再依赖本机 YuNet 模型。** v0.4.3 的单元测试（Windows + Ubuntu）与发布检查通过，但 `engine-contract` 在 GitHub runner 上失败：runner 没有安装 YuNet 人脸模型，demo 无脸人像工作流返回 `faceStatus: 'model-missing'` 与「YuNet 人脸模型未安装」警告，而测试只接受本机有模型时的「未检测到人脸」。本版只修复该测试断言并同步版本号，功能与 v0.4.3 完全相同；v0.4.3 的标签与 GitHub Release 保留作为历史记录，建议使用 v0.4.4。

- `test/integration/portrait.test.mjs`：demo 无脸用例同时接受 `none-detected` 与 `model-missing` 两种 `faceStatus`，警告接受「未检测到人脸」或「YuNet 人脸模型未安装」；其余跳过步骤断言不变。
- 版本号同步为 0.4.4：`package.json`、`src/runtime.js`（`PLUGIN_VERSION`）、`client.js` 头注释、`scripts/release-check.mjs`；发布检查增加本版发布说明、README/CHANGELOG 与 portrait 双分支断言检查。
- 保留 v0.4.3 的全部内容：快照 `dsh-lightcraft.panel/v2`、`previews/` 文件引用、`workspaceFiles.readBytes` 读取、命令回复不含预览字节，以及全量 CI 配置。
- 发布说明见 [docs/RELEASE-NOTES-v0.4.4.md](docs/RELEASE-NOTES-v0.4.4.md)。

## v0.4.3 更新（2026-12-24）

**预览传输隐私修复与 CI 补齐。** 复盘 v0.1.0→v0.4.2 时发现一处文档与实现不符：DSH 会把命令结果文本写进会话日志 `command/done`，而 v0.4.0–v0.4.2 的面板快照把预览图以 base64 data URL 放进 `lightcraft-panel` 命令结果，导致每次打开或刷新面板都会把预览字节写进会话日志。

- **传输修复**：面板快照 schema 升到 `dsh-lightcraft.panel/v2`，`preview.current` / `preview.baseline` 只返回 `<dataRoot>/previews/` 内的绝对文件路径（不再是 data URL），命令回复只含结构化元数据；Client 通过 DSH 的 `remote.workspaceFiles.readBytes` 单独读取图片字节，用 Blob URL 显示，并在切换或卸载时 `revokeObjectURL`，读取失败时显示「预览读取失败」占位。图片字节不再经过命令回复，也不进入会话日志。
- **历史记录说明**：v0.4.0–v0.4.2 已写入旧会话日志 `command/done` 的预览 base64 不会被自动删除；本版只保证新请求不再写入。
- **CI 补齐**：单元测试 job 改为运行全部 50 个单元测试（Windows + Ubuntu），新增 `client.js` 语法检查与 `npm run release:check`；引擎契约 job 改为运行全部 8 个集成测试文件（真实 LightCraft v0.23.0）。`npm test` 与 `npm run test:integration` 改为串行（`--test-concurrency=1`），避免并行启动多个引擎进程时内存分配失败。
- **发布检查加固**：`scripts/release-check.mjs` 增加 `PLUGIN_VERSION === package.json version`、预览传输无 `data:image`、CI 全量覆盖、文档更正等断言。
- `dsh.client.inject` 增补 `@deepseek-ai/dsh-api-workspace-files`；工具、Look 库、配方与许可不变。

发布说明见 [docs/RELEASE-NOTES-v0.4.3.md](docs/RELEASE-NOTES-v0.4.3.md)。

## v0.4.2 更新（2026-12-24）

**界面排版与样式优化。** 针对「界面太简陋」的反馈，重做图形面板的视觉系统：

- 新页面骨架：页顶左侧 `LIGHTCRAFT · 全局面板` kicker，右上「← 返回对话」；头部用 22px 标题 + 副标题，状态徽章按成功 / 警告 / 错误着色，照片信息与 revision 改为等宽信息胶囊。
- 宽屏两栏：面板容器宽度 ≥760px 时，主栏放 **预览 → 指标 → 最近评估**，侧栏放 **参数差异 → 历史 → 最佳候选 → 操作**（CSS container query 自适应；右侧栏窄 tab 仍单列，DOM 顺序不变）。
- 细节：分区标题带左侧强调色条与字距；卡片 12px 圆角 / 14px 内边距；指标数值 19px 半粗体；预览「当前 / 基线」改为分段控件；状态横幅改为带强调线的 callout；按钮 30px 高、圆角 8、带过渡与 focus-visible；空态文案更明确。
- 只改 `client.js` 的 CSS 与渲染结构；数据流、`lightcraft-panel` 命令与所有 a11y 属性不变，依旧只用 `--dsw-alias-*` token。

发布说明见 [docs/RELEASE-NOTES-v0.4.2.md](docs/RELEASE-NOTES-v0.4.2.md)。

## v0.4.1 更新（2026-12-24）

**左侧栏直达入口。** 图形面板在左侧导航栏新增「LightCraft 调色」一行（与「赛博朋克」等全局面板并列，排在其后）：插件用 DSH 的 `sidebar.panellist` 图标入口 + `main` 键控全页面板注册，点开是同一套指标/差异/历史/回退面板的全页版本。全局面板记住进入前屏幕上正在看的会话；没有可用会话时给出提示和「返回对话」按钮。

- 仅插件 UI 改动，`grade_*` 工具与数据不变；`dsh.client.inject` 增补 `@deepseek-ai/dsh-client-ui-layout`。右侧栏 tab 与会话面板入口原样保留。
- 全局面板没有会话级 `useProjection`，按「首次挂载 / 点刷新拉一次 `lightcraft-panel` 快照」工作（不轮询）；仍是只读观测 + 两个回退按钮。
- 发布说明见 [docs/RELEASE-NOTES-v0.4.1.md](docs/RELEASE-NOTES-v0.4.1.md)。

## v0.4.0 新功能

详细方案与实现记录见 [docs/ROADMAP-0.4.0.md](docs/ROADMAP-0.4.0.md)，发布说明见 [docs/RELEASE-NOTES-v0.4.0.md](docs/RELEASE-NOTES-v0.4.0.md)。

### 图形面板

- **入口**：左侧栏「LightCraft 调色」全页面板（v0.4.1）；会话面板里的「LightCraft 调色」摘要行（连接状态点、照片文件名、一行 `mid Luma … · 肤色 …`、`打开调色面板` 按钮）；或用右侧边栏「添加 tab」里的引导卡片打开主面板。
- **主面板**（右侧边栏 tab「LightCraft 调色」）：固定顺序展示 **预览 → 指标 → 最近评估 → 参数差异 → 历史 → 候选 → 操作**。
  - 当前 / 基线预览可切换（基线由临时渲染得到，不改 LightCraft 历史）。
  - 指标卡显示中位亮度、对比范围、暖度、绿-洋红、高光/阴影裁切与肤色（软参考），并带相对基线的 Δ。
  - 参数差异是基线 → 当前的 develop 叶子差异，标签来自 LightCraft 控制项目录。
  - 历史为最近 20 条写操作；候选显示最佳候选的 loss 与 revision。
- **唯一写操作**：「回退到基线」「恢复最佳候选」，都要先确认（“将把当前编辑换成 X；原状态保留在 LightCraft 历史”），走与 `grade_rollback` 相同的 Host 方法与 `expectedRevision` 校验。若照片被改动，会返回 `REVISION_CONFLICT`：面板显示横幅并换成最新快照，**不重试**。没有滑块、文本输入框或路径编辑。
- **数据桥**：常规数字来自 DSH Session Projection（键 `lightcraftGradingPanel`，只折叠已提交的 `grade_*` 工具结果，不含预览、人脸或肤色逐点数据）；首次打开和点「刷新」时才发一次 `lightcraft-panel` 命令读取快照。**不轮询**。每次刷新/回退会让 DSH 在会话日志记两条 command 记录（`command/run` 不含参数，`command/done` 含命令结果文本）。v0.4.3 起快照只含 `previews/` 文件路径等结构化元数据，不含图片字节；预览图由 Client 通过 `workspaceFiles.readBytes` 单独读取。v0.4.0–v0.4.2 曾把预览 base64 放进命令结果并因此写入 `command/done`，旧日志不会被自动清理。
- 面板需要 DSH 0.3.0-rc.4 的 Web Client；没有 `sessionProjections`/`commands` 的 profile 仍可照常使用全部 `grade_*` 工具，只是不显示面板。
- 面板预览由 `panel.previewLongEdge` 控制（默认 512，范围 128–1024）；单张预览文件 ≤ 300 KB、当前与基线总计 ≤ 500 KB，超出或渲染失败时显示「预览图暂不可用」占位而不是报错；Client 读取失败时显示「预览读取失败」占位。

### AI 看图评审：`grade_ai_review`

**默认关闭。** 这是一个采用「评审包 + 结构化回填」的可选工具，共 5 个 action：

1. `start { expectedRevision, question?, scope? }`：生成 ≤768 边的只读 JPEG 预览（如有基线，附 before），返回 `reviewId`、图片路径、5–7 个汇总指标、固定的 5 问 rubric、三条禁令与严格输出 schema。不改照片、revision 或历史。
2. 助手对 `images[].path` 调用 DSH 内置 `read_image` 真正看图。
3. `submit { reviewId, review }`：严格校验并规范化 `{verdict, confidence, summary, strengths, issues, suggestions}`（未知键直接拒绝；文本仅作纯数据展示）。一个 `reviewId` 只能提交一次；照片改动后提交会得到 `REVIEW_STALE`。
4. `get` / `list` / `cancel`：只读查询与释放预算。默认每会话最多 3 次 `start`（失败提交不扣），未完成的评审 TTL 10 分钟后惰性过期，重连/重启清空（只在内存）。

评审是**顾问，不是指令**：`verdict` 只有 `good / needs_work / uncertain`，没有 control id、数字 ops 或路径字段；提交成功路径里没有任何 `applyEdits` 调用。若用户接受某个建议方向，仍要走 `grade_plan_check → grade_apply` 并带最新 `expectedRevision`。`confidence` 只是模型自报，不进入任何分数或阈值。

> **隐私提示（开启并调用后）**：开启并调用后，预览图会随 DSH 对话发送给当前模型路由（和普通图片工具同理）；插件自身不上传、不调第三方、不读原图/EXIF。默认关。预览是插件 `previews/` 里新生成的 ≤768 边 JPEG，不含原图、EXIF/GPS、人脸框、特征点或逐点肤色读数；日志只记 `reviewId`、`revision`、`verdict`、`confidence` 与 issue/suggestion 数量，不记评语文本。若当前模型不支持图像，助手会如实说明并改用数值评估，不会自动切换模型或上传到别处。

开启方式（在插件配置里，默认 `false`）：

```yaml
review:
  enabled: true
  previewLongEdge: 768   # 256–1024
  maxPerSession: 3       # 1–10
  ttlMinutes: 10
```

### v0.3.0 — 人像深度适配（已发布，2026-12-23）

v0.3.0 聚焦人像调色：新增 12 个新人像工具与 6 种人像专用 Look（共 26 种）。主要能力：

- **肤色可测量**：只读渲染预览并取样额头与双颊的肤色，能识别过曝等无法判断的情况，不修改照片。
- **人脸定位**：自动检测（LightCraft 的 YuNet 检测模型）或手动指定位置；检测结果只存在会话内存。
- **肤色保护与调整**：套用风格时保护肤色不被带偏，并按需用色彩混合器校正肤色。
- **局部调整**：用椭圆 / 线性 / 亮度范围 / 颜色范围蒙版只调脸不调背景（LightCraft v0.23.0 没有矩形蒙版）。
- **瑕疵与红眼**：自动找出瑕疵后先报告位置，经确认再修复；支持红眼修正。
- **人像风格与工作流**：6 种人像专用风格、一键人像调色流程，以及头像、社交媒体、证件照、冲印等裁剪导出预设。

详细方案与验收标准见 [docs/ROADMAP-0.3.0.md](docs/ROADMAP-0.3.0.md)，发布说明见 [docs/RELEASE-NOTES-v0.3.0.md](docs/RELEASE-NOTES-v0.3.0.md)。

## 实操流程回顾（2026-12-22）

开发过程中确认的几个关键事实，方便后来者少走弯路：

- LightCraft v0.23.0 是纯 Rust、MIT OR Apache-2.0 的开源项目，自带 JSON-RPC MCP 服务，适合作为调色引擎。
- 该版本没有 Lab 直方图命令，指标改由 `photo.waveform` 和 `photo.vectorscope` 派生。
- LightCraft 的 `Edit → Settings… → AI Agents` 只是说明页。真正的开关在 **ArtCraft Launcher**：先在 `%LOCALAPPDATA%\ArtCraft\flags.toml` 写入 `[flags]` / `AI-MCP = true`，重启 Launcher 后打开 `Settings › MCP connections › Allow MCP connections to Craft apps`，再重启 LightCraft 即可（[开关截图](assets/ai-agents-mcp-connections-enabled.png)）。
- 启用后，插件可连到正在运行的 LightCraft 并读取当前照片；未启用时会明确报错，不会悄悄切换模式。
- 实时模式下关闭 LightCraft，插件会报“LightCraft 未运行”并提示重新打开，不会改用其他方式继续操作。

## 审美资源库与智能审美调配

插件内置一套风格知识库，位于 [resources/](resources/README.md)：

- **26 种 Look**（[looks.json](resources/looks.json)）：电影感、胶片、人像、风光、情绪、风格化、极简、纪实、季节 9 大类（含 6 种人像专用 Look），每种附带配色色板、可量化的调色目标和适用场景。
- **30 组导演配色**（[palettes.director-sample-30.json](resources/palettes.director-sample-30.json)）：10 个电影流派各 3 位导演的 6 色方案，来自 MIT 许可的 [awesome-director-color-palettes](https://github.com/andrew123431/awesome-director-color-palettes)。
- **肤色参考**（[skin-tones.json](resources/skin-tones.json)）：Monk Skin Tone Scale 的 10 个参考色（CC BY 4.0，Ellis Monk with Google），用作肤色自然度评分的软参考。

使用方式：`grade_look_recommend` 会测量当前照片，给每种 Look 打一个 0–100 的匹配分并说明差距在哪；选定后用 `grade_look_apply` 自动调到目标。`matchScore` 只表示“与该风格的接近程度”，不是照片好坏的评分，最终效果仍需你亲自过目。来源与许可见 [resources/SOURCES.md](resources/SOURCES.md)。

## 架构

```
DSH 对话 / Agent (LLM)                DSH Web Client（client.js，原生插件 UI）
    │  grade_* 工具调用                    │ 读：useProjection('lightcraftGradingPanel')
    │  （受 schema 约束）                  │ 显式读/写：lightcraft-panel 命令（点击才发）
    ▼                                      ▼
dsh-lightcraft-ai Host 插件 ── src/host/panel-projection.js  折叠 grade_* 结果 → Session Projection
    ├─ src/core      指标、评估、Recipe、审美、评审 schema（纯函数，可单测）
    ├─ src/host      grade_* 工具、panel-service（快照/回退）、panel-bridge（命令）
    └─ src/engine    唯一 LightCraft MCP 客户端（stdio JSON-RPC）
    ▼
lightcraft-cli mcp（连接已打开的 LightCraft，或 --headless）
    ▼
LightCraft v0.23.0 引擎（RAW 显影、develop 参数、历史、导出）
```

所有写入都要求 `expectedRevision`，照片被改动后返回 `REVISION_CONFLICT` 而不是覆盖；越界参数直接拒绝而不是悄悄截断。面板不直连 LightCraft，回退与 `grade_rollback` 共用同一个 Host 方法。

## 环境要求

- **DSH** 0.3.x（在 `0.3.0-rc.4` 上开发）；图形面板需要 Web Client 与 `sessionProjections`/`commands`（desktop profile 默认具备）。
- **LightCraft v0.23.0**：<https://github.com/storytold/lightcraft/releases/tag/v0.23.0>，CLI 随安装包提供。
- **ArtCraft Launcher**：仅实时模式需要，用于开启 LightCraft 的 MCP 连接（见上文“实操流程回顾”）。
- 无 npm 运行时依赖。

## 安装（DSH 插件）

1. 在 DSH 界面 **Plugins → Add plugin** 选择本仓库目录；或让具备权限的会话执行 `plugin_manager install_bundle`。
2. 默认配置是 `mode: headless` + `demo: true`，会启动一个内置演示图库，装完即可试用，不需要任何设置。
3. 要处理自己的照片，在插件配置里改为以下之一：

```yaml
# A. 实时模式（推荐）：LightCraft 打开你的图库，并在 ArtCraft Launcher 中开启 MCP connections
mode: live
whenClosed: error        # LightCraft 未打开时直接报错，不替你启动应用

# B. 无头模式（批量/后台）：该图库不能同时被 LightCraft 桌面端打开
mode: headless
libraryPath: "D:/Photos/LightCraft Library"
```

其他可配置项：`lightcraftCliPath`（CLI 路径）、`dataRoot`（数据目录，默认 `<插件目录>/.lightcraft-ai-data`）、`engineVersion`（默认 `0.23.0`）、`maxIterations`（自动优化步数，默认 6）、`panel.previewLongEdge`（面板预览边长，默认 512）、`review`（`enabled` 默认 `false`；`previewLongEdge` 默认 768；`maxPerSession` 默认 3；`ttlMinutes` 默认 10）。改完配置后重载/重启插件生效。

## 工具一览

共 36 个工具，全部以 `grade_` 开头：

| 类别 | 工具 | 作用 |
|---|---|---|
| 状态 | `grade_status` / `grade_catalog` | 查看引擎连接、当前照片、可用控制项 |
| 风格 | `grade_look_list` / `grade_look_get` / `grade_look_palette` | 浏览内置 Look 与导演配色 |
| 风格 | `grade_look_recommend` | 测量当前照片，给各 Look 打分排名（人像会自动优先推荐适合人像的风格） |
| 风格 | `grade_look_apply` | 把选定 Look 自动调到目标 |
| 测量 | `grade_measure` / `grade_evaluate` | 读取亮度、对比、色偏、裁剪等指标并对照目标评估（支持 `skinTone` 软目标） |
| 编辑 | `grade_apply` / `grade_plan_check` | 校验并原子写入参数；一步可撤销（可开 `protectSkin` 肤色保护） |
| 编辑 | `grade_optimize` / `grade_auto` / `grade_rollback` | 自动收敛到数值目标；套用 Auto；回滚到基线或最佳状态 |
| 预览 | `grade_preview` | 渲染当前效果，并与调色前对比；对比过程不留历史记录 |
| 配方 | `grade_recipe_save` / `grade_recipe_list` / `grade_recipe_get` / `grade_recipe_apply` | 保存、查看、复用调色配方 |
| 输出 | `grade_export` | 导出成片到 `exports/`，默认全分辨率 JPEG |
| 进阶 | `grade_reference_stats` / `grade_batch` | 测量参考图；无头模式批量套用配方 |
| 人像·测量 | `grade_skin_measure` / `grade_face_detect` / `grade_face_set` | 只读肤色取样评分；YuNet 人脸检测（仅会话内存）或手动脸框 |
| 人像·蒙版 | `grade_mask_add` / `grade_mask_adjust` / `grade_mask_list` / `grade_mask_delete` | 局部蒙版（椭圆 / 线性 / 亮度范围 / 颜色范围） |
| 人像·修饰 | `grade_retouch_blemishes` / `grade_retouch_spots` / `grade_retouch_redeye` | 瑕疵候选先报告再确认；手动修复点；红眼修正 |
| 人像·流程 | `grade_portrait_workflow` / `grade_portrait_export` | 分步人像工作流；头像 / 社媒 / 证件照 / 冲印裁剪导出 |
| 评审 | `grade_ai_review` | AI 看图评审（start/submit/get/list/cancel）；默认关闭，仅建议不改图（v0.4.0） |
| 会话 | `grade_session_reset` | 清空插件的基线记录与评审记录，可选同时清空优化器记忆 |

所有写工具只作用于当前单选的一张照片。面板使用的 `lightcraft-panel` 是 Host command（不计入工具数），只供 Client 面板读取快照与执行两个回退动作。

## 典型对话流程

1. “帮我看看这张” → 插件读取当前照片和指标。
2. “想要暖一点的胶片感” → `grade_look_recommend` 给出推荐，`grade_look_apply` 自动调整。
3. “再亮一点，暗部提起来” → `grade_apply` 微调曝光和阴影，读数确认。
4. “给我看看效果” → `grade_preview` 生成调前调后两张图；或直接打开右侧「LightCraft 调色」面板看预览、指标与差异。
5. “这样好不好看？有没有感觉？” → 若已在配置开启 `review.enabled`，助手走 `grade_ai_review start → read_image → submit`，把评审作为“AI 主观建议”给你；不会自动改图。你接受某方向后再走 `grade_plan_check → grade_apply`。
6. 满意后 → `grade_recipe_save` 保存配方，`grade_export` 导出成片。
7. 不满意 → 面板点「回退到基线 / 恢复最佳候选」，或让助手调 `grade_rollback`。

Agent 的完整操作规范见 [.dsh/skills/lightcraft-grading/SKILL.md](.dsh/skills/lightcraft-grading/SKILL.md)。

## 数据目录与隐私

- 导出文件只写入 `<dataRoot>/exports/`，预览图写入 `<dataRoot>/previews/`（只保留最新 200 张），都不碰原图，也不写 LightCraft 图库目录。
- 优化器学到的参数响应保存在 `<dataRoot>/calibration/`，只记录“某个滑块动多少、某个指标变多少”，不含照片内容。
- 人脸检测结果、特征点和肤色读数只保存在插件会话内存，不写入配方、导出或日志；重新检测或重启会话即消失。
- 图形面板的 Session Projection 只包含汇总指标（肤色仅 `score/band/bandLabel`）、参数差异、历史与候选，**不含预览图片、人脸框、特征点或逐点肤色读数**；会随 DSH checkpoint 持久化的是这份结构化摘要。面板快照在点击「刷新」或首次打开时经 `lightcraft-panel` 命令返回，DSH 会把命令结果文本记入会话日志 `command/done`：v0.4.3 起结果只含 `previews/` 文件路径等元数据，图片字节由 Client 经 `workspaceFiles.readBytes` 单独读取、不经过命令回复；v0.4.0–v0.4.2 的快照曾含 base64 预览图，那段历史日志仍留在对应会话文件中，不会被本版自动删除。`grade_session_reset` 会清空插件内存会话，面板投影也随之重置（基线、评估、差异、历史、候选清空，当前指标保留）；它只影响插件记录，不改写 DSH 已提交的会话事件或 LightCraft 历史。
- **AI 看图评审默认关闭。开启并调用后，预览图会随 DSH 对话发送给当前模型路由**（与普通图片工具同理）；插件自身不上传、不调第三方、不读原图/EXIF。评审记录只在会话内存，`grade_session_reset` 或重启即清空；日志只记计数与 verdict/confidence，不记评语文本。
- 不修改 LightCraft 自身的设置；实时模式的授权由你在 ArtCraft Launcher 里手动开启。
- 除上述可选的评审图片会随对话进入 DSH 模型路由外，本插件不调用任何云端视觉模型，照片只在本机由 LightCraft 处理；对话内容由你选择的 DSH 模型路由决定。

## 已知限制（v0.4.4）

- 图形面板目前是**只读观测 + 两个回退按钮**，没有滑块或手动编辑（计划在后续版本评估）；所有参数编辑仍通过对话里的 `grade_*` 工具完成。
- 面板依赖 DSH 0.3.0-rc.4 的 Client slot、Session Projection、command remote 与 workspaceFiles remote；profile 缺少这些服务时不显示面板，但工具不受影响。面板的刷新/回退会在 DSH 会话日志留下 `command/run` + `command/done` 两条记录（参数不记录；结果文本为不含图片字节的结构化快照），所以只在用户点击时发命令、绝不轮询。左侧栏全局面板不订阅 Session Projection，只在打开与点「刷新」时读快照。
- 面板「当前/基线」预览来自 `previews/` 的临时渲染，由 Client 通过 `workspaceFiles.readBytes` 读取后以 Blob URL 显示；文件体积超限、渲染失败或读取失败时只显示数字并给出占位文案。
- AI 看图评审需要当前对话模型支持图像输入（`read_image`）；模型不支持时无法评审，请改用数值评估。评审只在当前 DSH 会话内存里有记录，重启/重连后清空；预算默认每会话 3 次；TTL 默认 10 分钟。
- 评审只输出 `good / needs_work / uncertain` 与方向性建议，不产出参数、不自动改图，也不调整 `grade_evaluate.pass`；它是主观建议，不是硬指标。
- 自动人脸检测与自动找瑕疵需要 LightCraft 安装 YuNet 人脸检测模型。模型缺失时请用 `grade_face_set` 手动给出脸框（肤色取样改为按矩形估算）与 `grade_retouch_spots` 手动添加修复点，其余功能不受影响。
- LightCraft v0.23.0 没有矩形蒙版，只有椭圆（radial）等形状；导出不会放大超过裁剪后的原始像素（预设长边只是上限）。
- 肤色自然度评分是对公开肤色参考（Monk Skin Tone Scale）的软参考，不是审美或正确性判断。
- LightCraft 本身仍在 alpha 阶段，部分 RAW 只能用相机内嵌预览显影，导出前请核对成片。
- 自动优化器需要积累两次一致的样本后才会用记忆的响应来定步长，前两次仍按默认步长走；复杂风格（曲线、局部蒙版）仍需逐步手动调整。
- 插件重启后会丢失“调色前”的记录与面板历史，此时无法用对比预览或一键回滚，需要用 LightCraft 自带的历史面板。
- 实时模式已验证的边界：一次编辑一张照片、单选状态下操作。同时拖动滑块与插件写入的竞态、Auto Sync 开启时的表现尚未实测。
- 指标是 sRGB 外观下的近似描述，用于引导调整；好不好看，最终由你决定。

## 开发与测试

```powershell
npm test                  # 63 个测试：50 单元 + 13 真实引擎集成（串行执行；当前 63/63 通过）
npm run test:unit         # 仅单元测试（CI 在 Windows + Ubuntu 上运行）
npm run test:integration  # 真实 LightCraft v0.23.0 CLI 集成测试（CI 下载校验后运行）
npm run release:check     # 发布前检查
```

- 集成测试需要 LightCraft v0.23.0 CLI（自动发现，或设置 `LIGHTCRAFT_CLI`）；不可用时会跳过。测试脚本带 `--test-concurrency=1` 串行执行，避免并行启动多个 LightCraft 进程导致内存分配失败。
- 下载并校验 LightCraft：`node scripts/fetch-lightcraft.mjs v0.23.0 .tools`
- 用自己的 RAW 做验收：`node scripts/raw-acceptance.mjs <文件或文件夹>`
- 实时模式验收（只对测试图库运行）：`node scripts/live-acceptance.mjs`

## 许可

本项目采用 **MIT + NO CLAUDE License（MITNC-1.0）**。这是源码可得（source-available）许可，不是 OSI 认证的开源许可。完整条款见 [LICENSE](LICENSE)，上游文本：<https://github.com/the-shop/mitnc>。

LightCraft 是独立的第三方程序（MIT OR Apache-2.0），本项目不包含、不修改其代码，仅通过其 CLI/MCP 调用。详见 [NOTICE](NOTICE) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 发布

- v0.4.4（2026-12-24）：CI 补丁——人像集成测试的 demo 无脸断言同时接受本机有/无 YuNet 模型两种分支；功能与 v0.4.3 相同，建议使用本版。发布说明见 [docs/RELEASE-NOTES-v0.4.4.md](docs/RELEASE-NOTES-v0.4.4.md)。
- v0.4.3（2026-12-24）：面板预览传输隐私修复（快照 v2 只返回 `previews/` 文件路径，Client 用 `workspaceFiles.readBytes` 读取字节，命令回复不含 base64）；CI 改为全量单元测试、发布检查与真实引擎集成测试。本标签的 `engine-contract` CI 因上述测试断言失败，已在 v0.4.4 修复。发布说明见 [docs/RELEASE-NOTES-v0.4.3.md](docs/RELEASE-NOTES-v0.4.3.md)。
- v0.4.2（2026-12-24）：图形面板界面排版与样式优化（宽屏双栏、标题层级、卡片、指标数字、分段控件、callout、按钮）。发布说明见 [docs/RELEASE-NOTES-v0.4.2.md](docs/RELEASE-NOTES-v0.4.2.md)。
- v0.4.1（2026-12-24）：图形面板新增左侧栏「LightCraft 调色」全页面板入口（`sidebar.panellist` + `main`，与「赛博朋克」等全局面板并列）。发布说明见 [docs/RELEASE-NOTES-v0.4.1.md](docs/RELEASE-NOTES-v0.4.1.md)。
- v0.4.0（2026-12-23）：图形面板（右侧「LightCraft 调色」tab + 会话面板入口，只读观测 + 回退到基线/最佳候选）与 AI 看图评审 `grade_ai_review`（默认关闭、只给建议、不改图）。发布说明见 [docs/RELEASE-NOTES-v0.4.0.md](docs/RELEASE-NOTES-v0.4.0.md)。
- v0.3.0（2026-12-23）：人像深度适配：肤色只读测量、人脸定位、肤色保护、局部蒙版、瑕疵/红眼、6 种人像风格、人像工作流与交付导出。发布说明见 [docs/RELEASE-NOTES-v0.3.0.md](docs/RELEASE-NOTES-v0.3.0.md)。
- v0.2.0（2026-12-22）：调前调后对比预览、优化器记住参数响应、实时模式在真实图库上完成验收。变更明细见 [CHANGELOG.md](CHANGELOG.md)。
- v0.1.0：首个公开版本，22 个工具、审美资源库、许可审计。发布说明见 [docs/RELEASE-NOTES-v0.1.0.md](docs/RELEASE-NOTES-v0.1.0.md)。
- 源码：<https://github.com/xiaozixiong/dsh-lightcraft-ai> · 许可审计：[docs/LICENSE-AUDIT.md](docs/LICENSE-AUDIT.md)
