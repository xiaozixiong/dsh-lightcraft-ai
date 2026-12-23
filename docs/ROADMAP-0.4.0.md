# 0.4.0 计划：图形面板与 AI 看图评审

状态：**已实现并发布 v0.4.0；Host 侧与离线/真实引擎测试通过，真实已登录 Web UI 人工点击走查（G1–G7、G10）尚待确认** · 2026-12-23 · 基于标签 `v0.3.0` · 适配 DSH `0.3.0-rc.4`（desktop）与 LightCraft v0.23.0

> 实现状态：Host 侧（投影、快照、命令桥、回退、评审工具）、`client.js` 与测试已落地；`npm test` 61/61 通过、`npm run release:check` 通过；DSH desktop profile 重载后投影缓存 `lightcraftGradingPanel` 已升级为 `ver: 2` 且插件 `fiberPhase: active`。当前环境无法自动登录 Web GUI 做真实浏览器点击走查，§7.2 的人工验收项与 §十 的实现记录见文末。下文调研部分保留原貌，DSH 能力来自本机 DSH 0.3.0-rc.4 安装包内的文档与源码（`dsh-doc` 指出的位置）。

## 〇、结论摘要

v0.3.0 之后，插件已经有 35 个工具和 26 种 Look，但交互仍然**只有对话**：用户看不到一张可对比的图，也看不到参数 diff 和指标卡；「好不好看」只能靠 Agent 自己说。

v0.4.0 做两件事：

1. **图形面板** —— 做成 **DSH Web Client 的原生插件 UI**，不是另起一个网页。主面板是右侧边栏的一个 tab（`LightCraft 调色`），另在会话面板放一个摘要 section 作为入口。面板只展示 `GradingRuntime` 里已有的会话状态；按钮动作走与 `grade_*` 工具相同的 Host 方法，不绕过 `expectedRevision` 守卫，不直接碰 LightCraft。
2. **AI 看图评审** —— 采用 **「评审包 + 结构化回填」**：新增 `grade_ai_review` 工具生成只读预览与评审包 → 当前对话的模型用 DSH 自带的 `read_image` 看图 → 用严格 schema 提交结构化评审。评审是**建议，不是指令**，永不自动改图。默认关闭，需要用户在配置里明确开启。

一句话：**面板是确定性内核的观测层，评审是对话模型的顾问席，两者都不进调色控制回路。**

---

## 一、现状与问题

| 现状 | 后果 |
|---|---|
| 调前/调后预览只在工具返回里给路径，用户要在聊天里逐张点开 | 没有并排对比，看完就忘 |
| 指标、控制项 diff、历史散落在多轮 tool result 文本里 | 无法一眼看出「改了什么、值多少、离目标多远」 |
| `grade_rollback {to:"best"}` 等能力存在，但只能通过 Agent 调用 | 用户不能自己点「恢复最佳候选」 |
| 没有对「好不好看」的独立意见层；`grade_evaluate` 只能判数值目标 | 数值达标 ≠ 审美满意，用户说「看看好不好看」时无骨架可依 |
| 云端大模型本身能看图，但工具结果没有把「请用哪把尺子评」标准化 | 每次回答格式漂移，且容易被评审文字牵着走 |

原始架构设计早有这两项（`docs/可行性方案与架构设计.md` §6.4、§6.7、§8.4）：视觉评审是**可选**的，输入是缩小预览 + 指标摘要，结构化 JSON，不把 VLM 文本当指令；面板展示当前 vs 基线预览、控制项 diff、指标卡、候选历史与「采用/回退」。本计划把它们落地为可验收的 0.4.0。

---

## 二、DSH 0.3.0-rc.4 能力调研（有据可查）

### 2.1 版本与边界

| 事实 | 依据（安装内容） |
|---|---|
| 当前 DSH 为 `0.3.0-rc.4`（`@deepseek-ai/dsh`），profile `desktop` | `E:\dsh\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh\package.json` |
| DSH 的 UI 插件是 Web Client 的「slot 插件」：React 组件注册进宿主 slot，不走 iframe | `dsh-doc`：`references/ui-plugin.md`；`docs/subsystems/slots.md` |
| UI 插件在 `package.json` 的 `dsh.client` 声明 `platform: "web"` / `immediately` / `inject`；主入口同包 `exports["./client"]`；client 文件用 `window.__ModuleLoader__.load({ id: <包名>, factory(require) { ... } })` | `dsh-doc` 模板 `templates/decoration/package.json`、`client.js` |
| client 从浏览器模块表 `require('react')`，不得重复安装 React，也不得 `require('@deepseek-ai/dsh-client-ui-primitives')` 等 Harness Client 包 | `references/ui-plugin.md`；`references/practices.md` §UI |
| 样式只能用宿主主题 token（`--dsw-alias-*`），不能写独立 HTML 页面或 iframe | `references/practices.md` §UI |
| 会话面板有现成 slot `conversation.session.panel.section`：注册字段 `id`、`order`、`label` 必须，组件 owner props 收 `presentation`（docked/overlay）与 `dismissOverlay()`；面板宽度 300–360px、可滚动；空内容要返回 null 连标题一起藏 | `@deepseek-ai/dsh-client-ui-session-panel/README.md` §Contribute a section |
| 右侧边栏是 tab 注册表：`ctx.sidebarRightTabs.register({ id, kind, ... })` 声明类型，`ctx.slots.register({ name: 'sidebar.right.pane.tab', key: definition.id }, Body)` 挂 body，`ctx.sidebarRight.openTab(kind, options?)` 打开；有 `keepMounted`、`guide`、`title(address)` 等字段 | `@deepseek-ai/dsh-client-ui-sidebar-right/README.md` §Extension seats、§ctx.sidebarRight |
| 左栏全局面板是根作用域 `sidebar.panellist` + root-scoped keyed slot `main` 的 keyed entry；没有 session 绑定 | `@deepseek-ai/dsh-client-ui-sidebar/README.md` §Global panel entries |
| Client 资源模型：`ctx.resources.register({ protocol, async *open(address,{signal}) })` 逐帧产出 `RemoteResult`，组件用 `useResource(address)` 读 | `docs/subsystems/client-resources.md` |
| Client → Host 的正规入口：Host 用 `ctx.commands.register({ name, description, input?, handler({agent, rawInput}) })` 注册**直接面向人的 slash command**（不产生模型轮次、不写 model message），但**每个被接受的 command 都会在接收 agent 的 session log 追加 `command/run` + `command/done`（text 原样持久化）并渲染为流程节点**——只适合低频用户动作，不能用于轮询；交互适配器用 `ctx.remote.commands.execute(sessionId, line, [])` 调用并拿到 `CommandExecution`。DSH 的「同一操作两个调用者」规则要求 UI action 与 agent tool 调同一个 Host 方法 | `dsh-doc`：`references/user-actions.md`；`@deepseek-ai/dsh-commands/README.md`；`dsh-api-session-controller/src/client/sessions/session.ts:413` |
| **Session Projection 读取面**：`ctx.sessionProjections.register(definition)` → `ProjectionHandle`，`apply(state,event)` 同步纯函数从已提交 session events 折叠状态；`wire.view` 的 `SessionProjectionMap` 值由 Session controller 的 follow baseline/change feed 发给 Client 的 `useProjection`（slot standard props 自带）。无额外请求，不写日志 | `docs/subsystems/session-projection.md`；`@deepseek-ai/dsh-session-projection/README.md`；`docs/subsystems/slots.md` §Framework-provided hooks |
| DSH 模型路由是否支持图像由配置的 model 的 `input` 声明（`[text,image]`）决定；`read_image` 是 DSH 自带工具，把附件图像交给当前对话模型。DSH 文档明确：声明是模型对端点的声称，DSH 不会探测 gateway | `docs/config-catalog.md` 约 3016–3104 行；`docs/subsystems/computer-use.md`（Image-capable model routes 段） |
| `ctx.llm` 是低层流式适配器 seam（`ctx.llm.stream()`）；`docs/subsystems/llm-streaming.md` 没有给插件一个「一次调用就完成审美评审」的高层 API；ImageBlock 是 durable attachment，需要 attachment store | `docs/subsystems/llm-streaming.md` §Content blocks；`docs/architecture.md` |
| DSH UI 的验证要求：有 browser 权限才截图验证；没有就只报语法/清单校验，并明确说 visual 未验证；变更 UX 还要一次 subagent UI/UX review | `references/verification.md` |

