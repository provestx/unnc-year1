<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 上传、核对草稿、确认归类：可验收演示

这三张图来自当前开发代码的实际 React 页面、隔离本地服务与 D1，一次完成了「选择文件 → 修改待确认草稿 → 确认资料及个人待办」。使用既有合成 PDF 和模拟 AI 草稿；页面明确显示「没有发送真实模型请求」「开发候选·未发布」。本次没有上线或真实模型调用。

| 操作 | 已实现、可从图中核对的结果 | 本次验证范围 |
| --- | --- | --- |
| 选择文件并上传 | 选中 synthetic.pdf；上传入口说明原件私有、未验证内容不能共享。 | 实际页面与本地上传流程，文件是合成样本；不是生产上传。 |
| 核对并修改草稿 | 课程、学年、学期、资料类型、资料标题和所选待办可修改；图中待办标题已经由用户改为 Browser edited synthetic task，尚未确认。 | 表单和服务端流程实际运行；分类及草稿由模拟 AI 提供，不代表真实 DeepSeek 分类效果。 |
| 确认资料与所选待办 | 本地 D1 保存资料及一项个人待办，回读后显示已确认；修改后的标题、私人原件入口和金色 Alice_Demo 贡献者可见。 | 真实隔离 D1 事务/回读和实际 UI；净副本及初始题仍未验证，按钮保持禁用。 |

![选择合成文件](../90-System/workbench/docs/evidence/phase13-visible-demo/01-upload-selected.png)

![修改待确认草稿](../90-System/workbench/docs/evidence/phase13-visible-demo/02-editable-draft.png)

![确认后资料与个人待办](../90-System/workbench/docs/evidence/phase13-visible-demo/03-confirmed-material-task.png)

用户可以依次核对：文件是否先进入核对阶段；分类和待办是否可修改；确认后是否保留修改值并明确显示保存回执；个人原件是否标为私人；没有净化/题目验证时是否仍禁止使用。这是最小核心流程演示，未要求先看内部备份工具。

演示来源提交 `279c31e733d3550d7dd4d39a859c77e6afafafe8`；进程 exit0，源码与依赖前后稳定。完整配置、实际构建、PNG/PDF/依赖 hash 和检查范围见 [manifest](../90-System/workbench/docs/evidence/phase13-visible-demo/manifest.json)。原始拍摄脚本、日志及37项回归证明见 [证据索引](evidence/phase13-core-refusal/index.json)与[完整归档](evidence/phase13-core-refusal/raw.tar.gz)，其中保留前期探针失败和静态检查范围。这是单次核心流程演示。

[CI38511926307](https://github.com/provestx/unnc-year1/actions/runs/38511926307) 已完整通过，实际 checkout 为 `ea90b0f367e137ddb91467d3d4bdd8ebfdca8039`，覆盖所有29个浏览器文件。该轮原件 metadata503 未再现；旧间歇503内部原因仍未知，诊断保留。之后的279c31e仅收紧备份拒绝传播及增加对应回归，两个完整受影响文件37/37与非增量类型通过；上传页面和本次实际 API/harness 仍按单独证据绑定，不用旧 CI 替代后续变更检查。

最后已确认的生产发布是0.5.13；本轮没有将演示的1.0上传、草稿及确认流程部署到生产。真正阻止上线的是：生产账号 UUID/旧主人归属与平台 owner 的可信配置；实际原件/净副本绑定、1.0数据库迁移和服务端装配；经审查的旧数据保护/恢复及发布方案；真实模型接入与具体付费调用批准。需要既有原件/旧版本迁移时，还必须供应原完整上传清单及精确 Fetcher 归属。现有生产和权限安全条件保持。

可后补的是页面展示和说明的打磨，以及尚未供应原 manifest 时不需要的转换器。截图继续复用，无需重跑演示。后续已在开发分支完成限定的 native guard/D1 verifier 与客户端接线，46项实际回归和静态检查通过；[重要节点记录](phase13-native-integration.md)保留成果、限制和下一步。真实资源及全部写者尚未安装，仍不计作生产可用。
