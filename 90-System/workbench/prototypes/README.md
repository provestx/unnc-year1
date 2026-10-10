<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 练习记录交互原型（S-034）

直接在浏览器打开 `practice-history.html`，无须安装依赖；也可在本目录运行 `python3 -m http.server 4173`，访问 `http://localhost:4173/practice-history.html`。

原型使用 137 轮人工构造的示例记录，全部只存在页面内存中。课程名称、题目、回答、判定、日期与计数均用于展示布局，不是用户学习记录；不请求业务 API，不使用浏览器持久化存储。

可体验：课程分类、资料周次／模式／状态／日期筛选、题号／题干／知识点搜索、每页 10 轮分页、跨课程范围与完整轮次切换、单题历次作答，以及练习页的未完成记录与最近 3 轮。桌面、手机使用同一页面。详情支持 Escape 关闭。

此版本没有接入 D1／SQLite、真实历史查询、练习作答或批改。137 轮分页只验证交互，不能证明云端历史分页完成。正式实现需求见 `90-System/notes/gemini-handoff-practice-history-2026-10-10.md`。

验证：Python Playwright 使用 `/usr/bin/chromium` 运行实际浏览器检查，覆盖完整翻页到第 137 轮、跨课程范围、课程内搜索隔离、周次／模式／状态筛选、单题回看、练习页最近 3 轮和草稿、Escape 关闭、390px 无横向溢出与页面 JavaScript 错误。截图放在应用被 Git 忽略的 `outputs/practice-history-preview/`。
