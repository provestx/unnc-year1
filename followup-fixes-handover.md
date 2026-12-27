# 精细追问页 11 项修复 — 交接包

> **历史交接记录**。下文的授权和工具限制仅记录当时情况。现行项目授权见 [AGENTS.md](AGENTS.md#需求与工作范围)。本次规则更新不重启当时叫停的工作。

> 交接时间：2026-11-13 09:57（周五）。接手方：另一条工作线（新对话 / Cursor / 其他 agent）。
> 状态：**合并已完成，验证未完成，推分支 / PR / 审查 / merge / publish 全部未开始。**
> 线上与主分支均未动过，生产仍是用户自己的提交。

---

## 1. 结论

- 11 项修复已全部合入本地合并树，头提交 `b9c7fccc`，树干净；tsc 与 `CLOUDFLARE_DEPLOY=1` 构建已通过。
- LSF（`tests/browser/learning-specific-followup.mjs`）没有干净的整文件结果：首轮被虚拟机重启杀在 16/53；重跑出结果 55 测 13 过 42 败，但 29 败是浏览器进程死亡的连锁失败（<1 秒），13 个真实超时失败全在基线内；F9 修正后的单测通过；F1 的 polished-flow 结果未定。
- **接手后第一件事：干净重跑一次 LSF 全文件**（见 §5）。再补 material-understanding 回归与 390px 截图，然后按 §6 推分支、开 PR、开审查对话，审查通过后 merge。原交接时点的发布限制见 §10。

## 2. 背景与范围

- 项目：UNNCStudy，仓库 https://github.com/provestx/unnc-year1（私有），工作区 `90-System/workbench`，生产 https://unncstudy.online。
- 修复对象：精细追问页面板 `app/learning/NativeFollowupPanel.tsx`（2468 行）及其样式 `app/learning/native-followup.css`，测试文件 `tests/browser/learning-specific-followup.mjs`。
- 11 项内容（F1–F11，F12 只调查、不修）：
  - F1（P0）来源区 `<details open>` 默认收起，作答框不再被顶到一屏以下。
  - F2 操作点写明“本次检查占 1 次练习额度”。
  - F3 “暂时不会”有草稿时先存云端再记未知作答（A 方案，已确认语义安全；B 方案禁用并给原因为后备，未用上）。
  - F4 第四步“继续追问”改“完成”，与沉浸顶栏“已完成”一致。
  - F5 删步骤条死样式（grid 版 `.followup-steps`，约 40 行）。
  - F6 partial 保留琥珀、incorrect 改红色，区分批改结论配色。
  - F7 沉浸顶栏“返回追问准备”改次级样式，与“返回回忆练习”区分。
  - F8 准备列表刷新不再等原题上下文，并行读取（删 `waitingOnOriginals` 门）。
  - F9 会话进行中候选列表按钮禁用并给原因。
  - F10 无 private-learning 权限时入口显示锁定态（不再静默返回 null）。
  - F11 “开始一个小问题”按钮下方显示下一问摘要（前 20 字）。
  - F12 csrfToken 调查已结论：它是会话 identity token 的确定性哈希（`cloud/accounts.ts:323-324`），只在重新登录/会话轮换时变化，无定时轮换；**本批不修**。
- 均为局部改动：不动服务端、不重构面板、不碰其他基线失败测试。
- 11 份修复各在独立工作副本 `~/workspace/dev/followup-f1/` … `~/workspace/dev/followup-f11/`（基准 main `9ff83549` 的内容）里完成，11 份最终汇报已全部收到；督促定时任务 `followup-fixes-nudge` 已停。

## 3. 线上与主分支状态（2026-11-13 09:04 核查）

- main HEAD：`14e786f66263`（用户自己 2026-11-12 16:26 推的 `fix(queue)`，ProcessingQueue 相关，含其前 3 个提交：`a4f7dabeaa03`、`30964ad69c68`、`4be187eb58f3`；与本批修复无关）。
- 生产：Worker 版本 305，tag `14e786f66263`，首页 HTTP 200。**自 2026-11-12 14:34（PR #438 发布，`9ff83549`）后线上唯一的变动就是用户自己的这次提交。**
- 本批 11 个副本从未碰过主树、仓库与线上。

## 4. 合并树现状

- 位置：`~/workspace/dev/unnc-year1/90-System/workbench`（本地 git 仓库，分支 main）。
- HEAD：`b9c7fccc`，树干净（`git status --porcelain` 为空）。
- 提交历史（新 → 旧）：
  - `b9c7fccc` 合并修正：F9 新测按面板实际渲染断言（见 §5 F9 一节）。
  - `9a496bd0` F8（原 `aa8eabf`）、`d7370beb` F10（原 `76056a0`）、`88e2a86e` F9（原 `6b44c72`）、`e274d43c` F3（原 `adc67af`）、`39e0ddd3` F11（原 `5e81531`）、`1cf2eac9` F7（原 `305f7f5`）、`99b1665b` F6（原 `6bb7e03`）、`2dea1387` F5（原 `995984d`）、`00117fba` F4（原 `1b1d093`）、`14c629d2` F2（原 `3a5d113`）、`df0017de` F1（原 `965bfb7`）。
  - `2c44ba2d` 同步到最新 main `14e786f66263`（4 个提交、10 个文件，diff 与线上逐项对上：280 增 / 195 删）。
  - `f986c252` 旧基线（内容 = `9ff83549`）。
- 合并 diff（相对同步基线）：3 个文件，+256/-63（另加测试修正 +7/-2）：`app/learning/NativeFollowupPanel.tsx`、`app/learning/native-followup.css`、`tests/browser/learning-specific-followup.mjs`。11 次 cherry-pick 全部干净合入、**零冲突**（与 11-11 六点修复合并时的两处邻接冲突不同）。
- 关键标记已逐项核对：F2“本次检查占 1 次练习额度”（:2296-2297）、F4“继续追问”已清零（步骤条第 4 步为“已完成”）、F8 `waitingOnOriginals` 已清零、F1 来源区 details 已无 `open`、F9 `sessionInProgress`、F10 锁定文案、F7 `followup-auxiliary-action`。
- 11 个修复分支已取到合并树仓库里：`fix-f1` … `fix-f11`（`git branch --list 'fix-f*'`）。
- 11 个修复对话的 chat ID（需查某项原始汇报时用，逐个读、不要并行）：F1 `e0321669-a764-46ba-82f3-11b4ec43d451`、F2 `d8c20901-f344-426f-9097-d864eb163116`、F3 `484d8728-2001-4f7c-9a0b-4ffc7b2400a8`、F4 `efc2bf4a-9228-43ae-9f85-27acd71e573d`、F5 `284ee147-7f39-4610-81be-0be9b6e9a7da`、F6 `e28a7802-36c9-402d-acfe-19db581c762b`、F7 `05d83842-c83d-44b5-be51-60a8d0384c3a`、F8 `8bb4cddb-6a4b-43f1-ab68-a0167c8eb8df`、F9 `458577d4-a84c-41fd-b9c4-f1df4d7a116d`、F10 `ec696e4d-139f-4fde-8089-6aa534774ea2`、F11 `420c5cd0-0986-4422-a97e-2c1d1b957017`。

## 5. 验证情况（已做 / 未做）

### 已通过

- **tsc**（`npm exec tsc -- --noEmit`）：10 个报错，全部是基线既有（IntakePanel 1、NativeFollowupPanel 3、SavedPracticeDialog 1、tasks-view 1、automatic-runner 1、fixtures 3），合并文件无新增。**注意：基线是 10 个不是 9 个**（F10 纠正：NativeFollowupPanel 有 3 处不是 2 处）。
- **构建**（`CLOUDFLARE_DEPLOY=1`）：5/5 阶段通过，日志 `~/workspace/dev/merge-build.log`。首次被未提交的测试截图目录 `tests/evidence/material-library-list/` 挡住（`build/version-plugin.mjs` 的 `assertCleanBuildCheckout` 把未追踪文件也算脏树），已将其移至 `~/workspace/dev/merge-evidence/material-library-list/` 保全、未删除；重跑后通过（约 68 秒，缓存温热）。**构建前务必确认 `git status --porcelain` 为空；测试跑完会新写 `tests/evidence/`，重构建前需先移出。**

### LSF（`tests/browser/learning-specific-followup.mjs`，基线 53 测 37 过 16 败）

- **首轮**（日志 `~/workspace/dev/merge-lsf.log`）：虚拟机重启杀在 16/53，6 过 10 败；9 败在基线内，唯一非基线败是 F9 新测。
- **F9 新测失败的定性（已解决，非回归）**：测试在准备页断言草稿在名为“我的作答”的输入框里，但面板行为是——交过一轮作答后准备页输入框改叫“我的补答”且为空（`NativeFollowupPanel.tsx:2249-2250`，label 为 `我的{answers.length ? "补答" : "作答"}`，提交后 `setDraft("")`），已交作答在轮次历史 `<details className="followup-round">` 里只读显示。测试写法与面板实际渲染不符。已在合并树上修正该断言（提交 `b9c7fccc`：改断言已交作答文本出现在轮次历史里、且“我的补答”框为空），单测 2 秒通过（日志 `~/workspace/dev/merge-f9-test2.log`，旧失败日志 `~/workspace/dev/merge-f9-test.log`）。
- **重跑**（日志 `~/workspace/dev/merge-lsf2.log`）：node:test 汇总 55 测 13 过 42 败、约 169 秒；其中 29 败是浏览器进程死亡的连锁失败（<1 秒，`Target page, context or browser has been closed`，与 F8 第二轮的 22 测连锁失败同一环境问题）；13 个真实超时失败（约 6.7–11.5 秒）**全部在基线 16 败内**；F9 修正后的单测通过（✔，2.1 秒）；F1 的 polished-flow 测试（:2790 来源区 details-open 断言）死在连锁失败里，**结果未定**。
- **结论：重跑结果不能作为回归结论。必须干净重跑一次 LSF 全文件。**

### 未做（接手后补）

- LSF 全文件干净重跑（目标：失败集合与基线 16 败逐项对照，零新增；F1 的 polished-flow 应由败转过，失败数 16 → 15）。
- material-understanding 回归：`tests/browser/material-understanding.mjs`（六点修复的回归面，不动“帮我理解”）。
- 390px 截图：F1 / F5 / F6 / F7 / F11 各自的关键界面（F10 的 390px 裸 harness 在 `~/workspace/dev/f10-lock-harness.mjs`，可作参考）。
- 基线对照用日志：F10 的基线轮 `~/workspace/dev/f10-lsf-baseline.log`（37/16）；六点修复合并时的基线对照方法见 `~/workspace/dev/merge-baseline`（如还在）。

## 6. 待办（按顺序）

1. 干净重跑 LSF 全文件，逐项对照基线，确认零新增失败；F1 polished-flow 应通过。
2. 跑 material-understanding 回归；做 390px 截图（F1/F5/F6/F7/F11）。
3. 推分支 `review/followup-page-fixes`：用 GitHub 连接器的 `push-files`，**source-dir 必须是仓库根 `/home/hatch/workspace/dev/unnc-year1`**（用 workbench 目录作 source-dir 会把文件推到仓库根，位置错误），manifest 路径用仓库相对路径（如 `90-System/workbench/app/...`），manifest 文件放在 source-dir 之外。先读 `/opt/hatch/connectors/github/references/snapshot-push.md`。
4. 开一个 PR（base main），开一个专供审查的独立对话，审查通过后 merge。
5. 当时的发布授权仅按该任务的时间线核对。原发布命令为 `python3 ~/workspace/custom-connectors/custom.github/bin/github_api.py dispatch provestx unnc-year1 publish-site.yml main code`，随后轮询 `runs` 直到成功，再核验生产：Cloudflare Worker 最新版本的 annotation 须为 `UNNC Study 1.1 <merge-sha>`，且首页 HTTP 200。已知发布运行：42821988972（62d914d）、42960991524（b7e44d29）、42973274992（7845f8ee）、42979619224（c251f139）、43168922309（9ff83549），均成功。
6. 发布成功后更新 `~/MEMORY.md`（发布运行号 + 线上版本），并在目标 `goal_c5032dff8601` 记一条时间线。

## 7. 恢复命令（在合并树 `~/workspace/dev/unnc-year1/90-System/workbench` 下执行）

```bash
# tsc
npm exec tsc -- --noEmit
# 构建（要求 git 干净树；先确认 git status --porcelain 为空）
CLOUDFLARE_DEPLOY=1 NODE_OPTIONS=--max-old-space-size=4096 npm run build
# LSF 全文件（日志放 ~/workspace/dev/ 下，别放 /tmp）
CHROMIUM_EXECUTABLE=$HOME/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome \
  node tests/browser/learning-specific-followup.mjs > ~/workspace/dev/merge-lsf3.log 2>&1
# LSF 单测
CHROMIUM_EXECUTABLE=$HOME/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome \
  node --test-name-pattern="an in-progress followup cannot switch questions" \
  tests/browser/learning-specific-followup.mjs
# material-understanding 回归
CHROMIUM_EXECUTABLE=$HOME/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome \
  node tests/browser/material-understanding.mjs
```

## 8. 约束与注意事项

- **四条高压线**：不做微型 PR、不硬编码 Git SHA、不新增工作流、不把临时脚本入库。
- **CI 只用于 publish**，其他检查/构建/测试都在本地或云端开发环境做。
- **对话内不使用子智能体**；并行工作用独立对话，不是用 subagent。推进工作时告知进展，不静默探索。
- 汇报用五段式：结论、已完成、验证情况、待处理、下一步；用户偏好简体中文、直接、高密度、500 字以内、自然段为主、少用列表。
- 环境：`CHROMIUM_EXECUTABLE=$HOME/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome`（系统 chrome 被 Hatch 策略拦截；测试硬编码 `/usr/bin/chromium` 时务必设此变量）。Node >= 22.13.0。`/tmp` 会在会话间清空，日志与脚本放 `~/workspace/dev/`。机器 1.5 核、约 8GB 内存，构建与测试极易 OOM、虚拟机也常重启：**验证一律串行，绝不 11 路并行**；构建被杀是环境问题，先看日志再重跑，不要反复重试。
- 当时的平台要求审批 GitHub 写入（push-files、建 PR、dispatch）。`gh` 未登录、直接 git clone 被禁。内置 GitHub 连接器没有 workflow dispatch，发布走 `custom.github`（API token 在安全库，helper 在 `~/workspace/custom-connectors/custom.github/bin/github_api.py`）。
- 不要碰 `~/workspace/dev/unnc-year1/` 之外的主树；不要动线上 D1/R2 数据；浏览器测试只用合成账号，绝不登录生产、不动真实数据。
- 已知遗留（**未授权，顺手也不要修**）：dont-know-native / learning-continuation / course-container-focus 等过期 E2E 测试、`.course-create-disclosure` 的死 CSS 规则、`DueReviewSummary.tsx` 孤儿组件。

## 9. 关键文件与日志

- 合并树：`~/workspace/dev/unnc-year1/90-System/workbench`（HEAD `b9c7fccc`）。
- 修复副本：`~/workspace/dev/followup-f1/` … `~/workspace/dev/followup-f11/`（各有干净基准提交与修复提交）。
- 日志：`~/workspace/dev/merge-build.log`（构建通过）、`~/workspace/dev/merge-lsf.log`（首轮，被重启杀在 16/53）、`~/workspace/dev/merge-lsf2.log`（重跑，13/42 含连锁失败）、`~/workspace/dev/merge-f9-test.log`（F9 旧失败）、`~/workspace/dev/merge-f9-test2.log`（F9 修正后通过）、`~/workspace/dev/f10-lsf.log` 与 `~/workspace/dev/f10-lsf-baseline.log`（F10 的两轮对照）、`~/workspace/dev/sync-main-14e786f.py`（同步 10 个文件的脚本）。
- 状态文件：`~/workspace/goals/unncstudy-muse-development-environment/hidden_files/followup-fixes-nudge-state.md`；记忆：`~/MEMORY.md`（“精细追问页 11 项并行修复”条目）与 `~/memory/2026-11-12.md`。
- 移出的测试截图：`~/workspace/dev/merge-evidence/material-library-list/`（2026-11-12 13:57 的 material-library-list 测试截图，5 张）。

## 10. 时间线（供核对）

- 2026-11-12 15:24 精细追问页只读审计完成；15:28 用户批准 F1–F11 全部并行、最快最稳妥、不计 token；15:30 11 个修复对话启动。
- 2026-11-12 15:36 用户要求持续督促；`followup-fixes-nudge` 每 30 分钟检查一次。
- 2026-11-12 20:58 用户明确禁止合并与 publish（合并冻结），并要求稳妥、不许搞坏网站；同日 16:26 用户自己推了 `14e786f66263` 并部署为 Worker 305。
- 2026-11-12 21:29 11 项最终汇报全部到齐；督促任务随后停止。
- 2026-11-13 09:05 用户说“继续吧”，解冻合并（publish 仍需另行允许）。
- 2026-11-13 09:07–09:12 同步主树到 `14e786f66263`、11 项 cherry-pick 零冲突合入。
- 2026-11-13 09:13 tsc 与构建通过；LSF 首轮被重启杀在 16/53；F9 测试诊断与修正完成，单测通过。
- 2026-11-13 约 09:56 LSF 重跑出结果（13/42，含 29 连锁失败）。
- 2026-11-13 09:57 用户叫停合并工作，改为写本交接包转其他工作线。
