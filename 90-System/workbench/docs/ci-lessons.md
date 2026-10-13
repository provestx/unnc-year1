<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# CI 经验记录

执行要求见根目录 [AGENTS.md](../../../AGENTS.md) 基本规则第 16 条。本页保存案例及证据，同类问题更新原条目。失败类型使用“工作流未启动／依赖或环境／代码或测试／部署验证”，有多层问题时分开说明。每条包含 run、候选及实际 checkout SHA、确认与待查事实、修复、验证、下次最小检查。历史通过只在 SHA、配置、依赖适用时复用；修改影响到的验证仍须执行。

## 2026-10-13：新增测试未通过格式检查

- Run：[38346312967](https://github.com/provestx/unnc-year1/actions/runs/38346312967)。候选 `70e4792906834744b6bb89fb7e5fa9be8c740e41`，实际 PR 合成 checkout `a215f48c3103f940ace6d9fda99ac46b19ecc624`。
- 类型：代码／测试（格式约束）。已确认：Node 24.21.0、npm 11.19.0，安装成功后 `format:check` 报告 `tests/stage7-ai-cost-seams.mjs`、`tests/stage7-capture-binding.mjs` 格式问题并退出 1。未取得业务测试失败证据。
- 修复及验证：按现有 Prettier 修正格式；更正候选 `7f31dd6614305c83f1a3eaa032f7e01f82e0b27f` 的 [38347086303](https://github.com/provestx/unnc-year1/actions/runs/38347086303) 格式成功，实际 checkout `d96b22448371b2579ee6be93df148d4327ec836b`。这仅证明该次格式检查通过。
- 证据：复用 [P1 复盘](stage6-p1-release-repair.md)、[来源索引](evidence/stage6-p1-release-repair.json)、[原失败日志](evidence/stage6-p1-release-repair/pr22-original-format-failure-excerpt.log)及[更正日志](evidence/stage6-p1-release-repair/pr22-corrected-format-remote-excerpt.log)。
- 下次最小检查：使用锁定依赖，在应用目录对新改测试运行现有 Prettier `--check`；formatter、配置或检查 glob 变化时执行 `npm run format:check` 的完整范围。新增测试同样受格式约束，检查不得删断言或 skip。

## 2026-10-13：回归工作流没有创建 job

- Run：[38351646955](https://github.com/provestx/unnc-year1/actions/runs/38351646955)，候选 `ba280722127c29f448bbf7eea32c4d9d903b9383`，时间 `2026-10-13T05:29:29Z`，来自本次集成分支 push。父对话已读 jobs 为空数组、持续时间为零，实际 checkout 无 job 可证明。这是未执行回归，不能记作测试失败或通过。
- 后续同类 run：[38351648150](https://github.com/provestx/unnc-year1/actions/runs/38351648150)，候选 `2c4d6471cebd2eb2d61cca688692c4bf187cd4aa`，时间 `2026-10-13T05:29:30Z`，已取得 `completed/failure`，已只读核对 jobs 为空数组。[38351650131](https://github.com/provestx/unnc-year1/actions/runs/38351650131) 在 `05:30:24Z` 的成功仅为格式结果。
- 类型：工作流未启动。已确认静态缺陷：`.github/workflows/workbench-regression.yml` 在 job 级 `env.STUDY_ROOT` 使用 `${{ runner.temp }}`；[GitHub 官方 context availability 表](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#context-availability)规定该位置不支持 `runner` context，step 级 env 支持。YAML 语法检查通过不能证明 GitHub expression 合法。该缺陷足以阻止 job 创建。
- 待查：尚未取得上述 run 的 GitHub 校验 annotation，不能把静态缺陷直接写成这两个服务端事件的已证实根因。
- 修复及验证：集成负责人已本地删除 job 级 `env.STUDY_ROOT`，把含 `runner.temp` 的值放入 setup-node 后的 step 级 `env.REGRESSION_STUDY_ROOT`，再通过 `GITHUB_ENV` 设置后续步骤的 `STUDY_ROOT`。修复候选 SHA 由本次集成交付登记；尚无修复后远端回归证据。最终 CI 仍等待用户明确批准，不为记录本案例重跑或推送。
- 下次最小检查：按 GitHub 官方 context availability 表检查修改过的表达式位置，并以 expression-aware workflow 校验补充 YAML 语法检查；获准执行后核对 jobs、实际 checkout、退出状态及产物。零 job 不复用为任何代码验证。
