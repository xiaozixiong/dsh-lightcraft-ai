# dsh-lightcraft-ai v0.4.0

**图形面板与 AI 看图评审。** v0.4.0 把交互从对话扩展到 DSH Web Client 原生面板，并加入可选的 AI 看图评审。工具从 35 个增至 36 个（新增 `grade_ai_review`），Look 仍为 26 种，旧工具与旧调用方式完全兼容，无新增 npm 依赖。

## 新增

### 图形面板（DSH Web Client 原生插件 UI）

不是另起网页：插件通过 `client.js` 注册到 DSH 现有的 Web Client。

- **会话面板入口**：在会话面板里增加「LightCraft 调色」一行——连接状态点 + 照片文件名（截断）+ `mid Luma 0.47 · 肤色 96` 这样的摘要 + 「打开调色面板」按钮。无照片时提示“让助手先运行 grade_status”。入口只读，不发起写操作。
- **右侧边栏 tab「LightCraft 调色」**：在“添加 tab”的引导页也能发现并打开。面板固定按 **预览 → 指标 → 最近评估 → 参数差异 → 历史 → 候选 → 操作** 的顺序展示：
  - **预览**：当前效果 / 基线两态切换；基线是临时渲染调色前状态，不改 LightCraft 历史。
  - **指标**：中位亮度、对比范围、暖度、绿-洋红、高光 / 阴影裁切、肤色（软参考），带相对基线的 Δ。
  - **最近评估**：确定性评估的通过/待改进、loss 与可展开的检查项。
  - **参数差异**：基线 → 当前的 develop 叶子差异，参数名取自 LightCraft 控制项目录（不是硬编码中文）。
  - **历史**：最近 20 条写操作（时间、工具、标签、步数）。
  - **候选**：最佳候选的 loss 与 revision。
- **只做两个写动作**：「回退到基线」「恢复最佳候选」。都要先看到确认文案（“将把当前编辑换成 X；原状态保留在 LightCraft 历史”）；确认后走与 `grade_rollback` 相同的 Host 方法 `rollbackTo`，带 `expectedRevision` 校验。照片被改动时返回 `REVISION_CONFLICT`：面板出现 sticky 横幅并自动换成返回的新快照，**不重试、不写入**。没有滑块、文本框或路径编辑框；「刷新」是唯一的读请求按钮。
- **空态与错误**：LightCraft 未连接、没选照片、没 baseline、没 best 各有明确文案；预览超限时只显示数字与占位说明；`lightcraft-panel` 命令不存在时提示“面板接口不可用，请重载插件或升级”，不崩溃。
- **无障碍与主题**：只用 `--dsw-alias-*` 颜色 token（亮/暗主题自动适配）；按钮为原生 `<button>`，带 `aria-label` / `aria-pressed` / `aria-busy`，刷新文案用 `role=status`，焦点可见；状态同时用圆点与文字表达，不只靠颜色；全部文案经 `ctx.locale` 提供中英两套词条。

### 数据桥：读用 Session Projection，写走受控命令

- **常规读**：Host 通过可选 `ctx.inject(['sessionProjections'], ...)` 注册投影 `lightcraftGradingPanel`（stateVersion 2）。它纯函数折叠已提交的 `grade_*` 工具结果（`tool/call` 学工具名、`tool/result` 取结果，时间来自 `event.time`，可重放），面板通过 slot 自带 `useProjection` 自动获得更新——**不轮询、不产生 command 日志**。视图不含预览 data URL；肤色只保留聚合字段，绝不含人脸框、特征点或逐点读数；等待中的 call 映射最多 64 条且不进入客户端视图。`grade_session_reset` 会让投影折叠回到无基线状态（清空 baseline、评估、diff、历史、候选，保留当前指标与照片信息）；它不会改写 DSH 已提交的会话事件，也不触碰 LightCraft 历史。
- **显式读 / 写**：面板首次打开与点「刷新」才发一次 `/lightcraft-panel {"op":"snapshot"}`；回退发 `{"op":"act","action":"rollback",...}`。Host 用 `ctx.commands.register('lightcraft-panel', ...)` 注册，且 `recordInput:false`，所以 DSH 会话日志里只有 `command/run` 与 `command/done`，**不记录参数原文**。这是用户一次点击换一次的低频记录，已在 README 说明。
- **快照**：`PanelSnapshotV1` 包含状态、引擎、照片、revision、基线、当前/基线/delta 指标、最近评估、diff、最近 20 条历史、最佳候选、预览与 warnings。预览边长读 `panel.previewLongEdge`（默认 512，范围 128–1024）；每张 data URL ≤ 300 KB、总计 ≤ 500 KB，超出时退回 `preview.unavailable` 占位并附 warning，绝不抛给 UI。500 ms 内的重复读取按 `(session, photo, revision, 活动计数)` 命中内存缓存。`PanelWireV1` 比快照少 preview 与 sessionId。
- **降级**：没有 `sessionProjections` 或 `commands` 的 profile 照常运行全部 `grade_*` 工具，只是不显示面板；面板不可用不影响 Host 工具。

