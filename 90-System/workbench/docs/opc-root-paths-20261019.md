<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# PPTX 包内根路径兼容修复

PR142 以 main `842d1cdefd91995fc261682328c0259bbaf4c0cf` 为基线，最终范围仅为 Office 包内关系解析、相关测试和 PR142 精确发布来源登记。原来的归档策略、提示词、响应结构与界面保持基线内容。

普通 PPTX 的 Relationship Target 可以用 `/ppt/...`、`/docProps/...` 表示包内根路径。旧解析器拒绝任意前导 `/`，相同结构的合成包可复现 UNSAFE_OUTPUT。修复允许单斜杠包根路径，并在解析嵌套关系时从包根重新定位。[Microsoft OPC 文档](https://learn.microsoft.com/en-us/dotnet/api/system.io.packaging.package.createrelationship)说明了这种内部目标路径。

继续拒绝 External TargetMode、scheme、`//` authority、反斜杠、编码路径、query/fragment、越界、缺失 part、宏/OLE/ActiveX；ZIP、XML、字节、解压、页面和执行时间限制保持。不执行主动内容，不访问包外资源。

medium 自动放行、结构化 notices 及相关策略已撤出此 PR。原候选 `a4deb2b69140029f85c117b413001424c00d46aa` 完整保存在本地分支 `codex/archive-opc-medium-policy-20261019`，也保留在 PR142 历史中；新提交追加在其后，不强推。日后评估不得把模型自报原因当成语义无冲突的证明。

发布来源仅登记 `142 → codex/fix-opc-notices-20261019`，保留固定 SHA、同树、当前 main、已合并 PR、来源分支及最终读回校验。登记不等于合并或部署。

原 artifact-tool PPTX 字节由根线程协调 Mac，云端仍只完成相同结构的合成包复现。没有调用真实 AI、重传原文件、操作 PNG UNKNOWN、退额或清理生产数据。最终候选的定向验证和 CI 记录在 PR142 描述；不声称完整回归或真实原文件已通过。
