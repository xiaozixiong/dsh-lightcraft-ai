# dsh-lightcraft-ai v0.4.1

**左侧栏直达入口。** 这是根据用户反馈（“入口有点太隐蔽”）做的小版本：v0.4.0 的图形面板入口原本只有会话面板的摘要行和右侧边栏的「添加 tab」引导卡片；v0.4.1 在**左侧导航栏**新增「LightCraft 调色」一行，和「赛博朋克」等全局面板入口并列（排在其后），点开就是全页的调色面板。

## 新增

- **左侧栏全局面板入口**：按 DSH 的 `sidebar.panellist` 图标入口 + 同 id 的 `main` 键控全页面板注册（`id: lightcraft-grading`，`order: 30`，locale label）。左侧栏的「插件」「自动化任务」「赛博朋克」等全局面板旁会多一行「LightCraft 调色」；点击进入与右侧栏 tab 相同的 **预览 → 指标 → 最近评估 → 参数差异 → 历史 → 候选 → 操作** 全页视图，仍是只读观测 + 「回退到基线」「恢复最佳候选」两个确认按钮（共用 `rollbackTo` 与 `expectedRevision`）。
- 全局面板记住进入前屏幕上正在看的会话（订阅 `ctx.sidebarRight.mounted`，只在有值时更新）；没有可用会话时显示「还没有可显示的会话…」提示与「返回对话」按钮（`ctx.layout.selectPanel(null)`）。
- 全局面板没有会话级 `useProjection`：首次挂载与点「刷新」时通过既有 `lightcraft-panel` 快照命令读取一次（不轮询）。
- `dsh.client.inject` 增补 `@deepseek-ai/dsh-client-ui-layout`（用于返回对话的 `selectPanel(null)`）；`PLUGIN_VERSION` → 0.4.1。
- 测试：`npm test` 62/62 通过（61 + 1 个客户端冒烟：sidebar.panellist/main 同 id、记住 on-screen 会话、返回对话、无会话空态）。

## 升级

从 v0.4.0 升级只需重载插件，无数据迁移。原有右侧栏 tab 与会话面板入口保留不变，`grade_*` 工具与数据无改动。

## 已知限制

- 左侧栏全局面板读取的是「最近一个 on-screen 会话」的 id；没有先打开会话时显示提示，点「返回对话」再选一个会话即可。
- 全局面板不订阅 Session Projection（root 作用域没有会话级 `useProjection`），数值在打开与点「刷新」时更新；要实时跟随请用右侧栏「LightCraft 调色」tab。
- 仍无滑块或手动编辑；面板只读观测 + 两个回退按钮。

## 许可

MIT + NO CLAUDE License（MITNC-1.0），源码可得（source-available）许可，不是 OSI 认证的开源许可。详见 `LICENSE`。LightCraft 是独立的第三方程序（MIT OR Apache-2.0），本项目不包含其代码。
