# dsh-lightcraft-ai v0.3.0

**人像深度适配。** v0.3.0 让插件能读懂肤色、找到人脸、只调脸不调背景，并把人像调色和一键流程做到可交付。工具从 23 个增至 35 个，Look 从 20 种增至 26 种（新增 6 种人像专用）。

## 新增

### 肤色可测量：`grade_skin_measure`

只读渲染一张预览 PNG，在内存里解码后取额头和两侧脸颊的小块像素作中位数，得到亮度、色相、色度和 0–100 的「自然度」评分（含档位与最近参考色）。也可以传入自己的取样点，或用 `columns` 附带一段横向波形列统计。

- 过曝、欠曝、被裁白的点、有效点不足、没有人脸……都会明确返回 `status: "unavailable"` 加原因，不会给出分数。
- 评分依据是公开的 [Monk Skin Tone Scale](https://skintone.google)（CC BY 4.0）的 10 个参考色，见 `resources/skin-tones.json`；它只是软参考，不代表审美或正确性。
- 全程不改照片、不改历史、不改 revision。

### 人脸定位：`grade_face_detect` / `grade_face_set`

`grade_face_detect` 调用 LightCraft 的 YuNet 检测（`apply:false`），返回归一化脸框、置信度和 5 个特征点（双眼、鼻尖、两个嘴角）。检测结果**只存在插件会话内存**。没有模型时返回 `FACE_MODEL_MISSING` 与手动替代提示，不会崩溃；`grade_face_set` 可以用一个矩形手动指定人脸（无特征点，取样点按矩形估算）。

### 肤色目标与保护

`grade_evaluate` / `grade_optimize` 的 `target` 支持 `skinTone: {luma?, hue?, chroma?, minScore?}` 软目标；肤色不可用时不会引导优化器继续推曝光。`grade_apply`、`grade_optimize`、`grade_look_apply` 新增 `protectSkin: true`：编辑后只读复测肤色，再用红色混合器的小幅修正把亮度/色相/色度拉回编辑前。

### 局部蒙版

`grade_mask_add` / `grade_mask_adjust` / `grade_mask_list` / `grade_mask_delete` 支持椭圆（radial）、线性、亮度范围、颜色范围四种蒙版——LightCraft v0.23.0 **没有矩形蒙版**。取值插件侧校验（越界或未知键会被拒绝，而不是悄悄截断），每次操作一条可撤销记录，蒙版随配方完整往返。蒙版坐标是整图归一化，不受裁剪影响。

### 瑕疵与红眼

- `grade_retouch_blemishes`：默认**只报告**候选位置（`spot.findBlemishes add:false`），候选只是算法猜测——先给用户看，确认后才用 `apply:true` 一次加入修复点（一个可撤销步骤），并返回每个点的 `sourceOffset` 供复核。小脸会明确提示「这张脸太小，无法自动找瑕疵」而不是静默空列表。不要自动去除痣、雀斑等个人特征。
- `grade_retouch_spots`：手动添加 / 移动 / 删除修复点（heal / clone / remove / fill）。`move` 是增量；`points` 在 update 时会被拒绝（引擎会静默忽略它）。
- `grade_retouch_redeye`：可显式给眼睛位置，或从人脸特征点推算两只眼（`fromFace:true`；半径是估算值）。

### 人像风格与工作流

- 新增 6 种人像专用 Look：**清透日常、奶油肌、冷白皮、胶片人像、低调硬光、黑白人像**。每种带 `skinTone` 目标、`suitableSkin` 适用肤色范围和 `avoidFor`；现有 20 种也已标注 `portraitFriendly` / `portraitNote`。`grade_look_recommend` 检测到人脸时返回 `portrait:true` 与「这张图是人像，推荐以下风格」并优先推荐适合人像的风格。
- `grade_portrait_workflow`：测量 → 肤色感知白平衡 → 曝光/高光/阴影（过曝先恢复高光，绝不继续加亮）→ 色彩混合器肤色修正 → 可选人像风格（开启肤色保护）→ 可选轻微纹理柔化 → 前后预览与每步读数、目标达成说明。每个写入都是独立的可撤销交互；没有人脸时只做通用步骤并列出跳过原因。

### 交付导出

`grade_portrait_export` 提供四种预设：头像 1:1（1024）、社交媒体竖图 4:5（1350）、证件照 5:7（1500）、冲印 6 寸 3:2（1800）。根据人脸给出构图裁剪建议（脸中心在画面上方约三分之一、整张脸都在框内），**但不会自动应用**——先返回建议，用户确认后带 `confirm:true` 才导出。裁剪是临时交互（develop、历史、revision 都不变）。成品人脸宽 < 200 像素时提示「脸部偏小，可能不适合放大查看」。

## 隐私与模型

- 人脸检测结果、特征点和肤色读数只存在插件会话内存，不写入配方、导出或日志。
- 自动检测与自动找瑕疵需要 LightCraft 已安装 YuNet 人脸检测模型（MIT，约 232 KB）；插件不下载模型。模型缺失时：换 `grade_face_set` 手动脸框、`grade_retouch_spots` 手动修复点，其余功能不受影响。
- 未安装任何人脸识别模型，也不做身份识别。

## 修正

- 实测发现肤色最有效的是红色混合器（`mixer.red.lum/sat/hue`），橙色混合器在测试人像上没有可测效果；正值的 `mixer.red.hue` 会降低肤色色相。相关方向提示与优化器均按实测方向。
- LightCraft v0.23.0 没有矩形蒙版；线性蒙版不保存 feather；导出 `longEdge` 不会超过裁剪后的原始像素。
- `wb.tint` 正值让 greenMagenta 下降（偏洋红）——优化器方向按实测修正。

## 升级

从 v0.2.0 升级不需要迁移数据。重新安装插件即可。旧会话的内存基线在重启后会丢失（与之前相同）。

## 已知限制

- 自动人脸检测与自动找瑕疵依赖 YuNet 模型，模型缺失时请用手动方式。
- 肤色「自然度」评分只是公开肤色参考下的软参考，不是审美判决。
- 裁剪建议基于正立、未旋转的坐标；带旋转校正的裁剪不自动映射，需要手动给坐标或先重置。
- LightCraft 仍在 alpha，部分 RAW 仅能用内嵌预览显影，导出前请核对成片。

## 许可

MIT + NO CLAUDE License（MITNC-1.0），源码可得许可，不是 OSI 认证的开源许可。详见仓库中的 `LICENSE`。肤色参考数据来自 Monk Skin Tone Scale（CC BY 4.0），出处见 `resources/SOURCES.md`。
