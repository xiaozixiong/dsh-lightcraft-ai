# dsh-lightcraft-ai v0.4.2

**界面排版与样式优化。** 根据“太简陋了”的反馈，对 v0.4.1 左侧栏全局面板（以及共用的右侧栏 tab / 会话面板）做视觉系统重做，不改任何行为和数据。

## 改了什么

- **页面骨架**：页顶左侧 `LIGHTCRAFT · 全局面板` kicker，右上「← 返回对话」按钮（原底部按钮移上来）；头部改为 22px 标题 + 副标题，状态徽章按成功 / 警告 / 错误语义着色（`data-status`），照片 `#id 文件名 · 宽×高` 与 `rev` 是等宽信息胶囊。
- **宽屏双栏**：`.lcai-panel` 容器宽度 ≥760px 时，`.lcai-layout` 通过 CSS container query 自动变为两栏：主栏 **预览 → 指标 → 最近评估**，侧栏 **参数差异 → 历史 → 最佳候选 → 操作**。右侧栏窄 tab（<760px）退回原单列、原顺序。
- **分区标题**：11px 大写字距 + 左侧 3px 强调色条，层级更清楚。
- **卡片**：12px 圆角、14px 内边距、`--dsw-alias-bg-layer-1`；指标数字 19px 半粗体（tab 等宽），网格列宽下限 132px；指标 Δ 仍轻量显示。
- **预览**：「当前 / 基线」改成分段控件（`lcai-seg`，2px 内圈），图片最大高度 460px 居中，不再贴边。
- **状态条**：无基线 / 未连接等提示改为左侧强调线 callout（`lcai-callout`），不再是普通卡片。
- **按钮**：最小高度 30px、圆角 8px、字重 500、带 background/border 过渡和可见 focus；主按钮仍用主色填充。
- **空态**：「最近评估」空文案从 `—` 改为「暂无评估；先让助手运行 grade_evaluate。」（含英文词条）；新增 `main.kicker` 中英词条。
- 全部仍只用 `--dsw-alias-*` 颜色 token；所有 aria 属性、键盘可达性与 `role=status` 不变。

## 兼容性

- 仅 `client.js`（CSS 字符串与渲染结构）改动；`grade_*` 工具、`lightcraft-panel` 命令、快照 schema、Session Projection 都没动。
- 右侧栏 tab 与会话面板摘要沿用同一套样式，随宽窄自适应。
- 从 v0.4.0 / v0.4.1 重载插件即可，无迁移。

## 验证

- `npm test` 62/62 通过（客户端冒烟含新布局类的源码断言）。
- `npm run release:check` 通过。
- DSH 插件重载（set_plugin enabled false→true）后 `application: applied`；投影缓存 `lightcraftGradingPanel ver:2` 正常。
- 真实已登录 Web UI 的视觉确认由用户截图提供；自动化仍只到离线 DOM 冒烟。
