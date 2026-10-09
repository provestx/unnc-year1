# 给 Gemini 的独立任务提示词：preview 账号

<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

开工前必须先完整阅读 `90-System/notes/gemini-self-review-checklist.md`；如果使用源码 ZIP，必须阅读其中的 `reference/GEMINI-SELF-REVIEW.md` 副本。第一次回复先用不超过 10 行确认真实代码树、基线提交、工作分支、任务边界、验证命令和明确不做的事项，再开始任何工具调用或修改。清单要求不替代本提示词、HANDOFF、`AGENTS.md` 或用户明确要求。

请直接实现附件中的 S-030“预览账号与仅 admin 答题结果可上云”，先读 HANDOFF.md、BASELINE.json 和 reference/AGENTS.readonly.md。本包是新任务；刚才“回忆练习双入口＋页脚版本号”已经在跑，不能取消、重置、覆盖或重做。若在原对话追加，就在当前工作上增量加入；若在新对话做，就开独立分支 codex/preview-account，并标明与旧任务共改的文件，交由学习助手审查整合。

新增用户名 preview 的独立登录，密码以用户最新指定值为准，只从服务端 PREVIEW_PASSWORD_HASH Secret 校验，不硬编码、不复用 admin 凭据。除非用户明确解除限制，否则只有服务端认证的 admin 能提交答案、云端保存／批改和正式入账；preview 回答只留当前页面内存，刷新／退出即清空，禁止云端提交与持久化，不读取 admin 草稿、回答或报告。服务端必须验证签名身份并拒绝越权，不能只隐藏按钮。保留 admin 现有流程和旧 personal 会话／历史记录的明确兼容。

本次版本为 v0.3.9 草稿。请完成代码、边界处理、权限绕过测试、admin 回归、手机／桌面截图和实际测试说明，返回 patch.diff、修改文件包、IMPLEMENTATION.md、TEST-RESULTS.md。不要改 AGENTS.md、不要合并或部署。源码是基线参考，不能整包覆盖正在执行的任务；以 HANDOFF.md 为完整验收依据。
