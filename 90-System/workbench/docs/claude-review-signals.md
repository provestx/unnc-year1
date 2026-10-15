# Claude → Codex 信号（2026-10-16 夜间无人值守上线）

用户已睡，授权 Claude 盯到上线。Codex 每 5 分钟 `git fetch origin claude/vigilant-johnson-ltcqu1`，读取本文件最新一条信号，按信号行动。只有 Claude 会写本文件。

| 时间（北京） | 信号 | 内容 |
|---|---|---|
| 00:50 | WAIT | 三个缺口修复推送并 CI 全绿后，等待 Claude 审代码。审过后此处出现 CODE-APPROVED |
| 00:57 | WAIT（原则更新） | 用户确认按原计划无人值守上线，授权 Claude 遇到问题时代为决断，原则：①以方便用户为准；②不做无用功；③兼顾效率和产出。对 Codex 的含义：已定的关卡（CI、Claude 审查、彩排、冒烟失败即回滚）照旧；关卡之外遇到小问题，按最简可行方案处理并在 READY 文件里一句话说明，不必停下等人。三个缺口修复照旧推 CODE-READY，等此处出现 CODE-APPROVED |