### AI 看图评审：`grade_ai_review`

采用「评审包 + 结构化回填」，是顾问而不是指令：

1. `start { expectedRevision, question?, scope? }`：检查 `review.enabled`（**默认 false**，关闭时直接返回 `REVIEW_DISABLED` 与开启指引，不初始化引擎、不产生预览文件）；通过后生成 ≤768 边的只读 JPEG 预览（如有基线附 before），返回 `reviewId`（`rv-<12hex>`）、图片信息、5–7 个汇总指标、最近评估摘要、固定 5 问 rubric、三条禁令、verdict 语义、严格输出 schema、预算与隐私提示。不改照片、revision 或 LightCraft 历史。
2. 助手调用 DSH 内置 `read_image` 真正看图。若模型路由不支持图像，助手会如实回复“当前模型不支持图像，无法 AI 看图评审；可以改用数值评估”，**不会**换模型或上传到第三方，并取消本次评审释放预算。
3. `submit { reviewId, review }`：严格 schema v1——顶层只允许 `verdict / confidence / summary / strengths / issues / suggestions`，多一个键或少一个必填键都报 `REVIEW_SCHEMA_INVALID` 并带字段路径；`verdict` 为 `good | needs_work | uncertain`；`confidence` 0..1；文本剥零宽字符并 trim；长度与条数按文档上限。一个 `reviewId` 只可提交一次（再提交 `REVIEW_ALREADY_SUBMITTED`）；照片 revision 变化后提交返回 `REVIEW_STALE` 并记 stale。
4. `get { reviewId }` / `list` 只读查看状态（`awaiting / submitted / stale / cancelled / expired`）；`cancel { reviewId }` 释放名额。

约束与保障：

- 评审文本永远只是建议。schema 里没有 control id、数字 ops 或路径；`submit` 成功路径里没有任何 `applyEdits`；文本只作为纯数据返回与记录。若用户接受某方向，仍走 `grade_plan_check → grade_apply` 并带最新 `expectedRevision`。
- 预算默认每会话/每照片最多 3 次 `start`（失败提交不扣），同一时刻只允许一个 awaiting 评审（`REVIEW_ACTIVE_EXISTS` 带 id），TTL 默认 10 分钟惰性过期；全部状态只在插件会话内存，重连/重启/`grade_session_reset` 清空。
- 日志只记 `reviewId`、`revision`、`verdict`、`confidence` 与 issue/suggestion 数量，不记评语文本、不记人脸或肤色逐点读数。

## 隐私与模型

> **AI 看图评审默认关闭。开启并调用后，预览图会随 DSH 对话发送给当前模型路由（和普通图片工具同理）；插件自身不上传、不调第三方、不读原图/EXIF。默认关。**

- 评审包只含插件新生成的 ≤768 边 JPEG 预览（不是原图，无 EXIF/GPS）、汇总指标（5–7 个数字、肤色只到 score/band）、评估 pass/loss 与用户问题；不含相机信息、人脸框、特征点、逐点肤色、文件路径或控制项目录原文。
- 面板投影/快照只含结构化摘要与聚合肤色，不写人脸或逐点读数；预览 data URL 只在显式快照应答里，不进 Session Projection。
- **后续更正（v0.4.3）**：上面「快照」一段关于 data URL 的描述在 v0.4.0–v0.4.2 实际实现中有一个隐私问题——DSH 会把命令结果文本写进会话日志 `command/done`，所以放进 `lightcraft-panel` 快照的预览 data URL 确实被写入了会话日志，而不是只留在内存。v0.4.3 起快照 schema 为 `dsh-lightcraft.panel/v2`，`preview.current` / `preview.baseline` 只返回 `previews/` 内的文件路径，图片字节由 Client 通过 `workspaceFiles.readBytes` 单独读取，不再经过命令回复。v0.4.0–v0.4.2 已写入旧会话日志的历史条目不会被自动清理。本页其余内容保留发布时的原貌。
- 插件不内置第三方 VLM，也不通过 `ctx.llm.stream` 直调模型；评审使用当前对话模型本身。未开启评审时，插件不向任何模型路由发送图片。

