<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 原图上传大小边界验证

- 基线：`e91ddc5310e4f0ef63f998618b5d7738101015ca`；实际验证的产品提交：`aec826d98821cdb7f8a42fa80064749fec3d400c`。产品仅增加 6 行，在客户端及服务端提前拒绝超过 8 MiB 的 PNG/JPEG 原图。
- 定向测试：`node --test tests/image-upload-limit.mjs`，2/2 通过，零跳过；使用官方 Node 24.21.0、真实公开 multipart 路由及隔离 Miniflare D1/R2。模型调用为零，无生产访问。
- 客户端：超限图片零 fetch，包括空 MIME 和大写扩展名；恰好 8 MiB 原图允许发送；PDF/DOCX/PPTX 保持 20 MiB；扫描图片组恰好 8 MiB 可发送、超限不发送。
- 服务端：合成 PNG 8 MiB + 85 字节、JPEG 8 MiB + 1 字节均返回 413，intake、artifact、operation、original、model、daily usage 行及原生 R2 对象/put 计数不变。恰好 8 MiB 的 PNG/JPEG 上传成功；PDF 恰好 20 MiB 成功、超出 1 字节拒绝。扫描图片组超过 8 MiB 保持既有 422 拒绝且无副作用。
- 限制：仅验证上传边界，未执行 OCR/AI；不能解释此前约 22 KB 照片的故障，真实照片尚未验收。
- 独立阻断：扫描 PDF 携带恰好 8 MiB 图片的服务端正向验证返回 503，未记为通过。`service.upload` 在创建 intake 前调用 `stageCleanArtifact`，后者插入引用该 intake 的外键行；本轮未修改此既有路径。失败测试源副本和实际失败日志保留于 `/tmp/unnc-image-upload-limit-before-fk.mjs`、`/tmp/unnc-image-upload-limit-before-fk.log`。
- 通过日志：`/tmp/unnc-image-upload-limit-tests.log`，SHA-256 `7e9500c26797520606d47023aaf11aedeedafcf080f16ba233f7fe5fd72211bf`。
- 测试文件 SHA-256：`af9a665779d5b08c368a648228c1434608ec30f61af31456966757855dd755fb`。
- 集成后的空 STUDY_ROOT cloud 构建与发布相关本地27/27检查通过，零skip；固定来源为实际PR66与`codex/1.1-image-upload-limit`，保留main/head/tree、备份、完整维护payload、retain和study租约。GitHub CI按用户要求跳过，不运行新的真实模型验收。
