<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 小 PNG 返回 HTTP 413：有界诊断

基线：`958a9b3d4916107a2b50c321a69c39edea17889b`。本次只加入本地诊断测试，不修改运行时代码、上传限制、来源注册或发布配置，不调用模型，不查询生产账号暂存与每日上传额度，不要求用户清理资料。

## 已知证据与限制

用户截图显示 CCRT 上传失败：HTTP 413 / INVALID_INPUT，请求 ID `3b3dd22e-26f2-41cb-8f3a-a2b8c3e4a5d0`，手机时间 13:55（北京时间）；未勾选生成习题。照片信息为 `IMG_5593`，PNG，617 KB，1320×2868。没有收到原始 PNG 字节，也没有收到该次请求头、完整请求体或服务端分支日志。

截图所示文件大小和像素数远低于既有 8 MiB / 40 MP 限制，不能继续将原图过大或 MIME 当作根因。此次没有确认截图对应的部署 SHA。合成正向对照成功不代表已重现或解决手机故障。

## 可重复的本地结果

运行：`node --test tests/png-upload-boundaries.mjs`，4/4 通过，无跳过。测试使用 Node Request/FormData、实际客户端与应用 handler、真实临时 D1 和隔离存储；不是生产 Worker/Safari 验收，也不是完整回归。

| 检查 | 观察结果 |
| --- | --- |
| 合成有效 PNG，631808 字节（617 KiB），1320×2868，CCRT，term=other，generateExercises=false | 通过客户端及 multipart 上传，HTTP 200，保存 staged 状态；MIME 为 image/png 或空值都成功 |
| 客户端请求体 | 只有一个 Blob，没有额外 image 字段；multipart 共 632652 / 632667 字节（边界和 MIME 影响开销） |
| 正确数字 Content-Length | 同一个小文件 HTTP 200 |
| 小文件但声明 Content-Length >21 MiB，或合成非法值 invalid / 重复长度列表 | HTTP 413 / INVALID_INPUT；未写存储或 intake。没有证据说明手机发送了这些请求头 |
| 有非零 byteOffset 的 PNG Uint8Array | 正确读为 1320×2868，3785760 像素 |
| 合成 8000×8000 IHDR（专用于拒绝路径，非有效像素数据） | HTTP 413，未写存储 |
| 损坏 PNG chunk CRC / 重复 file 字段 | 均 HTTP 422，未写存储 |
| 小 PNG 的存储 put 抛异常 | HTTP 503 / UNAVAILABLE，retryable=true；未写 intake、未残留对象 |
| 所有测试的模型调用 | 0 |

## 源码核对

- `lib/intake/client.ts` 用 FormData.set 写单个原文件。PNG 不经过 PDF 截图准备；上传客户端没有手动写 multipart Content-Type。
- `cloud/access/identity.ts:stage2BodyLimit` 与 `cloud/stage2-router.ts` 对上传均使用 21 MiB。授权端按真实路由校验；没有落到其他 JSON 路由的 64 KiB 上限。
- `cloud/handler.ts:cloudRequestInMaintenanceEpoch` 先将 `/api/local/v2/` 分发给 stage2，因此旧接口的 160000 字节限制不适用于此上传路由。
- `cloud/stage2-router.ts:boundedBytes` 独立统计真实流字节；Content-Length 只作前置检查。没有为诊断放宽任何一个限制。
- `lib/intake/parsing.ts:pngInspection` 使用 bytes.byteOffset / byteLength，IHDR 宽高为大端读取，尺寸没有明显偏移或字节序错误。原图上传检查不膨胀 IDAT 数据；PNG 的像素限制是图片解析中的 413 分支。
- Content-Length 格式非法时，身份层 `checkBodyLimit` 返回 413，路由层对应语法检查返回 400；现有鉴权顺序使本地上传先观察到 413。这是已确认的错误分类不一致，尚不是手机故障根因，未在本诊断中更改协议。
- 其他异常不会统一变成 413：未知错误映射 503；来源/身份错误使用相应 403，格式及重复字段使用 400/415/422。存储故障的 503 另有实际注入测试。
- intake 的请求 ID 在通用错误响应中生成并回传；现有 learning_timing 只覆盖学习路由，后台 intake 日志不覆盖此次同步上传拒绝。当前没有可用、已授权的该站生产请求日志读取入口，不能凭请求 ID 声称查到了实际拒绝分支。

## 尚未确定

没有重现普通小 PNG 的 HTTP 413。需要该次真实请求的 Content-Length 与实际 body 字节数、PNG IHDR 字节或按请求 ID 定位到的具体拒绝分支，才能区分传输计量、实际文件字节和服务端状态。不能据此推断用户暂存/每日额度超出，也不以查额度或清理资料为下一步要求。

本分支不合并、不发布、不追加发布来源登记。若后续需要新增仅含固定分支代号和数值的上传诊断日志，应独立评估字段和发布范围；不要记录图片、请求体、Cookie、令牌或账号数据。