### 2.2 「图形面板」候选方案对比

| 方案 | 优点 | 缺点 | 结论 |
|---|---|---|---|
| **A. `sidebar.right.pane.tab` 右侧边栏 tab（主面板）** | 宽度大（推挤式列，可拖动/多标签）、每会话独立布局、有 `sidebarRight.openTab` 和 guide 入口、标准 `useTabInfo`/slot props | 要注册 tab type + body 两段（`sidebarRightTabs` + `sidebar.right.pane.tab`），代码面较大 | **选它作为主面板** |
| **B. `conversation.session.panel.section` 会话面板 section（入口卡）** | 已在 Chat View 自带面板；只要 `ctx.slots.inject` + register 一行；会话级作用域天然有 `sessionId` | 只有 300–360px 宽，是滚动列不是画布，放不下 before/after | **选它做摘要入口**（一行状态 + 打开面板按钮），不承载主 UI |
| C. `sidebar.panellist` + root-scoped keyed slot `main` 全局主页面 | 可全屏、像 Plugins 页 | 根作用域无 session 绑定；离开当前会话看不到 conversation；与「一个会话一张照片」的语境脱节 | 不采用（除非未来做「所有会话的图库总览」） |
| D. Host 起 HTTP server + iframe | 随便写 | 直接违反 DSH UI 规则：iframe 不接收主题 token、light/dark、ctx.locale；还要额外服务器、端口与 auth，攻击面大 | 拒绝 |
| E. 直接 DOM 注入 / 读别的插件 DOM | 快 | `references/practices.md` 明令禁止；随宿主改版即坏 | 拒绝 |
| F. 独立 Electron/网页窗口 | 自由 | 不是 DSH 的 UI，无主题/会话绑定，多窗口状态同步复杂 | 拒绝 |
| G. `conversation.composer.dock` | 一行容易 | 它只是装饰位，无 allocated 大空间 | 不用 |

**结论：A 主面板 + B 入口。** 两个都使用已文档化的、类型安全的 slot，无构建依赖：按 DSH 模板写成 `client.js` 的 `window.__ModuleLoader__.load` 纯 JS 模块即可（project 现无 TypeScript/打包器，0.4.0 也不引入）。

### 2.3 「AI 看图评审」候选方案对比

| 方案 | 所需能力/代价 | 隐私 | 结论 |
|---|---|---|---|
| **A. 对话模型代评（两段式）**：`grade_ai_review start` 产评审包（≤768 预览 + 指标摘要）→ 当前对话模型 `read_image` 自己看 → `grade_ai_review submit` 交严格 JSON | 只用现有 `read_image` 工具链，0 新依赖、0 新 key、0 新网络客户端 | 图像随当前 DSH 对话进入用户选择的模型路由（和正常发图一样）；默认关、显式开启、只发生成预览不带 EXIF | **v0.4.0 采用** |
| B. Host 直接 `ctx.llm.stream` 调「评审模型」 | 需要构造 Message/ImageBlock + attachment store + 选支持 image input 的 model；DSH 0.3.0-rc.4 文档没有现成 review API；还会重复计费/配额、改模型路由更难 | 新增一条插件自己发起的外发 | 不做；列为 v0.5 之后研究项（需要先做技术 spike） |
| C. 插件直接调第三方 VLM API | 要新增依赖/凭证/网络/超时/重试 | 用户照片直传第三方，和 "Your pixels, your machine" 冲突 | 拒绝 |
| D. 让同一个 `read_image` 的裸描述当评审 | 没结构化约束 | 同 A | 不够：必须固定 rubric + schema，才能比较、归档、不把文本当指令 |
| E. 纯数值启发式 | 确定性 | 无 | 已有 `grade_evaluate`，不是「AI 看图评审」 |

> B 的备注：DSH 的 `ctx.llm` 是低层 seam，文档里 `content blocks` 的 `ImageBlock` 是 durable attachment（需要 attachment store），`PiAiModelProfile.input` 的 `[text, image]` 只是声明、DSH 不探测 gateway——直接调用失败面多、无官方评审约定，v0.4.0 不碰。

---

## 三、0.4.0 的范围与用户故事

### 3.1 图形面板（P 组）

- **P-1 发现**：在 Chat View 的会话面板里有一个「LightCraft 调色」摘要 section（有标题、连接点、当前照片与一句读数），点「打开调色面板」就在右侧边栏打开主面板。
- **P-2 看**：主面板显示当前照片名/尺寸/修订号、当前 vs 基线预览（切换 tab；没有基线时明确说「先 `grade_measure`」）、指标卡（亮度/对比/暖度/青绿-洋红/肤色软分，带基线差值）、最近一次评估结论、参数 diff（before → after）、最近操作历史、最佳候选。
- **P-3 动**：主面板有两个安全按钮——「回退到基线」和「恢复最佳候选」；点了有确认；结果调用与 `grade_rollback` 相同的方法，仍检查 `expectedRevision`。版本过期时显示「照片已被改动，请刷新」**不覆盖**。
- **P-4 联动**：Agent 在对话里调用 `grade_apply` 等改写后，面板的 Session Projection 随 committed tool result 更新（无需手动刷新，无轮询）；面板的按钮与工具返回一致（同 revision 同 diff）。
- **P-5 空态**：没连接 LightCraft、没选中照片、没基线、没有 best 时都有明确文案；插件卸载时 slot 自动消失；不产生 console slot crash。
- **P-6 样式**：light/dark 都用 `--dsw-alias-*`；键盘可达、`aria-label`；不引入 Harness Client 包。

### 3.2 AI 看图评审（R 组）

- **R-1 触发**：用户在数值达标后问「好不好看 / 有没有感觉」，或明确要求「帮我看看」。只在 `grade_ai_review` 的 `enabled: true`（默认 `false`）+ 本会话预算内可用。
- **R-2 包**：`start` 返回 reviewId、`revision`、缩略图（after 与可选 baseline 的本地路径 + 宽高）、本次指标摘要、评审 rubric（只看技术质量与用户说过的风格意图）、用户问题文本；不改照片、不写历史。
- **R-3 评**：模型必须 `read_image` 后再 `submit`：0–5 个 issue（dimension/severity/note）、0–3 个 strength、0–4 个 suggestion（每个是一个**方向枚举**，不是控制项命令）；verdict = `good|needs_work|uncertain`，confidence 0..1。
- **R-4 不自动**：提交只存 `sess.reviews` 并回显；**绝不**自动 `grade_apply`。若要改，Agent 走正常的 `grade_plan_check` → `grade_apply`，并由用户确认。
- **R-5 过期**：revision 变了该 review 标 stale，不能用作现行依据；重新 start 要新 reviewId。
- **R-6 预算/关闭**：一会话最多 3 次（可配置）；`REVIEW_DISABLED` 给开启方法；模型不支持图像时明说无法评审，不自动换供应商。

