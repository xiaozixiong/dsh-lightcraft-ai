# 实时模式验收记录 — 2026-12-22

目标：验证插件通过 `mode: live` 对**正在运行的 LightCraft 真实图库**的写入路径是否安全。此前写入路径只在无头演示图库上跑过。

环境：Windows x64 · LightCraft v0.23.0（桌面应用，ArtCraft Launcher 的 MCP connections 已开启）· dsh-lightcraft-ai 0.2.0 · 测试图库：用户新建，含 2 张照片。

## 结果：7 / 7 通过

| # | 场景 | 做法 | 实测结果 |
|---|---|---|---|
| 1 | 正常写入 | `grade_apply` 把照片 1 的曝光 +0.3 | 曝光变为 0.3；LightCraft 历史记录从 0 条变为 1 条 |
| 2 | 预览对比 | `grade_preview` 对比基线与当前 | 生成调前、调后两张图；历史记录保持 1 条；`revision` 不变 |
| 3 | 冲突检测 | 插件持有旧 `revision` 时，用户在界面手动拖动曝光和对比度 | 写入被 `REVISION_CONFLICT` 拒绝；用户改的值（曝光 0.9、对比度 -25）完整保留 |
| 4 | 多选保护 | 用户选中 2 张照片 | 写入被 `SELECTION_NOT_SINGLE` 拒绝；两张照片参数均未改变 |
| 5 | 切换照片 | 用户切到照片 2 后，要求修改照片 1 | 写入被 `PHOTO_ID_MISMATCH` 拒绝；插件没有改变用户的选中状态 |
| 6 | 界面撤销 | 用户按 Ctrl+Z | 插件读到新的 `revision`，参数与界面一致（曝光 1.79、对比度 -25） |
| 7 | 关闭应用 | 用户完全关闭 LightCraft | `grade_status` 返回 `reachable: false`，错误码 `ENGINE_NOT_RUNNING`，并提示“打开 LightCraft 后重试” |

另外确认：重新打开 LightCraft 后，插件自动恢复连接，读到的状态与关闭前一致。

## 验收中发现并修复的问题

**场景 7 最初未通过。** LightCraft 关闭后，它的 CLI 进程仍然存活，每次调用返回一条"LightCraft isn't running"的工具错误。插件此前把所有工具错误统一归为 `ENGINE_TOOL_ERROR`，没有给出修复建议。

修复：客户端识别这条特定信息，改报 `ENGINE_NOT_RUNNING` 并附上“打开 LightCraft 后重新调用 `grade_status`”的建议。修复后场景 7 通过。

## 观察到的 LightCraft 行为（非插件问题）

- 重开 LightCraft 后撤销栈会清空，这是 LightCraft 自身的行为。插件的 `grade_rollback` 依赖自己记录的会话基线，不受影响；但插件重启后会话基线也会丢失，此时只能靠 LightCraft 的历史面板或手动复位。
- 多选时 `library.state` 的 `active` 指向最后点选的那张，`ids` 包含全部选中项。插件据此判断是否为单选。

## 未覆盖

- Auto Sync 开启时的行为没有测（测试图库未开启该功能）。插件的策略是在非单选时一律拒绝写入，不依赖 Auto Sync 的状态。
- 没有测插件写入过程中用户同时拖动滑块的竞态。`applyEdits` 在写入前后各读一次状态，中途变化会报 `REVISION_CONFLICT`，但这条路径只在无头模式下通过模拟触发过。
- 没有测超过 2 张照片的大图库和 RAW 文件在实时模式下的表现（测试图库只有 2 张 PNG）。

## 复现

```powershell
node scripts/live-acceptance.mjs            # 全部 7 个场景，人工场景会提示操作后等待回车
node scripts/live-acceptance.mjs --auto-only # 只跑场景 1、2
```

请只对测试图库运行。脚本最后会把测试编辑回滚到会话基线。
