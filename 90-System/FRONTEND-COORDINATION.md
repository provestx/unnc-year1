# 网站 1.2.0 前端协调

V2.0 是审计计划名。唯一写入者为前端总线，其他工作线先读本页，再向总线报告变动。协调分支 coordination/frontend-v2 仅同步信息，不发布。

基线 main 935c53e64ebb93b4e9599aed6afc26c28a839bd4。以下代码均在 feat/frontend-v2，路径相对 90-System/workbench。

|任务|负责人|占用范围|进展与交接|
|---|---|---|---|
|UI-01|upload (feat/ui120-upload)|app/intake、上传弹窗样式|处理中，保留原上传接口及回执|
|UI-02|practice (feat/ui120-practice)|练习准备页、移动导航间距|处理中，保留题目选择逻辑|
|UI-03|practice (feat/ui120-practice)|app/learning/GradingReportPage.tsx|处理中，未确认状态优先，异常样本单独验证|
|UI-04|前端总线|公共交互组件、页面与对应测试|待核对，后端契约变动先交接|
|UI-05|前端总线|网站版本元数据|整合时仅更新一次至 1.2.0|

顺序为 P1 → 公共行为与双端回归 → 整合 PR → 授权后按现有 publish 流程发布。暂无 PR、验收证据或生产变更。避开在途 #428、#449、#458、#322，合入前复核差异。
子线基线同上。upload 独占 academic-folio.css、intake 和上传测试；practice 独占 learning、练习专属样式及练习和报告测试；其余共享样式、组件和导航由总线处理。