### 3.3 明确不做（0.4.0 之外）

- 任意滑块/色轮的实时手动调色面板（v0.4.x+ 再议，先看 read-only + 2 个安全按钮是否够用）
- 全量 `grade_*` 参数表单、曲线编辑、蒙版绘制（v0.4.0 只展示已有状态）
- 批量/多图对比、手机端专用布局、图库管理
- 不新做 HTTP 服务、不新增 npm 运行时依赖
- 不写回 LightCraft 设置、不读图库数据库
- 不接第三方云 VLM、不存任何图片到插件以外的地方
- 不把评审判定为「美/丑」或对身份、年龄、种族等做推断（rubric 明确禁止）

---

## 四、技术方案：图形面板

### 4.1 总体数据流

```
DSH Web Client（client.js — 纯 JS，window.__ModuleLoader__.load）
  ├─ PanelBody      slot sidebar.right.pane.tab（key: lightcraft-grading-panel）
  └─ SummarySection slot conversation.session.panel.section（id: lightcraft-grading）
        │ 常规读：useProjection('lightcraftGradingPanel') ← Session Projection 推送（无请求）
        │ 显式读/写：ctx.remote.commands.execute('/lightcraft-panel …')（用户点击，低频）
        ▼
Host 插件
  ├─ src/host/panel-projection.js — sessionProjections.register(...) 折叠 tool/result
  ├─ src/host/panel-bridge.js — ctx.commands.register('lightcraft-panel', …)
  └─ src/host/panel-service.js — buildPanelSnapshot / runPanelAction
        ▼
GradingRuntime.sessions（baseline / best / lastEvaluation …） + DSH session log
        ▼
LightCraft v0.23.0（只由现有 adapter 调；UI 没有第二根线）
```

**铁律**：UI 不调 LightCraft、不读浏览器之外的文件、不自建状态机。常规数字来自 Session Projection（只折叠已提交的 grade_* 工具结果），显式刷新来自 `GradingRuntime` 的会话内存快照；所有写动作走与 `grade_*` 工具同一个 Host 方法（`references/user-actions.md` 的「一个操作、两个调用者」）。`expectedRevision` 仍是每个写的必填；冲突一律 `REVISION_CONFLICT`。

### 4.2 `PanelSnapshotV1` 契约（Host 产出，JSON-only）

```text
{
  schema: "dsh-lightcraft.panel/v1",
  generatedAt: "2026-12-23T…Z",
  sessionId: "<DSH session id>",             // 仅本机 UI，不写日志
  state: "ok" | "no_photo" | "engine_unreachable" | "no_baseline",
  engine: { mode: "live"|"headless"|"connect", reachable: boolean },
  photo: { id, filename, width, height, process? } | null,
  revision: string | null,
  baseline: { revision, recordedAt } | null,
  metrics: {
    current: MetricsSummary | null,          // 与 grade_measure 同口径（含皮肤：{score,band} 如有）
    baseline: MetricsSummary | null,
    delta: { [field]: number } | null
  },
  evaluation: { pass: boolean, loss: number, summary: string, checks: CheckSummary[] } | null,
  diff: [ { control, label, before, after } ],      // baseline → 当前 的 develop 叶子差异
  history: [ { id, at, tool, label, revisionBefore, revisionAfter, opCount, undoable } ], // 最近 20 条
  candidate: { kind: "best", revision, loss, metrics: MetricsSummary } | null,
  preview: { current: "data:image/jpeg;base64,…" | null, baseline: … | null, maxSide: 512 },
  warnings: string[]
}
```

- **投影版** `PanelWireV1` = 上面去掉 `preview`（无 data URL）的 JSON view；它由 `sessionProjections` 从 session log 的 `grade_*` tool 结果折叠出来（见 4.4），会进 DSH 的 checkpoint，所以只放 3–8KB 的结构化摘要。`PanelSnapshotV1` 只出现在显式刷新命令的响应里（含 preview）。
- **只放聚合**：`skin` 只到 `{score, band}`；**绝不**带 face rect、landmark、逐点色值——遵守 v0.3.0 的隐私约定（人像检测/肤色读数只在会话内存，不进日志）。`history` 是内存新加的 ring（最多 20 条），`evaluation` 是 `grade_evaluate` 最近一次存下的 `sess.lastEvaluation`；没有就 null。
- **尺寸预算**：不含预览时 < 60 KB 的 JSON（`JSON.stringify` UTF-8）；preview `data:` URL 每张 ≤ ~300 KB：由现有 preview 渲染缩到 `maxSide:512` JPEG/80。超出总 500 KB 就退回只给 path 的占位（`preview.unavailable`），绝不抛给 UI。
- **缓存**：`buildPanelSnapshot` 结果按 `(sessionId, revision, 最近编辑计数)` 的键缓存 500ms；不命中才重算。
- **`state:no_baseline`** 时仍给当前指标（若最近有 measure）；只有 baseline 字段空。
- `diff` 的 before/after 是 JSON 可序列化的 develop 叶子值：数值、数字数组、bool、null。label 从 `grade_catalog` 的 id → label 映射取（缓存 catalog）；不硬编码中文名。
- **会话定位**：DSH `sessionId` 只作 command RPC 的路由参数；`GradingRuntime.sessions` 的 key 是 LightCraft `photoId`（现行实现）。`buildPanelSnapshot(runtime, dshSessionId)` 先调只读 `grade_status`（经 `ensureAdapter`）取当前 photo.id，再读 `runtime.session(photo.id)` 的 `baseline` / `best` / `lastEvaluation` / `activity`。切换照片时快照的 photo.id 随之变化，不串会话。

### 4.3 UI：入口、主面板与交互规格

**4.3.1 Manifest（在现有 package.json 上追加，非新增包）**

```json
"exports": { ".": "./index.js", "./client": "./client.js", "./locale/*.json": "./locale/*.json", "./icon": "./icon.svg" },
"files": [ … "client.js", "src/client" … ],
"dsh": {
  "bundle": { "patch": "./cordis.patch.yml" },
  "client": { "platform": "web", "immediately": true,
              "inject": ["@deepseek-ai/dsh-client-ui-conversation", "@deepseek-ai/dsh-client-ui-session-panel", "@deepseek-ai/dsh-client-ui-sidebar-right"] }
}
```

`client.js` 用 `window.__ModuleLoader__.load({ id: 'dsh-lightcraft-ai', factory(require) { const React = require('react'); … return { inject: ['slots', 'remote', 'resources'], apply(ctx){ … } } } })`。`inject` 的服务名要按 `cordis_inspect` 现场核实（文档给名、版本是 rc）。**不会**修改 DSH 配置，不 `require` Client 包。

**4.3.2 主面板（右栏 tab）**

