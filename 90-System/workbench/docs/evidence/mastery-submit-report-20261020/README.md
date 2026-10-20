<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 掌握检测提交后立即进入报告

有效回答保存并收到服务端批改受理回执后，掌握检测立即进入独立报告路由。报告显示等待、批改中、保存中、完成、失败或结果待确认；反馈完成后在原页显示五部分内容。离开作答页后的迟到回执不会打断其他作答。

## 实现边界与共享接口

- `onViewReport(sessionId, operationId?)` 和报告 URL 的可选 UUID `rop` 将页面绑定到本次受理操作，避免旧缓存冒充本轮结果。旧报告链接仍有效。
- `app/page.tsx`、`app/stage2-workspace.tsx`、`lib/workbench-state.mjs` 是与其他界面任务共享的文件；未改资料页布局、精细追问面板或字体。
- 仅掌握检测发送 `X-Learning-Execution: background`；原有调用默认行为保留。服务端先原子保存批改操作，再通过现有 RoutineFire 命名空间的独立持久 alarm 执行，现有分钟 cron 补偿遗漏唤醒。上传 alarm 保持只处理上传。
- 原生批改此前仍在请求内执行，因而补齐后台执行所需的服务端授权：从不可变受理操作、对应题源指纹、回答 ID、当前账号授权修订签发仅进程内可用的主体，并沿用来源资格、账号生命周期、维护状态、原子额度及发送 CAS 校验。未保存浏览器凭据，未新增数据库迁移、绑定或密钥。
- 报告只 GET 已保存内容；串行、去重轮询每三秒读取，隐藏页面暂停，最多两分钟。失败后由用户重新读取。明确未发送才提供返回作答页核对后重试；已发送或发送不确定不自动重发。动画遵循减少动态效果偏好。

## 验证

全部在所选云端本地运行，模型为合成适配器或注入的合成 fetch；未调用真实 AI，未访问生产账号数据。

- `node --test tests/learning-submit-background.mjs tests/grading-report.mjs tests/stage3-learning-client.mjs tests/learning-background-refresh.mjs`：合入最新 main `80c2564`（包含 PR151、PR152）后 62 项通过。覆盖先受理后发送、持久唤醒、并发只发送一次、丢失唤醒补偿、越权和伪造主体、来源撤回、输出失败、发送不确定不重发。
- `node --test tests/stage3-learning-service.mjs`：51 项通过。
- `node --test tests/stage3-learning-client.mjs tests/grading-report.mjs tests/workbench-state.mjs`：53 项通过。
- `node --test tests/automatic-upload-wakeup.mjs tests/grading-report.mjs`：10 项通过，含真实本地 workerd alarm、禁用外发流量的独立 learning runner，以及上传唤醒隔离。
- `node --test --test-name-pattern='accepted background native account' tests/phase15-production-model-ports.mjs`：1 项通过。原生生产模型端口使用合成 fetch，验证源证明与账本预占、复制主体拒绝及只发送一次。
- `node tests/browser/mastery-completion.mjs`：合入上述最新 main 后真实浏览器组件通过。受理即跳转，队列中刷新/前进/后退、原页完成、失败只读重试、返回核对及减少动态效果均通过，批改 POST 始终一次。
- `node tests/browser/grading-report.mjs`：320/390/1280 像素回归通过；21 次 GET、0 次修改请求。
- TypeScript、修改文件 ESLint、Prettier 与 `git diff --check` 通过。

## 浏览器截图

截图来自本地真实浏览器挂载报告组件，使用合成题目与反馈，未代表生产站全页验收。页面没有新增导航栏。

- [390px 等待后台批改](queued-390.png)
- [390px 完成报告](complete-390.png)
- [1280px 完成报告](complete-1280.png)
- [390px 明确未发送的失败](failed-390.png)

截图也已存入 Library：等待 `libfile_697b8fdec93881918caba96f9f6d0232`；手机完成 `libfile_bbb58912389c8191a1d8b95a983c40fe`；桌面完成 `libfile_8d367965a284819192d5a524b401d979`；失败 `libfile_a61bd850c5c081919dfd4cec9d8742e2`。

本分支只交付实现、测试和 PR，由父任务协调合并及发布；未执行发布 Actions。
