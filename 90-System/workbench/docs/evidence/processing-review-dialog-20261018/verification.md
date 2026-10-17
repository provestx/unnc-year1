<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 资料核对悬浮窗验证

基线为已发布main `45c01900d20fe4ccc09c1b65ab2896a4b014fe56`。用户Mac的provestx会话真实复现：按钮enabled，点击后核对区已挂载但top1113px高于727px视口，焦点仍原入口；没有资料提交、归档、待办保存或删除。真实资料正文未进入仓库；现场截图仅本地`review-entry-evidence-20261018/`。

用户随后明确指定改为悬浮窗，替代未发布的滚动定位方案。掌握检测参考图恢复请求又被明确取消，该项无文件修改。

核对区现在是原生dialog，保留唯一IntakePanel及原key；关闭/Escape仅隐藏，再开同一资料保留DOM和编辑。切换另一份资料继续原受保护确认；取消不改状态。隐私门关闭top layer释放inert，并blur浏览器自动恢复到隐藏入口或dialog内的残余焦点；不触碰外部会话控件。业务确认、自动归档、权限、隔离、预算及AI均不变。

实际React组件及CSS的GET-only合成浏览器4/4通过，1280/390/320、20条长列表、:modal与标题focus、窗内滚动、草稿同节点和值保持、同ID不新读、切换保护取消、延迟原生close事件、三隐私门及身份key重置有断言。报告`report.json`为9GET/0写入/0external/0pageErrors；三张截图均为合成fixture，不含真实用户资料。原队列读锁/轮询4/4通过。

旧processing-queue-visual仅把过期按钮文案修为现有文案，未整套执行，不计旧套通过。定向新测试覆盖此次模态行为，不能代替发布后真实点击复测。

最终TypeScript、变更文件ESLint/Prettier、框架构建、diff均通过，日志`/tmp/unnc-review-dialog-final-{typescript,lint,format,build}.log`；实际PR109发布来源登记及完整promotion16/16通过，保留移动main/来源/tree失配拒绝，日志`/tmp/unnc-review-dialog-promotion.log`。源码哈希见`source-hashes.json`。按当前授权不运行GitHub CI、Claude或真实AI，不提交或归档任何用户资料及待办。生产发布及真实弹窗点击结果完成后另记，未执行不计成功。