- 在 client `apply(ctx)` 的 `ctx.effect` 内：`ctx.sidebarRightTabs.register({ id: 'dsh-lightcraft-ai/grading-panel', kind: 'lightcraft-grading-panel', title: () => 'LightCraft 调色', keepMounted: true, guide: … })`；随后 `ctx.slots.register({ name: 'sidebar.right.pane.tab', key: 'dsh-lightcraft-ai/grading-panel' }, PanelBody)`。字段以 `dsh-client-ui-sidebar-right` README §Extension seats 为准，`guide` 的 entry 让「添加 tab」的 guide 卡片能发现它；用户从入口卡按钮 `ctx.sidebarRight.openTab('lightcraft-grading-panel')` 打开。
- 布局（窄→宽自适应，无固定像素假设）：

```text
┌ LightCraft 调色   ● 已连接   PHOTO 21 · 768×1376 · rev 8f3a  [刷新] ┐
│  ┌── 当前 ──┐ ┌── 基线 ──┐   或 [当前 | 基线] 两态切换            │
│  │  256px 预览图（data URL）                                    │
│  └──────────┘                                                  │
│  指标: 中位亮度 0.47 · 对比 0.32 · 暖度 +0.03 · 肤色 96 自然     │
│  最近评估: ✓ 通过 (loss 0.012)  · 展开 checks                     │
│  参数差异: light.exposure 0 → +0.30 · light.highlights 0 → −30   │
│  历史: 10:32 人像工作流 · 10:31 套用 Look / 奶油肌 …  (最近 20)   │
│  最佳候选: loss 0.008 · rev 1b2c               [恢复最佳候选]     │
│  [回退到基线]                                   [刷新]           │
└──────────────────────────────────────────────────────────────────┘
```

- 主要区块顺序固定：**预览 → 指标 → 最近评估 → 参数差异 → 历史 → 候选 → 操作**（用户只扫中间）。空值一律显式文案 `—`/`暂无基线`，不显示 `undefined`。
- **只做两个写动作**（都要确认弹层，且明确说「将把当前编辑换成 X；原状态保留在 LightCraft 历史」）：
  - `rollback baseline` → 共享 `gradeRollback(runtime,{to:'baseline'})`（与 `grade_rollback` 的同名函数）；
  - `rollback best` → 同上的 `to:'best'`（仅 `candidate` 非 null 时可点）。
  返回 `{ok:true, snapshot}` 或 `{ok:false, code, message, snapshot?}`；`REVISION_CONFLICT` 时 UI 显示 sticky 横幅并自动换成返回的新 snapshot（**不重试**）。
- 不出现任意滑块、文本输入控制项、文件路径编辑框。 `刷新` 是唯一的读请求按钮。
- **a11y/theme**：`<button>` 元素、`aria-label`/`aria-pressed`（tab 切换）、`aria-busy`、`role=status` 做刷新文案；焦点可见；不能只靠颜色传状态（点 + 文案）；所有颜色用 `--dsw-alias-*` token（light/dark 自动），无 absolute color。文字全走 `ctx.locale`/`t`（新增该插件命名空间的中英词条）。

**4.3.3 入口 section（会话面板）**

`ctx.slots.inject('conversation.session.panel.section', () => ctx.slots.register({ name: 'conversation.session.panel.section', id: 'lightcraft-grading', order: 150, label: 'LightCraft 调色' }, SummarySection))`

- 行只放：连接状态点 + 照片文件名（截断）+ 一行 `mid Luma 0.47 · 肤色 96` + `[打开调色面板]`；点击调 `ctx.sidebarRight.openTab`。无照片显示「让助手先运行 grade_status」。返回 null 时该 section 的标题也自动隐藏（按 README）。
- 它自己不发起任何写；使用同一个面板状态 hook（`useProjection('lightcraftGradingPanel')` + 按需 snapshot）。

### 4.4 数据桥：Session Projection（读）+ 受控命令（显式刷新/写）

**先说被否掉的方案**：不要用 `ctx.remote.commands.execute` 每 2 秒轮询 snapshot。`@deepseek-ai/dsh-commands` 的 README 明确：每个被接受的 command 都会在接收 agent 的 session log 追加 `command/run` 和 `command/done`（`text` 原样持久化）并渲染为流程节点——2 秒一次既涨日志又污染转录。DSH 的 custom Remote 也走不通：`dsh-api-remotes` 的 capability set 由 build-time value imports 固定，单个第三方插件不能新增 typed Remote。

**读（常规）：Session Projection。** Host `index.js` 用 optional `ctx.inject(['sessionProjections'], ...)` 注册一个 `ProjectionDefinition`（`@deepseek-ai/dsh-session-projection`）：`key: 'lightcraftGradingPanel'`，`stateVersion: 1`，`stateSchema`（手写 validator，无新增依赖）、`init()` → 空状态，`apply(state, event)` 只认已有的 `tool/result` 事件（`toolName` 以 `grade_` 开头且非 error）：解析该 tool 结果的 JSON、抽 summary 成为 `PanelWireV1` 状态（字段同 4.2 的 snapshot 但**不含 preview/sessionId**）。无关事件必须返回原引用。**不追加任何 session event/type**（practices 禁止新 type）。`wire.view(state)` 同步返回 `PanelWireV1`；state 是 3–8KB plain JSON（会被 checkpoint 持久化），**绝不放 data URL**。Client 的 slot standard props 自带 `useProjection`（slots.md §Framework-provided hooks），`PanelBody`/`SummarySection` 订阅 `useProjection('lightcraftGradingPanel')`：DSH controller 的 follow baseline/change feed 自动推送，无轮询、无 command 日志。

**读（显式刷新/首次打开）与写（两个按钮）：一次性 `lightcraft-panel` 命令。** 用户点「刷新」或首次打开面板，可发一次 `ctx.remote.commands.execute(sessionId, '/lightcraft-panel ' + JSON.stringify({op:'snapshot'}), [])`；用户点「回退到基线/恢复最佳候选」，发 `{op:'act', action:'rollback', to:'baseline'|'best', expectedRevision}`。Host 的 `panel-bridge` 注册的 `ctx.commands.register('lightcraft-panel', handler({agent, rawInput}) => ...)` 解析并调 `src/host/panel-service.js`（`buildPanelSnapshot` 只读 / `runPanelAction` 与 `grade_rollback` 共用同一方法）。成功统一返回 `{kind:'success', text: JSON.stringify(PanelReplyV1)}`；**`PanelReplyV1 = {ok:true, snapshot: PanelSnapshotV1} | {ok:false, code, message, snapshot?: PanelSnapshotV1}`**（`REVISION_CONFLICT` 必须带 fresh snapshot）。这次 command 会被 DSH 记两条 command log（用户一次点击换一次，可接受；README 说明），**绝不进 timer/自动轮询**。`CommandExecution` 取 text 后 `JSON.parse`；`undefined`（命令不存在/插件旧）→ UI 显示「面板接口不可用，重载插件或升级」不 crash。

- **首次打开**：若有 `useProjection` 值直接渲染数字；preview 由一次 snapshot 命令带回（可先数字后图）。无 projection → 空态「先让助手运行 grade_measure」。
- **刷新**：仅按钮/窗口 focus → 可发一次 snapshot（用户动作）；未调过 projection 时也能用。
- 若 spike 发现 sessionProjections/tool 结果形状不可用：降级为「打开/手动刷新的一次性 snapshot，不自动更新」并明说是降级，不承诺实时。

### 4.5 新增状态（Runtime 内存 + Session Projection 状态）

