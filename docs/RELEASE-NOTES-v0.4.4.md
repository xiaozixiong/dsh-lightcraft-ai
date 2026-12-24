# dsh-lightcraft-ai v0.4.4

**CI 补丁版。** 功能与 v0.4.3 完全相同（面板预览传输隐私修复、CI 全量测试配置、快照 v2、`workspaceFiles.readBytes`），本版只修复一个在 GitHub Actions 上暴露的、依赖本机人脸模型状态的集成测试断言。

## 背景

v0.4.3 发布后，GitHub Actions 的 `Unit tests (windows-latest)`、`Unit tests (ubuntu-latest)` 与 `release:check` 均通过，但 `LightCraft v0.23.0 contract (Windows)` 的集成测试失败：`portrait workflow on demo (no face) ...` 断言只接受警告包含「未检测到人脸」。本机安装了 YuNet 模型（`%APPDATA%/LightCraft/models/yunet-2023mar/model.onnx`），demo 无脸图走 `none-detected` 分支；GitHub runner 没有模型，同一工具走 `model-missing` 分支并给出「YuNet 人脸模型未安装」警告，因此断言失败。

## 修复

- `test/integration/portrait.test.mjs`: demo 无脸用例接受 `faceStatus` 为 `none-detected` 或 `model-missing`，警告文本接受「未检测到人脸」或「YuNet 人脸模型未安装」；`portrait:false`、`skinTone` 步骤 `run:false` / `skipReason:'no-face'`、`look` 步骤 `skipReason:'no-look-requested'` 断言保持不变。
- 版本号 → 0.4.4：`package.json`、`src/runtime.js`（`PLUGIN_VERSION`）、`client.js` 头注释、`scripts/release-check.mjs`。
- `scripts/release-check.mjs` 增加 v0.4.4 发布说明、README/CHANGELOG 检查与 portrait 测试双分支断言检查。
- 没有修改任何运行时逻辑、`grade_*` 工具、快照协议或 UI。

## 验证

- 本机 `npm test`：63/63 通过（50 单元 + 13 集成，串行，含真实 LightCraft v0.23.0 CLI）。
- 本机 `node --test --test-concurrency=1 test/integration/portrait.test.mjs`：4/4 通过（有 YuNet 模型环境）。
- 模拟无模型环境（将 `APPDATA` 指向空目录）单独运行 demo 无脸用例：1/1 通过。
- `npm run release:check`：通过。
- GitHub Actions：本次推送触发的 `unit`（Windows/Ubuntu）与 `engine-contract`（Windows，真实 LightCraft v0.23.0）结果见仓库 Actions 页面。
- 仍未在真实已登录 DSH Web UI 中人工点击验证预览读取路径（原因同 v0.4.3：本机自动化对 Web GUI 未登录请求返回 401）。

## 升级

从 v0.4.3 升级只需重载插件，无数据迁移。若仍在 v0.4.2 或更早，请直接升级到 v0.4.4（包含 v0.4.3 的预览传输隐私修复）。v0.4.3 的 Git 标签与 GitHub Release 保留作为历史记录，但其 `engine-contract` CI 因上述断言失败；请以 v0.4.4 为准。

## 许可

MIT + NO CLAUDE License（MITNC-1.0），源码可得（source-available）许可，不是 OSI 认证的开源许可。详见 `LICENSE`。LightCraft 是独立的第三方程序（MIT OR Apache-2.0），本项目不包含、不修改其代码。
