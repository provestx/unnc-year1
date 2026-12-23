# 1.2.0 前端协作

总线独写本页。基线 main #507 (935c53e6)，旧开发线冻结，仅作参考，保留所有历史。唯一规范 [DESIGN.md](../90-System/workbench/DESIGN.md)。

| 工作树分支 | 独占写入（相对 90-System/workbench） | 交接 |
|---|---|---|
| ui/1.2.0-main | 其余前端、公共导航、全局样式、规范、版本及本页 | 汇总验证、单一 PR 和发布 |
| ui/1.2.0-upload | app/intake、app/materials、tests/ui120-upload* | 上传说明与归档，待交接 |
| ui/1.2.0-practice | app/learning、app/stage2-workspace.tsx、components/practice-upload-card.*、tests/ui120-practice* | 选题和异常批改，待交接 |

各工作树本地提交后报告文件、提交、验证和遗留问题。跨区改动交总线，不碰后端、模型或部署配置。子线不推送、不发布。

## 验收和发布

审计 V2.0 共 3 P1、9 P2、5 P3。先验证 320–768px 上传说明可读、选题标题唯一且开始可达、异常批改无确定判断，再检查桌面、键盘、中断恢复。真实接口与隔离模拟分开记录。当前开发中，未开 PR，未发布。

unnc-year1 已发现 ~/.agents/skills 下 44 个主技能和 15 个子技能。已读取 Impeccable，启动器缓存不可写，直接按项目规范与技能参考执行。
