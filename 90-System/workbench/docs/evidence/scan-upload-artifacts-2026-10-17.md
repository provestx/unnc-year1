<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 扫描 PDF 附件事务验证

- 基线：`9c06f21a24cff562a3f478009148791ee9aa1d32`。本轮修复上传前视觉附件错误关联尚不存在 intake 的外键问题，确认干净页的 `stageCleanArtifact` 路径保持原语义。
- 定向命令：`node --test tests/scan-upload-artifacts.mjs`。官方 Node 24.21.0，7/7 通过，零跳过；真实公开 multipart 路由、隔离原生 Miniflare D1/R2、生产同配置 parser。无外部服务、生产访问或 AI 调用。
- 扫描 PDF 携带恰好 8 MiB 合成 PNG 上传成功：创建 intake 前意图均为 NULL/pending、R2 字节已存在；创建事务后全部正确关联为 temporary。前台解析进入 awaiting_confirmation，未启动识别，daily usage 无新增。
- 部分 R2 写入失败：已写视觉对象仍有 NULL/pending 意图，intake/original/operation 未创建；测试通过既有 orphan claim 显式回收本机对象。
- D1 已提交但响应丢失，以及同一上传操作重放：返回相同回执，无新增 D1 写语句准备、R2 put 或删除。
- 创建结果未知且 operation 回读失败，分别覆盖实际未提交与实际已提交：原件和视觉附件字节均保留，意图维持 pending/temporary，删除为零；已提交场景恢复回读后重放仍无新增写入。
- 同账号同操作并发：两方均写入各自原生 R2 对象后竞争真实 D1 事务，仅一套 intake/original/operation，两个响应指向同一赢家；输家仅删除自己的原件，赢家对象保留，输家视觉对象仍有 NULL/pending 持久意图。
- original 清理、visual 清理先赢时 create 整批回滚；create 先赢时 uncreated-upload 清理拒绝认领。另有 13 组参数化篡改覆盖 owner、ref、state、formal、retention、完整图片 manifest 与句柄，均拒绝且原生 D1/R2 快照不变。
- 本地通过日志：`/tmp/unnc-scan-upload-artifacts-tests.log`，SHA-256 `3b657e70154a5d5a11218ad8162be411f6bb844f0a624e6136bad2862b130bfb`。
- 验证时产品文件 SHA-256：repository `a2f29f0dc93e24cc4ae95db7cd830ee7b0ab623049824c08a128745681fb46fd`；service `ed0fca0fa7836dd333a28a563e7109a46cb42e97b9b7d4ac6e9c4ce7acb21d74`。
- 测试文件 SHA-256：`4ecad411a506d51e7b9d95d576d5c871ad498470ca37273d163417832548a01a`。
- 相邻回归：既有 `stage2-review-recovery` 4/4、图片及普通 PDF 边界 2/2、固定来源发布检查 27/27 通过；空资料构建、tsc、eslint、格式与 diff-check 通过。独立实码审查未发现 P1/P2 阻断。
- 生产 schema 仅只读核对：[run38962425954](https://github.com/provestx/unnc-year1/actions/runs/38962425954) 证实目标表存在、intake 外键可空且无 DEFERRABLE，`rowsWritten=0 / changedDb=false`。这仅证明结构，未做生产扫描上传。
- 限制：这是本地上传、解析及事务安全验证，未证明 OCR/模型恢复，也不解释此前约 22 KB 真实照片的模型故障。本次不追加真实 AI；之前一次额外验收授权已使用，真实照片验收需要另行真人授权。
