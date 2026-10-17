<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 来源引用最小修正

线上PR112的实际新合成批改耗时83.504秒，返回422/UNSAFE_OUTPUT，服务端failed/returned，原答保留且grade为空。固定只读D1查询39052335816（0bb2a7cf39a1387e7b7d811c7683b15381729e99）一次SELECT、HTTP200、零写入，确认business/grade_source_binding/items.[].sources；身份与来源及域hash匹配均1，实际费用4826micros，模型段28.856秒。两笔旧UNKNOWN及2000000micros预占保留。脱敏结果见同目录JSON，真实会话和截图只保留在本机任务证据目录。

静态learning提示的来源示例固定page:1和unit:page，与image/slide或其他页码来源冲突。本次去掉具体来源值示例，要求按answer.questionId匹配同题并完整复制sources（page、excerptHash、unit及是否缺省保持），严格来源拒绝和其他评分/精细追问规则不变。未保存模型原始响应，因此只能证明引用不匹配，不能断言本次具体错误字段。

基线main f40c2aa包含并发PR113。其新增两个模块级Map仅按materialVersionId缓存，会跨账号复用资格/原件ID；cachedAccess的effect依赖还可能重复资格请求。本次将material-preview.tsx和stage2-workspace.tsx精确恢复到已验收b50227ca版本，仅撤去这批缓存，不改后端鉴权、已验收核对窗或其他界面。

本地prompt合同1/1、严格source comparator1/1、资料展示9/9、TypeScript、定向ESLint/Prettier和diff检查通过。后续最终组合与实际新AI验收结果记录在PR和本机证据，不将本地合成通过或诊断上线称为真实批改成功。

完整最小候选定向46/46与预览浏览器2/2通过（无Worker/AI/外部请求的本地React合成fixture），build通过。日志`/tmp/unnc-source-copy-targeted.log`、`/tmp/unnc-source-copy-preview-browser.log`、`/tmp/unnc-source-copy-build.log`。实际PR为114，补入精确来源后重新执行发布来源16/16通过（`/tmp/unnc-source-copy-final-promotion.log`）；无GitHub CI或Claude。
