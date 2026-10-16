<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 过期无草稿任务容量修复

真实只读 [run38953695668](https://github.com/provestx/unnc-year1/actions/runs/38953695668) 发现 provestx 的 5 个活跃名额均为过期 running、没有草稿。此次仅在容量计算中排除严格符合条件的旧任务，不更新旧任务、原件或未知费用，不自动重发、取消或退款。

新建、恢复及所有活跃状态更新在同一 D1 批次使用同一服务端时间与谓词；旧任务晚到草稿仍不能成为第 6 个有效任务。缺少截止、非规范 UTC、持久 unknown 和已有草稿继续占用名额；100 MiB 日字节限制保留。所有账号采用相同规则。

发布前 [run38957961597](https://github.com/provestx/unnc-year1/actions/runs/38957961597) 在真实绑定 D1 单次 SELECT 实测产品原样 SQL：oldActive=5、newActive=0、excludedCount=5，13 项日期语义断言全部符合预期。rowsWritten=0、changedDb=false，见 [安全报告](real-d1-projection.json)。

本地真实隔离 D1/R2 新增测试10/10、既有相关回归67/67通过，类型、lint、格式及diff检查通过。覆盖10并发仅5个新任务、晚到草稿同状态CAS回滚、非法日期、双draft守卫、100MiB以及旧payload/R2字节/费用行不变。独立审查未见P1/P2。

本修复解释 provestx 的容量拒绝，不解释 provest 的 PDF 输出验证失败，也不代表生产 AI 已恢复。GitHub CI 按用户要求跳过；发布由最终固定来源 PR 串行执行，保留完整备份、维护 payload、retain 与租约。
