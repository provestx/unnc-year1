<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 第四轮 CI：原件恢复入口与覆盖补齐

[38380879063](https://github.com/provestx/unnc-year1/actions/runs/38380879063) 是用户批准后的唯一 push，候选/event/实际 checkout 均为 `7ef94808f9cf266deeff35c3f40228ff4d2c3641`，北京时间 18:04:43–18:30:37。文档3/3、runtime207/207、105文件Node1749/1749、类型/lint/格式/构建通过；浏览器29选，实际22执行，前21通过，第22 `stage2-review-recovery` 两项中1pass/1fail，最后7未启动。生产两job skipped。

首个恢复场景108行精确等待“本人原件（可能含笔记，仅本人）”，而当前UI链接文案是“我的私人原件”。实际child status1、signal/spawn error为空，原30秒locator等待失败，不是job或整文件超时。此前丢响应保留对象、resume新UUID、旧编辑副本、一次确认且task/revision匹配、正式任务count1等断言都已通过。定向追踪该UI/调用/断言后，旧文案仅此一处；defaultpreview已包含metadata adapter，没有缺失runtime模式的证据。

上轮14文件前置围绕可信root会话及其恢复消费者，没有追到此独立Stage2恢复文件的最后原件文案断言；这是前置覆盖不足。当前[29行矩阵](evidence/stage7-ci-fourth-repair/stage7-ci-fourth-browser-coverage.json)逐文件列出CI实际结果、本地SHA/配置/依赖与构建证据。第四CI前21文件通过；未执行7文件为maintenance、focus、draft-leave、workspace、material-recovery、private-recovery、material-integration，其中后6有绑定当前业务源码的本地完整证据。此前真实缺口是review失败及maintenance未覆盖，跨环境成功证据并集只有27/29，不把选中29或局部14写作全CI通过。

冻结源码 `d952a954801c46b45cab2767c2f8f8d7dad83fca` 仅修改该恢复测试：使用当前exact链接名称，保留原30s和所有恢复/确认断言；新增originalId与恢复收据一致、同源protected endpoint、preferred=true，以及真正读取200、private/no-store和原PDF字节相同的断言。两preview显式验证本次clean源码SHA。完整review2/2、maintenance1/1、变更测试lint/格式退出0，无skip/cancel、无timeout调整；前后source/config/deps/真实ChromiumELF稳定。两个文件确实分别编译本次源码的React harness，既有85文件cadab产品构建仅为未变上下文；产品、fixture、工作流和锁均未修改，因此无需重建未变产品或重复21已通过消费者。

如今29文件各有明确来源的当前业务源码成功证据，配置和环境分别保留：本地Node24.19/npm11.9/Chromium151，CI Node24.21/npm11.19/下载Chrome156。实际CI安装/构建ZIP contents未取回，不能把本地替代CI环境。上述复用只是防止再次漏项，新的完整CI仍需执行。命令、实际child状态、前后快照、原始CI日志及矩阵hash在[证据索引](evidence/stage7-ci-fourth-repair.json)。

本次run已保存两个GitHub artifact：`regression-provenance-7ef94808f9cf266deeff35c3f40228ff4d2c3641-1`及`isolated-regression-browser-logs`，私有仓库run中保留7天。上传配置包含SHA/依赖/源码和构建hash、选择/退出JSON及隔离合成日志/网络metadata；没有截图目录、整个Worker部署包或真实学习数据库路径。连接器能返回ZIP引用，但执行环境网络不能取回字节，未声称读取内部全部文件，未再配置凭据或继续重试。

用户随后授权修复验证后直接推送和完整CI，不再逐轮确认。生产资源认证/绑定、备份及独立恢复/回滚、原件准备间歇超时未确认根因和平台阻断权限核查仍保留；无生产发布、真实账号修改、Mac控制、新凭据或收费模型调用。
