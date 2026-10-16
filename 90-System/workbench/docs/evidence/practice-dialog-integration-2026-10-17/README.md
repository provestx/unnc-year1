<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 练习页悬浮上传集成验证

集成基线：`31674416f5c604fbd2c53e5ce299575288df7cce`。
展示源码与测试来源：[`413d11250021ec9dd45a4a0ff10b43302eb771a9`](https://github.com/provestx/unnc-year1/commit/413d11250021ec9dd45a4a0ff10b43302eb771a9)。本次 8 个展示源码、native fixture 与 visual 测试均与该提交逐字节一致。

练习页保持练习模块，以单个按钮打开原生 dialog 上传卡片；课程页保留内联上传。关闭、切页及门禁处理保留原编辑器、文件与草稿。未修改 IntakePanel、执行器、鉴权、预算或维护配置。

## 本次定向验证

- Node 24.21.0、Chrome 155.0.8059.82，锁文件 SHA256 `69127438131cea2c2888e420469fc51504e4a7ce46db8960ee4f73d62b4057e6`。
- TypeScript、空 `STUDY_ROOT` 的 cloud 生产构建、改动文件 Prettier 与 `git diff --check` 通过。
- 完整练习/浮层浏览器检查一次通过 **14/14**，见 [原始报告](integrated-dialog-report.json)；报告记录实际基线、未提交状态及产品/测试/构建哈希。
- 覆盖 1280/390/320px、焦点/选区/草稿、真实本地保存、三种关闭方式、两页 FileList 保留、课程草稿拒绝导航、减少动态效果、隐私与维护门禁、未知批改及禁用状态。
- `pageErrors`、`externalRequests`、非受控批改与上传请求均为空；未知/禁用各一次明确受控响应，没有自动重发。

本地隔离 Worker/D1/R2 与合成普通账号；来源识别使用声明的本地模型协议替身。未访问生产或真实 AI，未运行 GitHub CI，不代表生产 AI 已恢复。既有其他测试不重复运行。

## 原始证据保留

完整 [悬浮卡片实现与截图](https://github.com/provestx/unnc-year1/tree/413d11250021ec9dd45a4a0ff10b43302eb771a9/90-System/workbench/docs/evidence/practice-upload-dialog-2026-10-17) 与此前 [练习页截图、811 行焦点报告](https://github.com/provestx/unnc-year1/tree/50b4ceec6fd2bbe7f4dfe6ad56f7e7ee61631abd/90-System/workbench/docs/evidence/practice-ui-2026-10-17) 保留在固定提交，没有删除或改写。当前本地截图与构建日志在 `/tmp/unnc-practice-dialog-integration-evidence/`。

此提交链须完整合并后串行一次发布；中间测试基线不单独发布，也不以最终结果声称中间提交已通过。

发布来源固定为实际 PR63 与 `codex/1.1-practice-dialog-release`；PR61/62、移动 main/head、tree 不同及错误来源均不能借用该入口。追加来源后本地发布相关检查 **27/27** 通过；GitHub CI 仍跳过，现有备份、完整维护设置、私有资产 retain 和共享租约保持。