## 修正

- `mcp-client.close()` 现在等待子进程真正退出（先关 stdin，1.5 s 后兜底 kill，硬上限 6 s），集成测试清理数据目录时不再因占用报 EPERM。
- `grade_auto`、`grade_recipe_apply`、`grade_apply`、`grade_optimize`、`grade_look_apply`、`grade_portrait_workflow` 的活动日志补齐 `revisionBefore` 与 `label`，使面板历史能记录所有成功写入。
- `grade_ai_review` 在未启用时不再提前创建引擎适配器；生成评审预览后按 200 张上限清理旧预览。
- 修复了早期 `client.js` 草案里不存在的主题 token 与 `inject` 取值问题：现只使用 `--dsw-alias-*`，服务名按 DSH 0.3.0-rc.4 源码核实。

## 验证

- `npm test`：61/61 通过（原有 43 个 + 0.4.0 新增 18 个，其中 3 个是 `client.js` 的离线冒烟），包含真实 LightCraft v0.23.0 CLI 的集成测试。
- `npm run release:check`：通过（version 0.4.0、36 工具、26 Look、client manifest、review 默认关闭、LICENSE 哈希不变、无运行时依赖等）。
- 真实 DSH 0.3.0-rc.4 desktop profile：重载本地插件后，会话投影缓存中已出现 `lightcraftGradingPanel` 且 `ver` 从 1 升到 2，`fiberPhase: active`，无注册错误日志。
- **未在真实 DSH Web UI 中做人工点击走查**：本机自动化对 Web GUI（127.0.0.1:63110）的未登录请求返回 401，无法代替已登录用户确认 tab 视觉、键盘焦点与点击回退的端到端体验。因此计划文档 §7.2 的 G1–G7（尤其 G1、G2、G6、G7、G10）仍需在已登录的 DSH 桌面端按 [ROADMAP-0.4.0.md](ROADMAP-0.4.0.md) 的清单人工过一遍；Host 侧的快照、回退、冲突、投影折叠、隐私与 schema 已由上述自动化测试覆盖。

## 升级

从 v0.3.0 升级不需要迁移数据或改动 LightCraft。重新安装/重载插件即可。面板首次打开时会按需生成新预览；投影 stateVersion 从 1 升到 2，DSH 会重新折叠该会话的投影（旧缓存条目自动忽略）。

- 想用图形面板：确认使用 DSH Web Client（desktop profile 默认带 `sessionProjections` 与 `commands`），在会话面板点「打开调色面板」或右侧边栏添加「LightCraft 调色面板」。
- 想用 AI 看图评审：在插件配置里设置 `review.enabled: true`；默认每会话 3 次，可按需调整 `previewLongEdge`（256–1024）、`maxPerSession`（1–10）、`ttlMinutes`（1–120）。

## 已知限制

- 面板本版只有只读观测与两个回退按钮，没有滑块或手动编辑；参数编辑仍走对话里的 `grade_*` 工具。
- 面板依赖 DSH 0.3.0-rc.4 的 Client 插件接口；DSH 升级后若 slot/服务名变化，需要先跑 UI 冒烟。缺少相关服务的 profile 不显示面板但工具全部可用。
- 每次面板刷新或回退会在 DSH 会话日志记 `command/run` + `command/done`（不含参数原文），这是有意接受的低频成本；不做定时轮询。
- 面板预览受数据 URL 体积预算约束；超出时显示占位而不显示图片。
- AI 看图评审需要当前模型支持图像输入；只在会话内存保存，重启即失；`confidence` 只是模型自报，不进入任何分数或阈值；它不产出参数也不自动改图。
- 面板与评审的界面交互尚未在真实已登录 DSH Web UI 中人工验收（见上文“验证”）。
- 其余已知限制与 v0.3.0 相同：自动人脸检测/找瑕疵依赖 YuNet 模型；LightCraft v0.23.0 无矩形蒙版、导出不放大；肤色评分只是软参考；Auto Sync 与同时拖动滑块的竞态未实测；LightCraft 仍处 alpha。

## 许可

MIT + NO CLAUDE License（MITNC-1.0），源码可得（source-available）许可，不是 OSI 认证的开源许可。详见仓库中的 `LICENSE`。LightCraft 是独立的第三方程序（MIT OR Apache-2.0），本项目不包含、不修改其代码，仅通过其 CLI/MCP 调用。肤色参考数据来自 Monk Skin Tone Scale（CC BY 4.0），出处见 `resources/SOURCES.md`。
