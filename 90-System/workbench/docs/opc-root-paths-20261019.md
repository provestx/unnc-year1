<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# PPTX 包内根路径及局部命名空间兼容修复

PR142 以 main `842d1cdefd91995fc261682328c0259bbaf4c0cf` 为基线，最终范围仅为 Office 包内关系解析、相关测试和 PR142 精确发布来源登记。原来的归档策略、提示词、响应结构与界面保持基线内容。

普通 PPTX 的 Relationship Target 可以用 `/ppt/...`、`/docProps/...` 表示包内根路径。旧解析器拒绝任意前导 `/`，相同结构的合成包可复现 UNSAFE_OUTPUT。修复允许单斜杠包根路径，并在解析嵌套关系时从包根重新定位。[Microsoft OPC 文档](https://learn.microsoft.com/en-us/dotnet/api/system.io.packaging.package.createrelationship)说明了这种内部目标路径。

继续拒绝 External TargetMode、scheme、`//` authority、反斜杠、编码路径、query/fragment、越界、缺失 part、宏/OLE/ActiveX；ZIP、XML、字节、解压、页面和执行时间限制保持。不执行主动内容，不访问包外资源。

Mac 对候选 `39b179a7f753ba5d64a8d5e417f0d612f444cfa1` 使用原始 20,236 字节 PPTX 离线复测：已越过包根路径拒绝，但在 `officePages` 的根 `xmlns:r` 要求处返回 INVALID_INPUT。原件 SHA256 为 `16ba51722161f8df6ad7bc06f6ed9b8c3e79c6d7280cf516f3fdd2ffb11c495b`。原件在各 `p:sldId` 自身声明关系命名空间，绘图节点也局部声明 `xmlns:a`，根未声明这些前缀。

后续修复按元素保存继承的命名空间作用域，在前缀实际使用处核对 URI；声明影响自身及子树，不泄漏到兄弟节点，属性顺序不影响声明生效。允许正确的局部声明覆盖未使用的祖先绑定，继续拒绝未声明或伪造的前缀、保留前缀重绑及重复展开属性名。[W3C XML 命名空间作用域规则](https://www.w3.org/TR/xml-names/#scoping)说明这些语义。保持有限的 OOXML 名称支持与原 XML 资源限制，没有引入浏览器 DOM、DTD 或外部实体。

medium 自动放行、结构化 notices 及相关策略已撤出此 PR。原候选 `a4deb2b69140029f85c117b413001424c00d46aa` 完整保存在本地分支 `codex/archive-opc-medium-policy-20261019`，也保留在 PR142 历史中；新提交追加在其后，不强推。日后评估不得把模型自报原因当成语义无冲突的证明。

发布来源仅登记 `142 → codex/fix-opc-notices-20261019`，保留固定 SHA、同树、当前 main、已合并 PR、来源分支及最终读回校验。登记不等于合并或部署。

原 artifact-tool PPTX 字节由根线程协调 Mac，云端完成相同声明结构的失败复现与回归，并覆盖兄弟作用域隔离、伪造绑定、保留前缀和重复属性边界。没有调用真实 AI、重传原文件、操作 PNG UNKNOWN、退额或清理生产数据。最终候选的定向验证和 CI 记录在 PR142 描述；仍须 Mac 用上述原始字节复测新精确 HEAD，未通过前保持草稿、不合并发布。不声称完整回归或真实原文件已通过。
