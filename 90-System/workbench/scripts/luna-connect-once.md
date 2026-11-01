# Luna 单次连接检查

这是独立的连接与协议检查，不接入生产业务或生产预算。它只发送一条固定虚构英文消息到 OpenAI 全球 Chat Completions 端点，不使用工具、文件、历史记录、付费缓存配置或自动重试。请求固定 `gpt-6-luna`、`service_tier: default`、`max_completion_tokens: 64`。

价格记录按 2026-11-01 官方公开资料计算，入口在 2026-11-02 00:00 UTC 起拒绝运行；到期后必须重新核实价格并更新代码。按模型最大上下文 1,050,000 输入 token、长上下文 2 倍输入价和 1.5 倍输出价，再保守计入 30 分钟缓存写入 1.25 倍、Fast 2 倍及区域 1.1 倍，即使本命令未请求 Fast 或区域端点，估算一次最多 `1,050,000 × $0.10 × 2 × 1.25 × 2 × 1.1 / 1,000,000 + 64 × $0.50 × 1.5 × 2 × 1.1 / 1,000,000 = $0.5776056`。这是上述公开 token 费率下的条件上界，不涵盖税费、未来价格变更或其他账户约定。参考 [模型和费率](https://developers.openai.com/api/docs/models/gpt-6-luna)、[价格表](https://developers.openai.com/api/docs/pricing)和[缓存说明](https://developers.openai.com/api/docs/guides/prompt-caching)。

在已批准的 Personal / Default project 中安全取得项目 API key 的具体操作仍需单独授权。本次没有读取或创建密钥。授权后，在可信私人终端切换到本目录运行：

```sh
node scripts/luna-connect-once.mjs
```

按提示从安全来源粘贴项目密钥并按回车：输入不回显，不将密钥写入命令行、环境变量、文件或聊天。它只存在于进程内存，请勿在录制输入的终端中操作。程序会在发送前创建 `~/.unncstudy/luna-first-connection.attempted`，同一用户和机器上的重复执行会拒绝。不要删除标记或改用其他机器重试；中断、超时、HTTP 错误或输出异常均可能已经产生费用，应停止并检查实际账单。此标记不是跨机器的集中式预算控制。

本命令尚未进行真实调用；模型质量、实际耗时和账单均未经实测。输出成功只代表单次连接及基本响应格式可用，不证明生产接线、权限、结构化业务输出或预算系统已验证。
