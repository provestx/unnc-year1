# 回忆练习双入口：审查、修复与本机验收

2026-10-09，北京时间；分支 `codex/review-recall-modes`。状态：本机验收通过，待用户确认预览后合并发布。

用户交回 `Gemini-回忆练习双入口-交付包-2026-10-09.zip`。ZIP 校验通过；11 份交付源码与应用 patch.diff 后的内容一致。交付中未附报告提到的 test-recall-modes.mjs、render_ui_and_screenshots.py，因此报告中的测试结论不能作为本机验收依据。用户随后明确要求“你自己修吧”，由 Codex 直接修复。

## 已复现并修复

| 问题 | 修复 |
|---|---|
| 云端 grader/handler 引用 local-workbench.mjs，模块初始化执行 mkdirSync；构建成功，但 Worker 无法启动 | 提取无副作用的 lib/recall.mjs，本机存储初始化不再进入 Worker |
| 多行原题只读取首行，修订中“（1）”被当作外层结束符，小数 1.5 被误拆为编号 | 保留原题续行，仅移除最外层修订括号；编号须从 1 连续递增且不误认小数；仅在 Active recall 范围精确匹配题号 |
| 客户端可在未指定模式时自报题干，小问序号未校验，已保存模式可通过省略字段擦除 | 共享 canonicalSession 从可信题库生成；校验模式、课程、来源周、小问序号及总数；既有草稿模式不可变 |
| 恢复旧追问草稿时先按当前题库验证，题目状态／子问数变化会使旧草稿无法保存 | 既有草稿按可信已存题目、题干及版本冻结，只接收回答和进度更新；并发保存须匹配 updatedAt |
| 全未答提前结束也可能调用模型、改变掌握度；多个小问可能产生不正确的整体掌握判定 | 全未答／全跳过保持状态且不调用模型；部分作答封顶，不增加连续正确；每个原题每轮只产生一个正式结果，保留所有小问原文及未完成部分 |
| 更正 nextStem 后旧 nextQuestions 仍优先 | 更正函数保留云端原判并清除旧结构化小问；有效批改叠加与生成缓存依据同步变化 |
| 云端拆题接口只有报错占位，无实际服务调用 | 复用现有 GRADER 环境与模型，依据服务端资料和最近有效判定生成；JSON 数量／长度／重复校验，D1 按可信依据缓存，并发请求复用，失败可重试；不改变掌握度或创建答题结果 |
| 子入口为没有 href 的 a，键盘不可达；页脚忽略代码块不完整 | 子入口改为原生 button，手机点击后关闭抽屉；版本插件忽略注释与两种 Markdown 围栏，采用首条有效标题 |

两个入口分别提供完整原题检测、漏答／答错要点逐小问追问。首页入口默认掌握检测，旧 WebMCP practice 仍兼容。旧练习保持原题干并标“旧版练习”。页脚显示 v0.3.8。未把 S-030 预览账号并入此分支。

## 实际验证

运行目录 `90-System/workbench/`，Node 24.19；依赖复用本机已有安装。可重跑：

```sh
npm run test:recall
npm exec tsc -- --noEmit --incremental false
CLOUDFLARE_DEPLOY=1 npm run build
```

- 14 组回归全部通过：解析边界、版本标题、伪造输入、冻结草稿、复核更正、签名认证／Origin、过期保存、结束后只读、未答／跳过、部分作答、全对／不会、题级幂等、生成并发／缓存／失败重试、最新判定与快照时间边界。
- 测试使用合成题、临时内存 SQLite 模拟 D1、模拟模型；不调用真实 D1、模型、Notion 或同步 routine。测试加载实际云端 handler，仅替换 DurableObject 基类以支持 Node 测试。
- Cloudflare 构建通过；本机 wrangler dev 使用项目外临时 D1 成功启动。登录页 200，未登录数据 401，签名会话数据 200，两小问保存 200，全未答批改 200、verdict=null、下次复习保持不变。
- 浏览器 1280×900 与 375×812：两个子按钮高 40px、tabIndex=0；375px 下 scrollWidth=clientWidth=375。手机抽屉导航可进入模式并关闭；检测／追问切换分别保留未保存输入；追问保存后刷新、恢复原题干和输入；进入下一小问无即时判定。
- 模型生成与批改仅验证请求结构、可信来源、状态变化及错误处理；未调用真实模型评估语义质量。

本机截图（合成资料）：

- `/Users/provest/Documents/Codex/2026-10-09/recall-modes-desktop.png`
- `/Users/provest/Documents/Codex/2026-10-09/recall-modes-mobile.png`
- `/Users/provest/Documents/Codex/2026-10-09/recall-modes-mobile-menu.png`

确认后执行完整发布，导入 schema 中新增 recall_followups 缓存表；缓存生成接口也可安全创建该表，兼容旧部署。仅 admin 答题结果可上云的现行规则持续生效。