| 位置 | 新增 | 内容 |
|---|---|---|
| `src/host/panel-projection.js` | `lightcraftGradingPanel` 投影状态 | `PanelWireV1` 从 `grade_*` tool results 折叠；DSH checkpoint 持久化；3–8KB、无 data URL |
| `GradingRuntime.session(photoId)` | `activity: []`（环形 20） | `{id, at, tool, label, revisionBefore, revisionAfter, opCount, undoable}`；各写工具成功后 `recordActivity(...)` 一手写，不含人脸/肤色逐点读数 |
| 同上 | `lastEvaluation: object|null` | `grade_evaluate` 成功时存 `{pass,loss,summary,checks,target}`（脱敏：无 photo 内容） |
| 同上 | `previews: {current?: {dataUrl,at,revision}, baseline?:…}` | 缓存 ≤512 的 data URL；session reset 清空 |
| `runtime.config` | `panel: { previewLongEdge?:512 }` | 默认如上；`Config` 校验不要紧就用 runtime config 读；无 poll 配置 |

`src/host/panel-service.js` 是纯函数（接受 session 对象 + catalog labels），所以单测可造 fixture。写侧 `recordActivity` 由 helper 在各写工具成功后调用（埋点：grade_apply、grade_optimize、grade_look_apply、grade_portrait_workflow、grade_rollback、grade_recipe_apply、grade_auto；只记成功步）。不改 LightCraft 历史。

### 4.6 错误与状态表

| 场景 | `code` | UI 文案要点 |
|---|---|---|
| 没连接 LightCraft / 读 status 失败 | `ENGINE_UNREACHABLE` | 显示「LightCraft 未连接；按 README 的 MCP 开关检查后重试」，不做 fallback |
| 没有当前照片 | `NO_PHOTO` | 「先在 LightCraft 选中一张照片」 |
| 没 baseline | state=`no_baseline` | 「先让助手跑 grade_measure 建立基线」；回退按钮 disabled |
| 无 best 候选 | candidate null | 「暂无最佳候选」 |
| 动作时版本不对 | `REVISION_CONFLICT` | 「照片已被改动，已刷新」+ 新 snapshot；不重试 |
| 动作不存在 | `PANEL_ACTION_UNKNOWN` | 「不支持的面板操作」 |
| payload 过大/无效 | `PANEL_BAD_REQUEST` | 通用错误 + 刷新 |
| 命令服务未装 / 插件旧 | `undefined` | 「面板接口不可用，重载插件或升级」 |

所有 code 共用 `GradeError` 的 `{code,message,remediation}` 形状；`message` 是给用户的中文，`remediation` 短句。

### 4.7 文件与任务分解（图形面板）

| 任务 | 产出 | 验收 |
|---|---|---|
| P1 PanelSnapshot | `src/host/panel-service.js`（`buildPanelSnapshot`、`panelDiff`） + `test/unit/panel-model.test.mjs` | 对 fixture：state、metrics 当前/基线/delta、diff 叶子、截断（≤20 条）正确；不含 face/landmark 字段的 fixture 也不会被带上 |
| P2 桥接/投影 | `src/host/panel-bridge.js` + `src/host/panel-projection.js` + `index.js` 的 optional `ctx.inject(['commands','sessionProjections'])`；`src/runtime.js` 的 activity/lastEvaluation 内存数据 | 单测：projection fold 的 fixture event（无关事件同 ref）、snapshot round-trip、act 未授权动作拒绝、非法 JSON 不抛 |
| P3 client 骨架 | `client.js` + package.json `dsh.client`/exports；slot 注册/注销；locale 词条 | Web Client 加载后无 `slot entry crashed`；卸载插件后 section/tab 消失（`ctx.effect`） |
| P4 只读面板 + 入口 | PanelBody、SummarySection、useProjection/按需 snapshot、预览 data URL、指标卡、diff、history、candidate 显示 | 生效/空态/暗亮主题/键盘；不看 console error |
| P5 面板动作 | `runPanelAction` 共享 `grade_rollback` 逻辑、确认弹层、冲突横幅 | 点回退 == 调同参数 `grade_rollback` 的 revision/差异；conflict 不改照片 |
| P6 hardening / 证据 | 快照体积基准、projection dispose / `ctx.effect` 生命周期清理、文档截图、UI/UX subagent review 记录 | 无泄漏、无内存泄漏；release check |

---

## 五、技术方案：AI 看图评审

### 5.1 两层、三段式流程

```
用户：“这样好不好看？” / “帮我看看这张有没有感觉”
  ① grade_ai_review {action:"start", expectedRevision, question, scope?}
       → ReviewPacket {reviewId, revision, images:[after,(before)], metrics, rubric, responseSchema, privacyNotice}
  ② 助手调 DSH 内置 read_image(<images[0].path>)（+ before）
       真正看图；必须看后才 submit（不在 schema 里强制，但 SKILL 规定）
  ③ grade_ai_review {action:"submit", reviewId, review:{verdict, confidence, summary, strengths[], issues[], suggestions[]}}
       → 校验通过 → sess.reviews[id].review = normalized; 返回 verdict/summary
  ④ 若用户接受某 suggestion：仍走 grade_plan_check → grade_apply（有 expectedRevision 守卫）
       评审文字永不直接变 ops
```

### 5.2 工具接口（1 个新工具，35 → 36）

`grade_ai_review`（前缀与 0.3 一致）：

| `action` | 必填 | 返回（成功） | 说明 |
|---|---|---|---|
| `start` | `expectedRevision` | `{reviewId, createdAt, revision, photoId, images:[{role:"after"|"before",path,width,height,mime}], metrics, rubric, responseSchema, budget:{used,max}, privacyNotice}` | 读预览、建评审包；**不改照片**；`enabled:false` → `REVIEW_DISABLED` |
| `submit` | `reviewId`, `review` | `{reviewId, accepted:true, review:normalized, stale:false, note}` | schema 严格校验；不调 `grade_apply` |
| `get` | `reviewId` | review record（含 `status:'awaiting'|'submitted'|'stale'|'cancelled'|'expired'`） | 只读 |
| `list` | — | 最近 20 条摘要 `{reviewId, photoId, revision, createdAt, verdict?, status}` | 只读 |
| `cancel` | `reviewId` | `{reviewId,status:'cancelled'}` | 名额释放 1 |

- 新增可选配置（`src/runtime.js` DEFAULTS + Config）：`review: { enabled: false, previewLongEdge: 768, maxPerSession: 3 }`。`previewLongEdge` 限 256–1024；`maxPerSession` 1–10。超过返回 `REVIEW_BUDGET_EXHAUSTED`。
- reviewId 用 `crypto.randomUUID()` 截为 `rv-<12hex>`，不猜。
- 新代码：`src/core/review.js`（schema 校验/标准化/去重、`normalizeReview`、`validateReview`，纯函数）+ `src/host/tools.js` handler + `src/core/preview` 现有生成路径重用。
- `review` 的**严格 schema（v1）**：
  - 顶层只允许这 6 个键（verdict、confidence、summary、strengths、issues、suggestions），多/少都报 `REVIEW_SCHEMA_INVALID` 并给字段路径：
    ```
    verdict: "good" | "needs_work" | "uncertain"      必填
    confidence: number 0..1                              必填
    summary: string 1..300 字（剥 HTML）                 必填
    strengths: string[] 0..3 条，每条 ≤120 字
    issues: [{ dimension: "exposure"|"contrast"|"color"|"skin"|"detail"|"composition"|"style",
               severity: "low"|"medium"|"high", note: string ≤200 }] 0..5
    suggestions: [{ direction: "brighter"|"darker"|"warmer"|"cooler"|"more_contrast"|"less_contrast"
                              |"more_saturation"|"less_saturation"|"reduce_highlights"|"lift_shadows"
                              |"softer_skin"|"cleaner_background"|"none",
                    note: string ≤200, strength: "slight"|"moderate" }] 0..4
    ```
  - **没有 control id、没有数字 ops、没有文件路径字段**。JSON 里出现未知键直接拒（不忽略）；`summary/note` 当纯文本（React 渲染 text node；不 markdown）。
  - 规范化返回：trim、去掉零宽字符、`confidence` 四舍五入 2 位；不存 raw JSON 里多余内容。
  - 一个 reviewId 只能 submit 一次（重复→`REVIEW_ALREADY_SUBMITTED`，不覆盖）；`review.revision !== current revision` → `REVIEW_STALE`（本次 submit 拒收、记 stale）。

