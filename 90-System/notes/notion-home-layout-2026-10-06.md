# 学生计划主页排版调整

- 用户要求：优化截图中的主页排版；“今天”继续位于最顶部。
- 状态：synced；2026-10-06 13:08验收。
- 原主页：https://app.notion.com/p/f93d47655ea383edb572818277f34b9b
- 方案：默认字体与小字号；顶部蓝色“今天”入口；课程原生引用分两列；完整课程数据库折叠；任务、弱项、反馈、复盘采用两列浅灰卡片，原数据库显示为可打开的页面入口。
- 数据保留：今天子页、5个原数据库及2个未知copy_indicator块全部保留；不修改课程名称、数据记录、关系和视图条件。

## 验收

- Notion回读：今天子页唯一且位于正文首个标注块；8个原生课程引用分两列；课程数据库位于可展开区域；4个数据库入口位于两列卡片内。
- 原子页、5个数据库及2个未知块URL逐项核对通过。
- Notion客户端截图：默认无衬线字体、小字号与全宽均已确认；两列课程名称在当前窗口完整显示，4张浅灰卡片排列整齐。
- 主页链接及原封面保留；调整前正文如下，可用于恢复。

## 调整前正文

```markdown
<page url="https://app.notion.com/p/3efd47655ea381209e2df7c45395aa58">今天</page>
---
## 📚 课程总览
<database url="https://app.notion.com/p/976d47655ea3830ca67f811cb0879fa1" inline="true" icon="/icons/categories_gray.svg" data-source-url="collection://febd4765-5ea3-8331-8e51-8712968fb9a4">课程</database>
---
## ✅ 作业与截止日期
<span color="gray">按课程集中管理作业和考试；切换到「日历」视图，可以更直观地查看近期截止事项。</span>
<database url="https://app.notion.com/p/9f0d47655ea382e0a35881357dc27121" inline="true" icon="/icons/gradebook_gray.svg" data-source-url="collection://c4ed4765-5ea3-834f-9dc2-8739d683ce21">作业</database>
<unknown url="https://app.notion.com/p/f93d47655ea383edb572818277f34b9b#b68d47655ea3837d900281d7f3ad0a7d" alt="copy_indicator"/>
<unknown url="https://app.notion.com/p/f93d47655ea383edb572818277f34b9b#a62d47655ea3825fbc5e01b4dc360226" alt="copy_indicator"/>
---
## 🎯 薄弱项突破
<database url="https://app.notion.com/p/18577b681a8843ae961182a0328cd661" inline="true" icon="🎯" data-source-url="collection://af4a7754-964d-4a62-942a-8a0bab32cd57">弱项</database>
---
## 📅 每周复盘
<database url="https://app.notion.com/p/bcb54c5f96fe40aea93237322156367a" inline="true" icon="📅" data-source-url="collection://f0b831b1-e65a-4a1b-bf88-e6ce1bb710c5">周复盘</database>
<database url="https://app.notion.com/p/c1014aaa49724cad9234bad76bc00664" inline="true" data-source-url="collection://8cbf1aaf-9828-4ead-9860-f0cfe41c64c5">📝 课后反馈</database>
```
