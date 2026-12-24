# dsh-lightcraft-ai v0.4.3

> 后续：本标签的 `engine-contract` CI 因集成测试断言依赖本机 YuNet 模型而失败（单元测试与发布检查通过）。已在 v0.4.4 修复该测试断言，功能与 v0.4.3 相同；v0.4.3 标签与 Release 保留作为历史记录，建议使用 v0.4.4。

**预览传输隐私修复与 CI 补齐。** 这是复盘 v0.1.0→v0.4.2 之后的 P0/P1 修复版：不改工具、不改 Look 库、不改许可、无新增 npm 依赖。36 个 `grade_*` 工具与 26 种 Look 保持原样。

## 修复了什么

### 1. 面板预览不再进入 DSH 会话日志

复盘时发现一处文档与实现不符：DSH 会把命令结果文本写进会话日志 `command/done`，而 v0.4.0–v0.4.2 的 `lightcraft-panel` 快照把预览图以 base64 data URL 放在命令结果里。实际检查本机旧会话日志（只统计、不输出内容）：10 次 `lightcraft-panel` 的 `command/done` 全部含 `data:image/`，payload 约 0.41 MB。README 当时「预览不落盘到会话日志」的说法是错误的。

v0.4.3 的做法：

- **Host 快照只返回文件引用**：`PANEL_SCHEMA` 升为 `dsh-lightcraft.panel/v2`；`preview.current` / `preview.baseline` 只返回 `<dataRoot>/previews/` 内的绝对文件路径（或 `null`），不再有 `data:image/...;base64,...`。越出 `previews/`、非普通文件、空文件或单张 > 300 KB 一律丢弃并置 `preview.unavailable`；当前与基线合计 > 500 KB 时两者都置空并附 `preview-unavailable` warning。`lightcraft-panel` 的命令回复因此只含结构化元数据。
- **Client 单独读取字节**：新增 `readPreviewBytes`，调用 DSH 的 `remote.workspaceFiles.readBytes(sessionId, path, {}, signal)` 取回 `Uint8Array`，按扩展名包成 `image/jpeg` 或 `image/png` 的 Blob；`PreviewBlock` 在路径变化时读取并 `URL.createObjectURL` 显示，切换/卸载/竞态时 `revokeObjectURL` 并中止请求。读取失败显示「预览读取失败 / Preview could not be read」占位，只显示数字，不崩溃。
- **范围**：右侧栏 tab、左侧栏全局面板、会话摘要入口共用同一读取函数；`dsh.client.inject` 增补 `@deepseek-ai/dsh-api-workspace-files`。
- **历史数据**：v0.4.0–v0.4.2 已写入旧会话日志 `command/done` 的预览 base64 **不会被自动删除**；本版只保证新请求不再写入。如需清理旧日志请按自己的 DSH 数据策略处理。

### 2. CI 真正跑全量测试

- **单元 job（Windows + Ubuntu）**：从只跑 2 个文件 11 个测试，改为 `npm run test:unit`（50 个单元测试）；新增 `node --check client.js` 与 `npm run release:check`。
- **引擎契约 job（Windows）**：仍下载并 SHA256 校验 LightCraft v0.23.0 portable，但从只跑 2 个文件改为 `npm run test:integration`（全部 8 个集成测试文件）。portrait 集成测试在本机缺少人像研究素材时按既有条件跳过，其余用真实 CLI。
- **串行执行**：`npm test` 与 `npm run test:integration` 加 `--test-concurrency=1`。此前并行启动多个 LightCraft 进程时，本机出现过 4 个集成测试报 `memory allocation ... failed`；串行重跑 63/63 通过。

### 3. 发布检查加固

`scripts/release-check.mjs` 新增断言：`PLUGIN_VERSION === package.json version`、`dsh.client.inject` 含 `@deepseek-ai/dsh-api-workspace-files`、client 通过 `readBytes` 读取且无 `data:image`/base64 字面量、panel service 不再生成 data URL、README/CHANGELOG/0.4.0 发布说明已更正、CI 全量覆盖。版本检查更新为 0.4.3。

## 兼容性

- 快照 schema 由 `dsh-lightcraft.panel/v1` 升为 `v2`；这是插件内部 Client↔Host 协议，两侧同版发布，无需迁移数据。Session Projection（`lightcraftGradingPanel`，stateVersion 2）不变，仍不含任何预览字段。
- `lightcraft-panel` 命令仍只在首次打开、点「刷新」或回退时调用，不轮询；`recordInput:false` 不变，`command/run` 仍不含参数。唯一变化是 `command/done` 的结果文本不再含图片字节。
- 两个回退按钮仍走同一 `rollbackTo` + `expectedRevision` 守卫；`REVISION_CONFLICT` 仍只更新快照并显示横幅，不重试。没有滑块、文本输入框或路径编辑。
- 主题仍只用 `--dsw-alias-*` token；所有 a11y 属性、原生按钮、`role=status`、中英词典键集合不变。

## 验证

- `npm test`：63/63 通过（50 单元 + 13 集成，串行，含真实 LightCraft v0.23.0 CLI）。
- 新增/更新的关键回归：
  - 单元：快照只返回 `previews/` 内绝对路径，`preview.current`/`preview.baseline` 正确；`previews/` 之外的路径被拒绝并置 `preview.unavailable`；`handlePanelCommand` 的 snapshot 回复不含 `data:image` 与 `base64`、长度 < 20 KB、wire view 无 `preview`；客户端 `readPreview` 的 JPEG/PNG MIME、`(sessionId, path, {}, signal)` 参数透传、失败/空数据/空路径/缺少 remote 分支。
  - 集成：快照 schema 为 `dsh-lightcraft.panel/v2`，当前与基线预览均为 `previews/` 内存在的文件；snapshot 与 act 的命令回复均不含 `data:image` / `base64`。
- `node --check client.js` 通过；`npm run release:check` 通过（见发布记录）。
- DSH desktop profile 重载本地插件后，投影缓存 `lightcraftGradingPanel` 仍为 `ver: 2`。
- **未在真实已登录 DSH Web UI 中人工点击验证新预览读取路径**：本机自动化对 Web GUI 的未登录请求返回 401，无法代替已登录用户确认 `workspaceFiles.readBytes` 取回字节后 Blob URL 实际渲染、切换与键盘体验。Client 读取逻辑、失败占位与资源释放由离线单元测试覆盖；Host 回复不含图片字节由单元与真实引擎集成测试覆盖。若真实 UI 中预览显示「预览读取失败」，请把 DSH 版本与现象反馈到 Issues。

## 升级

从 v0.4.2 重载/重新安装插件即可，无需迁移数据或改动 LightCraft。若只升级 Host 而不重载 Client，旧 Client 会把文件路径当成图片地址，预览无法显示（数字与回退仍可用），因此请确认插件前后端一起重载。

## 许可

MIT + NO CLAUDE License（MITNC-1.0），源码可得（source-available）许可，不是 OSI 认证的开源许可。详见仓库中的 `LICENSE`。LightCraft 是独立的第三方程序（MIT OR Apache-2.0），本项目不包含、不修改其代码，仅通过其 CLI/MCP 调用。