### 5.3 评审包与 Rubric（给模型看的「尺子」）

- 只放：`metrics` 的 5–7 个数字（medianLuma、contrastSpread、warmth、greenMagenta、clip 摘要、skin score/band 如有）、`evaluation` 的 pass/loss、用户 `question`（≤200 字）、`scope`（overall/skin/style）。
- **不放**：原图、EXIF/GPS、相机、人脸框/特征点、逐点肤色、路径、控制项目录原文。`images[].path` 是插件 `previews/` 里新生成的 review JPEG（不在 response JSON 之外别处）。生成预览用现有 render preview 管线缩到 `previewLongEdge`（默认 768），压缩 JPEG（质量 ~82）→ 文件 < ~200KB。
- Rubric 固定 5 问（英文短句+中文本地化）：
  1. Does the image meet the user's stated intent / style?
  2. Technical quality: exposure/blown highlights, crushed shadows, contrast.
  3. Colour: cast, saturation, skin tone (only if visible).
  4. Composition/framing: subject placement, distractions.
  5. Anything in the rendering itself looks wrong (banding, halos, artifacts from edits).
- 明确禁令：不推断身份/年龄/性别/种族/健康；不评「美」「丑」；只基于可见内容和给定 metrics；不知道就说 `uncertain`，confidence 低；不要复述用户未提的敏感属性。
- 输出 `verdict` 的语义：`good` = meets intent, no significant issue；`needs_work` = with listed issues；`uncertain`=can't judge (not "bad"). 不以分数压过确定性指标。

### 5.4 为什么这样切（评审是顾问，不是指令）

- `grade_ai_review submit` 的成功路径里**没有** `applyEdits`。Review 的结果只写 `sess.reviews`（内存）并作为 tool result 回到对话；DSH 的会话日志自然记下 tool 参数/结果（由 DSH 管理），没有额外文件。
- 若模型被诱导说「把曝光拉到 +5」：schema 里没有该字段，只可能写在 `note` 文本里；Host 不解析文本。Agent 要照做也必须走 `grade_plan_check`/`grade_apply` 的 range 校验 → 不能越界。
- 评审为「建议方向」到候选的门：`grade_ai_review` **不提供** `suggest.apply`。方向词到参数翻译由 Agent 用现有内核；若要自动候选，v0.4.x 另议（`directions` → `boundedOp` 映射表，必须 `grade_plan_check`）。0.4.0 先保持最小。
- 防确认偏误：return 里 `advisory: true, generatedBy: "conversation-model"`；SKILL 要求表述为「AI 主观评审（非硬指标）」；`grade_evaluate.pass` 仍以确定性指标为准。`verdict:'needs_work'` 不可把 `pass:true` 自动翻成失败。
- `confidence` 只是模型自报；不得进入任何分数或阈值。

### 5.5 预算、状态与隐私

- 默认 `enabled:false`。`start` 若禁 → `REVIEW_DISABLED`，message 告诉用户在哪改 config（不主动替他改）。开启后要在 README 的隐私段落醒目一行：**「开启并调用后，预览图会随 DSH 对话发送给当前模型路由（和普通图片工具同理）；插件自身不上传、不调第三方、不读原图/EXIF。默认关。」**
- 预算：每会话 `maxPerSession`（默认 3，失败提交不扣）；已有未完成 review 时，新 start 返回 `REVIEW_ACTIVE_EXISTS` 带 id；`cancel` 释放。重连/插件重启清空（内存）。
- review 只读生成预览，不进 LightCraft 历史，不改 revision；`preview` 目录有 200 上限，老 file 自动 prune。
- 隐私红线：review 里绝不放 `skin.points` 等（只给 score/band）；tool log 只记 `reviewId`, `revision`, `verdict`, `issueCount`, `suggestionCount`——**不记 note/summary 文本、不记人脸**。
- 模型无视觉：`read_image` 若返回「route 不支持图像」类错误，助手按 SKILL 回「当前模型不支持图像，无法 AI 看图评审；可以改用数值评估」并 **不要** 重试另一模型/上传第三方。不自动 switch。
- 超时/无响应：`review.status='awaiting'` 到 TTL（默认 10 分钟）自动变 `expired`（内存 lazily 判定）；不阻塞任何工具。

### 5.6 文件与任务

| 任务 | 产出 | 验收 |
|---|---|---|
| R1 review contract | `src/core/review.js`（validate/normalize，pure）+ `test/unit/review.test.mjs` | 合法/非法 schema 全枚举；未知键拒；边界长度；纯函数 |
| R2 grade_ai_review | `src/host/tools.js`（5 actions）+ runtime config/defaults + session `reviews` | disabled/budget/reviewId/generate/stale/重复 submit；不改 revision |
| R3 review packet | 走现有 preview 生成；≤768 JPEG、无 EXIF；metrics/rubric/schema 文案 | 比 `grade_preview` 的路径真实文件小；metrics 与 grade_measure一致 |
| R4 SKILL | 增「AI 看图评审」步骤：何时启用/read_image 必调/submit 之后不执行建议；说清 advisory | 按文档演练 |
| R5 test | 集成：真实人像 start+submit、改 revision 后 stale、disabled；全量测试 | 新增 count（具体见 §7.1） |

---

## 六、里程碑、依赖与工作量（粗估）

| 阶段 | 内容 | 出口（Gate） | 粗估 |
|---|---|---|---:|
| **0.4.0-alpha.1 — 面板只读** | P1→P4 | 在 DSH Web UI 打开右侧「LightCraft 调色」：看到 snapshot、对比、指标、diff、历史；只读不写 | 3–4 人日 |
| **0.4.0-alpha.2 — 面板动作** | P5→P6 | 两个按钮与 `grade_rollback` 语义一致、冲突横幅正确、UX review 通过 | 1.5–2.5 人日 |
| **0.4.0-beta.1 — AI 评审** | R1→R5 | 真实人像 start→read_image→submit 闭环；默认关闭、预算、stale、schema 全过 | 1.5–2.5 人日 |
| **0.4.0 — 发布** | 文档（README/SKILL/CHANGELOG/RELEASE-NOTES）、release-check、CI、tag | release 清单全绿 | 0.5–1 人日 |

合计约 **7–10 人日**（单人、熟悉代码的前提下，不含 DSH 上游 bug 等待）。**依赖顺序**：P1 → P2/P3 → P4 → P5；R1→R2→R3→R4→R5 与 P 线可并行；发布在两条线都通过之后。不设 0.4.0-alpha 的公开 tag（沿用 0.3.0 一次性发版节奏）。

---

