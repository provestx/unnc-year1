<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 首次获准最终 CI 与最小修复

用户于北京时间 2026-10-13 15:30 明确批准 `31630e95fa5efa979fe771155ddd7caa5de5a85c`。核对完整 HEAD、干净工作树和远端后，仅推送一次：15:32:36.723 开始，15:32:38.846 完成。最终回归 [38363321863](https://github.com/provestx/unnc-year1/actions/runs/38363321863) 于 15:32:40 启动、15:33:23 失败，实际 checkout 与 event SHA 均匹配批准候选。工作流修正后的 step context 已运行成功，依赖安装成功，文档 preflight 3/3。

失败发生在 runtime preflight：207 项中 204 pass、3 fail，退出 1；Node 全回归及浏览器未执行。[38363326802](https://github.com/provestx/unnc-year1/actions/runs/38363326802) 的格式成功不代表完整回归通过。没有 dispatch、重复触发、生产发布或新凭据配置。

两条旧 CLI 测试尚期待候选基线的下游错误，但 P1 修复已使默认入口在缺少 reviewed loader 时提前关闭。本次只更新对应的阶段期望和测试名称，保留非零退出、无网络及无文件副作用断言，不开放发布入口。

第三条失败是总预算耗尽信号仍可能进入重试：CI 的 stalled fetch 观察到 2 次请求，原断言为 1。边界时钟探针在原轮询源码上确定性复现 16 次请求；现在区分总剩余预算 signal 与较短的请求 signal，总预算 abort 立即终止，fetch 和 body 两条路径均覆盖，短请求超时仍可重试。原 `calls === 1` 断言保留；没有增加超时或 skip。CI 的精确浮点时间没有记录，未把调度推测写作实测事实。

修复源码冻结于 `ef6dd09c2a2b59c8d2fcf825a23ec4e4b5f00407`，只改变 3 个 mjs 文件及 CI 经验记录。按 package.json 原来选定的 10 个文件执行完整受影响 runtime preflight：**207/207，0 skipped/cancelled**；变更文件 lint/格式均退出 0。子进程实际退出、signal、前后 clean SHA、配置和依赖 hash 均已保留。[证据索引](evidence/stage7-final-ci.json)包含首次远端日志、旧源码确定性失败和本地修复结果。[CI 经验记录](ci-lessons.md)已按 AGENTS 第 16 条更新，下一次最小检查围绕关闭阶段、总预算中止、短请求重试和 body 停滞。

当前新候选未推送，完整最终回归未重跑。下一次仍需用户明确批准新的交付 SHA；范围与第一次一致：Node/preflight、类型/lint/格式、Worker 构建及 29 个浏览器文件，预计 20–30 分钟。应用 UI、迁移、模型预算、真实账号及资源绑定未扩大范围；Cloudflare 既有认证、生产 R2 binding、材料间歇超时的未确认根因和被平台阻断的审计仍保留原门槛。
