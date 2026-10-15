<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 第五路修复与集成基线

源码 **f9398d600bcb565b6e2578ab11fbfd3eb6e0d77e**，开发分支codex/stage2-contracts，已推送。MOBILE-01 内容版本离开保护和 FLOW-CALENDAR-TIMEZONE 已修；L-FLOW-02 的有界reader/DTO契约及待接客户端补丁已固定，客户端仍由并行B路负责，尚未计为整体修复。

IntakePanel把编辑稿、所选任务、待核对操作和文件选择转换为页内实例/版本令牌；文件使用选择次数，不用File空JSON或同名元数据推断身份。Workspace聚合intake/learning令牌，根入口保留contents；普通相同内容取消不重弹，编辑A→B重新给决定，取消保留B且不写入。layout同步登记保护；退役Workspace的迟到cleanup/callback不清新scope保护。完整草稿留在原私有组件，根协调器只收版本令牌。

TasksView的月份、日格、议程、排序、卡片和编辑统一北京时间投影；date-only全天日期不当instant移动。原始ISO及秒/小数不被标题修改重写；实际时间编辑仍走既有北京时间分钟保存契约，SQL/DTO不变。

容量见[独立接口契约](stage7-learning-capacity-contract.md)：完整合法仓储session envelope保守上界10,175,033B，session成功GET单独选10MiB，其它响应仍1MiB。reader渐进fatal UTF-8解码、实际字节上限及cancel检查已验证。根没有修改B的两个独占文件；需在B最终交付后接通[review补丁](patches/stage7-learning-session-reader.patch)，再执行实际HTTP/队列44答案、刷新与同operation重放。

干净f939上正式证据：[索引](evidence/stage7-root-repair.json)。每个child0/signal=null，源码/锁/所捕获依赖前后稳定，0fail/skip/cancel：Node日期/容量/原LeavePrompt/选择器 **32/32**；新整站离开保护 **3/3**；受影响原scope焦点/身份失效 **2/2**；非增量types、定向lint、格式和空STUDY_ROOT构建通过。真实标签/OS/物理手机不在本轮范围；容量10,128,600B极值为Node reader/实际仓储decoder/客户端schema压力验证，不称Worker平台内存或生产数据库认证。

新离开原失败1/1、日历SSR原失败、PR20原日志和初始化探针失败均按实际来源保留。离开baseline使用旧e601应用/构建与b599工作头，树含未跟踪新测试，是明确dirty诊断；第一次preview clean-source设置失败0/3并未进入业务，不算原缺陷。容量第一次探针引用了错误仓储导出名，原bundle失败保留。最终正式验证没有这些setup错误。

四路PR23/24/25/26及旧PR20/21/22在本基线尚未合入，下一步按实际diff有序合并、解冲突、补旧fixture明确model/next_questions，保持新严格校验；只执行新组合受影响接缝，不重复不变整组。unknown占额不改。迁移、生产、真实账号/凭据、模型/付费操作0；权限审计平台阻断未重试。用户称R2/Worker已开通，本环境无Cloudflare只读connector，未取得独立核实结果；不据此认定已接线。