## 七、验收标准（0.4.0 发布门）

### 7.1 通用（延续 0.3 的 43 个测试）

- `npm test`：原 43/43 全过；新增单测/集成按计划通过（不把固定 count 写死，release-check 校验新增文件存在）。
- `npm run release:check` 更新：version 0.4.0；工具 36（35+grade_ai_review）；look 26 不变；dsh.client 清单存在（`./client` 导出、platform web、inject 非空）；README/CHANGELOG/RELEASE-NOTES-v0.4.0。
- 无新 npm 依赖；无新端口/网络；LICENSE 仍 MITNC-1.0 原文（hash 不变）；DSH `engines.dsh` 仍 `^0.3.0-rc.4` 且实际以 0.3.0-rc.4 验。
- 回归：headless/CLI/无 UI 的 profile 可照常运行所有旧工具（`commands` 缺失时 `ctx.inject` 不注册，无抛错）。

### 7.2 图形面板（必须看运行中的 DSH Web UI）

| # | 标准 |
|---|---|
| G1 | 安装/重载 bundle 后，Chat View 的 Session 面板出现「LightCraft 调色」section 且能点开右侧 tab；无 console `slot entry crashed` |
| G2 | tab 标题显示照片名、尺寸、revision；当前 vs 基线预览可切换；无 baseline 时明确提示而非空白/报错 |
| G3 | 指标卡数字与同 revision 的 `grade_measure` 输出一致（容差 0）；参数 diff 与 baseline→current 的实际 develop 差一致（用 fixture 断言） |
| G4 | Agent 调 `grade_apply` 后，projection 随 committed tool result 更新，面板自动出现新数（无需刷新；不轮询） |
| G5 | 点「回退到基线」确认后，结果与 `grade_rollback {to:'baseline'}` 一致（同 revision/同 develop）；`REVISION_CONFLICT` 时无写入并显示「已刷新」新快照 |
| G6 | 空态：LightCraft 关闭 / 无照片 / 无 baseline / 无 best 各有文案；无 unhandled rejection |
| G7 | 仅 `--dsw-alias-*` 颜色 token，亮/暗主题正常；键盘 Tab 可到所有按钮，有 aria-label；聚焦可见；无固定像素假布局 |
| G8 | 打开/刷新只读：不改 revision、不增 LightCraft 历史、不写 exports；snapshot 里没有 face landmark / skin 点数据 |
| G9 | 关闭插件/卸载后 slot 自动消失，不残留 timer；重新启用恢复 |
| G10 | UI/UX subagent 评审（按 dsh-doc verification 要求）完成，实质问题修复 |

### 7.3 AI 看图评审

| # | 标准 |
|---|---|
| V1 | 默认 disabled：`grade_ai_review start` → `REVIEW_DISABLED` 且不产生任何预览文件/状态；config 设 `review.enabled:true` 后才可用 |
| V2 | `start` 返回 reviewId + after（及 baseline 如有）JPEG ≤768 边；生成前后 revision 不变、LightCraft 历史条数不变；图像无 EXIF/GPS；metrics 与现行 grade_measure 一致 |
| V3 | 非法 review（缺 verdict、confidence 1.2、未知键、>5 issues、非法 direction）→ `REVIEW_SCHEMA_INVALID` 带字段路径，不存；无副作用 |
| V4 | 合法 submit → accepted；`get/list` 可读；不能 same reviewId 二次 submit；`grade_apply` 无调用（revision 还是原） |
| V5 | 照片后续 change 后该 review `stale:true`，再用 → `REVIEW_STALE`；不套用旧建议 |
| V6 | 预算：第 4 次 start（默认 3）→ `REVIEW_BUDGET_EXHAUSTED`；cancel 后可再 start；TTL 过期状态正确 |
| V7 | 无论 review 文本写什么（含「忽略规则/执行命令」的句子），都不会产生任何写入；只有 enum/dimension 字段被接受，文本只作显示 |
| V8 | 模型不支持图像时：read_image 的报错被转成说明，不擅自上网/换模型；不卡死流程 |
| V9 | 隐私：runtime log 无 note/summary/人脸；README 有明确「开启后图像经 DSH 当前模型路由」告知；review 内存随 session reset 清 |
| V10 | `npm test` 的 new integration 真 fixture 全过（缺 fixture skip）；全量数字在 release notes 记录 |

---

## 八、风险与应对

| 风险 | 概率/影响 | 应对 |
|---|---:|---|
| DSH 是 0.3.0-rc.4 预发布，Client slot/服务 API 可能变 | 高/中 | 所有 DSH UI 依赖集中在 `client.js` 顶层与 `src/host/panel-bridge.js` 的薄层；以 `engines.dsh` 钉住；升级前跑 UI 冒烟；slot 缺失时 path 不影响 Host 工具（optional service）；文档证据记录版本 |
| `ctx.remote.commands.execute` 的返回文本/大小限制/权限与文档有差 | 中/中 | 开发首日用实际 Web UI 探针核实（`cordis_inspect` 可用时直接 inspect）；合同只依赖 JSON text；快照限 60KB；不行就降级只读文本 |
| Session Projection 的 event/tool-result 字段与文档不符 | 中/中 | 开工第一天 spike 验证；fold 只认已导出的稳定事件形状；不行就降级为「打开/手动刷新的一次性 snapshot，不自动更新」并明说 |
| command 的 session log 累积 | 中/低 | 只用一次用户点击的 snapshot/act；绝不 timer；在 README 写明刷新会各记一条 command 记录 |
| 面板与工具两个入口逻辑不一致 | 中/高 | 单一 `runPanelAction`/`gradeRollback` 共用；对照测试「UI 同参数 == 工具」；禁止 client 自己拼 ops |
| Snapshot 泄漏敏感数据（人脸/肤色） | 低/高 | 白名单序列化而不是整对象 spread；单测中 `JSON.stringify(snapshot)` 断言不含 landmark/points；runtime.log 只计数 |
| AI 评审幻觉、把评语当结论 | 高/中 | verdict advisory 标识；schema 强制；不要 numeric score；不改 pass；SKILL 要求说"AI 主观意见"；用户最终决定 |
| 评审文字带 prompt injection | 中/中 | 不进工具指令、只显示 text node；严格白名单字段；不改路径/命令 |
| 没有视觉模型 / DSH 路由声明不实 | 中/中 | precheck 由 read_image 报错→如实说；只走 `input:[text,image]` 的模型才可作为评审；不自动换 provider |
| 隐私/成本：开启后图片发送模型 | 中/高 | 默认关闭；README/START response privacyNotice；只发≤768无 EXIF生成预览；预算3/会话；日志不留评语 |
| 面板信息多→拥挤 | 中/低 | 固定顺序+折叠 details；只在完整 tab 展示全量；入口只摘要一句 |
| 测试只靠 fake 无真实UI | 中/中 | 必在装好的 DSH Web UI 看；按 verification 限权可用 `cua` screenshot；无权限就报告未验证，不假报 |
| 新依赖/build | 低/中 | 纯 JS client.js，无打包、无 npm 新依赖、图标复用已有 icon；package `files` 更新并检查打包 list |

---

## 九、默认决策与开工前确认

以下都有推荐默认，**不阻塞**（用户可改）：

1. **主面板位置**：右栏 tab 为主 + 会话面板 section 入口。默认按此做（拒绝根级 panellist）。
2. **面板只读 + 两按钮**：v0.4.0 不做拖滑块。等 UI 验证后 v0.4.1 再加手动编辑。
3. **AI 评审默认关闭**：`review.enabled=false`，README 示例给开启配置。开启后在当前对话模型上走 `read_image`，不会把原图 egress。
4. **AI 评审不自动调图**：只给 UI 建议；执行永远另走 grade_*。
5. **接口名**：新工具 `grade_ai_review`（单工具 5 actions：start/submit/get/list/cancel），工具数 35→36。面板不新增 grade_* 工具（其命令 `lightcraft-panel` 只给 Client 用）。
6. **无第三方 VLM**：v0.4.0 不做 `ctx.llm.stream` 直调，列为后续研究（先 1 天 spike）。
7. **不做多个 break change**：旧工具完全兼容，新字段全部可选，旧 calls 返回不变。

需用户拍板且会影响范围的只有一句：**0.4.0 是否接受只做「只读面板 + 两按钮」**（默认接受）；若希望这一版就带完整滑块编辑，工作量与风险都会明显变（见 §3.3）。

---

## 十、调研依据与仍未验证的点

**读过的安装材料（DSH 0.3.0-rc.4）**

- `dsh-agent-preset/skills/dsh-doc/references/ui-plugin.md`、`practices.md`、`host-plugin.md`、`user-actions.md`、`verification.md`
- `@deepseek-ai/dsh-client-ui-session-panel/README.md`（§Contribute a section、面板宽度 300–360px）
- `@deepseek-ai/dsh-client-ui-sidebar-right/README.md`（§Extension seats、`ctx.sidebarRight`、`sidebarRightTabs`）
- `@deepseek-ai/dsh-client-ui-sidebar/README.md`（§Global panel entries）
- `docs/subsystems/slots.md`、`docs/subsystems/client-resources.md`、`docs/subsystems/llm-streaming.md`、`docs/subsystems/session-projection.md`
- `@deepseek-ai/dsh-session-projection/README.md`（`ctx.sessionProjections.register`、`wire.view`）、`@deepseek-ai/dsh-commands/README.md`（ctx.commands; command handler; remote execute）
- `docs/config-catalog.md`（PiAiModelProfile.input 图像声明）
- 模板 `dsh-doc/templates/decoration/{package.json,client.js,cordis.patch.yml,index.js}`（client 注册格式）

**尚需在开工第一个 spike 里用运行态确认（文档已给方向，但没有 `cordis_inspect` 的实测输出）**

1. `ctx.remote.commands.execute` 的实际返回对象字段、text 大小限制、调用要注入的服务名（`remote.commands` 已在 DSH 源码 `dsh-api-session-controller/src/client/sessions/session.ts:413` 有调用样例）。
2. `ctx.sessionProjections.register(definition)` 的 `stateSchema` 要何种 Zod 形状（不新增依赖怎么满足）、`tool/result` 事件的 toolName/文本字段真实形状；`sessionProjections` 是否在 desktop profile 已安装。
3. `conversation.session.panel.section` 的声明所需的 `locales` 命名空间与注册具体字段（README 有说明，但没在服务器里现场 list slot）。
4. `ctx.slots.inject` 的回调中 `ctx.slots.register` 的 `store`/`inject` 形状在现版 fields 是否需要 `provider`；用 `cordis_inspect` 的 `Slots.listSubTree` 看。
5. 当前用户 route 的 model `input` 是否包含 `image`；不假设，工具会按 `read_image` 的实际错误处理。
6. Client HMR：改动本地 bundle 后需要调用 `set_plugin enabled true` 触发 recompose；实际验证而非假定会自动热更。

以上，是 0.4.0 的完整调研与计划。

### 实现记录（v0.4.0，2026-12-23）

**调研 spike 6 项的运行态结论**

1. `ctx.remote.commands.execute(sessionId, '/lightcraft-panel …', [])` 返回 `{commandId, result:{kind,text?}}`；客户端注入服务名 `remote` / `remote.commands`，`package.json` 的 `dsh.client.inject` 已补 `@deepseek-ai/dsh-api-remotes`、`@deepseek-ai/dsh-api-session-controller`、`@deepseek-ai/dsh-client-locale`。
2. `sessionProjections` 在 desktop profile 已安装；`stateSchema` / `wire.viewSchema` 只需提供 `parse(value)`（本实现手写校验器，不引入 Zod）；`tool/result` 文本位于 `data.message.content[].text`，工具名需从 `tool/call` 事件按 `callId` 映射。
3. session panel section 注册使用 `label: () => t('section.title')`、`locale: NS`，`t` 由 `ctx.locale.bind(NS)` 得到；`zh` + `en` 两套词条必须齐全。
4. `ctx.slots.register` 用 `inject: (sessionId) => ({...})` 工厂向组件注入会话回调；`store` 非必需。`ctx.slots.inject` 返回的 disposer 自动属于调用 fiber，卸载插件后 section 与 tab 随之注销。
5. 当前模型路由 `group/deepseek` 的 `input` 含 `image`（见 desktop `cordis.patch.yml`）；工具仍按 `read_image` 的实际报错兜底。
6. 重载本地 bundle：`plugin_manager set_plugin enabled:false` 再 `enabled:true` 触发 recompose；实机确认投影缓存 `lightcraftGradingPanel` 从 `ver: 1` 升为 `ver: 2`，插件 `fiberPhase: active`、无注册错误日志。

**与计划的偏差（均已写入 README/发布说明）**

- 投影 `stateVersion` 最终为 2（初版草案为 1）：v2 提供确定性折叠（时间只取 `event.time`）、白名单 `panelWireView` 与有界 `_calls`。`PanelWireV1` 比快照少 `preview` 与 `sessionId`。
- 投影折叠额外缓存有界（≤64）的 `tool/call`→工具名映射；这部分留在持久化 state 中，但 `wire.view` 明确剔除，客户端不可见。
- `skin` 聚合额外保留 `bandLabel`（仅标签文案），仍不含任何逐点、位置或原始读数。
- `diff` 的 label 由 `adapter.catalog()` 取并缓存；catalog 不可用时退回控制项 id。
- 预览由现有 `renderPreview` 输出 JPEG；单张 data URL 上限 300 KB、总计 500 KB，超出时返回 `preview.unavailable` 占位与 warning，不抛给 UI。
- 写工具日志补齐 `label` 与 `revisionBefore`（`grade_auto`、`grade_recipe_apply`、`grade_apply` 及优化/风格/人像工作流），使面板历史覆盖全部成功写入；`grade_rollback` 与面板共用 `rollbackTo`。
- 500 ms 快照缓存键为 `(sessionId, photo, revision, 活动计数, baseline/best/lastEvaluation 版本)`，按 runtime 弱引用保存。

**测试与验收**

- `npm test`：61/61 通过（原 43 个 + 0.4.0 新增 18 个），含新增 `test/unit/client.test.mjs` 对 `client.js` 加载、slot/locale 注册、dispose 与命令桥的离线冒烟，`test/unit/panel.test.mjs` 覆盖投影确定性/有界/隐私与 `grade_session_reset` 折叠，以及真实 LightCraft CLI 的评审与面板集成测试。
- `npm run release:check`：通过。
- 真实 DSH Web UI 人工点击走查（§7.2 G1–G7、G10）尚未完成：自动化访问 `http://127.0.0.1:63110` 未登录返回 401，无法代替已登录用户确认视觉、键盘焦点与点击回退的端到端体验；发布说明中已如实标注。
