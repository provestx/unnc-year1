<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 失焦返回：可直接接管的最小前端补丁

用户补充明确要求继续修复失焦，不以诊断结束。本路已完成一文件补丁及编译后的真实 Chromium 对照验证；因为公共入口 `app/page.tsx` 此前被划归主线，正式分支该文件仍未改动，下面补丁由主线接管，不计为当前正式候选已具有此功能。此前草稿／上传前端修复保留在 PR #17。

## 准确触发链及补丁

`app/page.tsx` 的 `focus/visibilitychange` → `validate()` → `data-workbench-revalidating` 和 `sessionValidationPending` → 隐藏整个 body 的 CSS + 全屏首次加载；`display:none` 压缩页面布局，使滚动 320→0。同一 pending 又禁用 `useStage2Access`，其 enabled 返回门禁令 stage2=null，根页面卸载 Stage2Workspace，丢掉文件选择及私人学习内存。

[补丁](evidence/frontend-usability/focus-proposed-page.patch)只改 `90-System/workbench/app/page.tsx`，配合同一 PR 的局部 `app/globals.css` 修复使用。已在本分支根目录实际执行 `git apply --check`，exit 0；hook、后端鉴权、SQL、预算及路由未变。主线先采纳本 PR 的共享 CSS，再从仓库根目录检查并接管入口补丁：

```sh
git apply --check 90-System/workbench/docs/evidence/frontend-usability/focus-proposed-page.patch
git apply 90-System/workbench/docs/evidence/frontend-usability/focus-proposed-page.patch
```

补丁内容：

1. `data-workbench-revalidating` 继续拦截非读取请求，保留原 `/auth/me` 校验、401／不同账号／广播退出失效路径。新增 `data-workbench-session-hidden`，只用于首次未确认、真实失败或退出；其 CSS 覆盖门户及后代，以 `visibility:hidden` 遮挡内容并保留布局。
2. 成功 `/auth/me` 才建立异步 confirmedSession ref；JSX 使用已确认的 accountSession 状态，不能由 `/api/local/data` 的账号信息跳过首次校验。正常返回只显示读屏后台状态，不显示 welcome／全屏首次加载。
3. 在已确认同账号的普通检查及暂时错误期间保持 hook enabled，保留工作区挂载。没有删除 hook 本身的 enabled／owner 检查，也没有绕过服务器资格校验。
4. 主树在检查期间短暂 inert，故这不是“检查期间仍可连续编辑”的承诺。成功后由 useLayoutEffect 在 React 提交 inert=false 后解除门禁、恢复原输入焦点和选区；不夺取其他可见控件的焦点，不重置已经活动输入的光标，不尝试聚焦隐藏／禁用／失连节点。
5. 503／超时继续显示诚实错误，重试完成前不揭示私人内容；重试按钮防重复。错误期保留同一私人编辑器，成功确认同一账号后恢复。

会话凭据轮换及权限真实变化不在普通失焦验证范围内。当前 `/auth/me` 不轮换 CSRF；不要通过删除身份／CSRF key 冒称已解决跨会话变化。真实标签页／应用切换仍需实际设备验证。

## 已实际执行的实验补丁验证

在 detached 工作树 `/workspace/unnc-focus-proof`，基线 `cb52db02856444de4c8d6185f16336305198d3a0`，仅 `app/page.tsx` 为未提交修改。最终补丁页面 SHA256：`799df8d40d246efd9c79e214679dbed926aac7e2c4de6db3a77860dcfca0382c`；详细 [输入来源](evidence/frontend-usability/focus-candidate/candidate-input-provenance.json)、[构建](evidence/frontend-usability/focus-candidate/candidate-build-result.json)、[浏览器运行](evidence/frontend-usability/focus-candidate/candidate-focus-run-result.json)。这不是 clean commit，不把它写成正式功能交付 SHA。

`STUDY_ROOT` 为实际空目录，cloud 构建、非增量类型及页面 ESLint 都 exit 0。使用实际 Workbench 构建、隔离 Worker/D1 与合成账号／端口，Chromium `151.0.7922.173`。没有真实文件、模型请求、云端发布或真实身份修改。

| 场景 | 原入口 | 最终补丁实际结果 |
|---|---|---|
| 4 次 focus／visibilitychange | 全屏加载，滚动归零 | 无全屏加载；检查前、期间、结束均保持 scrollY=320；原 textarea 和草稿保留 |
| 已选合成文件后失焦 | 节点卸载、文件清空 | 原节点保持挂载，文件仍为 synthetic-focus.pdf，滚动不变 |
| 503 后确认同账号 | 错误诚实呈现 | 继续诚实遮挡；原编辑器保持，重试恢复 |
| 初次加载中失焦 | 能完成首次加载 | 同一首次加载界面，正确完成，没有再次开始 |
| headless bringToFront | 未启动返回探针 | eventStarted=false，仍未验证，不能计为通过或产品失败 |

[原脚本报告](evidence/frontend-usability/focus-candidate/candidate-focus-report.json)有 7 项确定性观察通过、1 项真实标签页未验证；原断言保留，整体 child exit 1。没有把未验证项改为通过。多次 focus／visibilitychange 使用明确的事件触发，不等同真实 OS 切应用。

额外 [键盘／选区诊断](evidence/frontend-usability/focus-candidate/candidate-caret-report.json) 3/3、child exit 0：focus 与 visibility 返回恢复 TEXTAREA 焦点、反向 10..19 选区及 scrollY=320；恢复后实际键入字符替换原选区。503 时 computed visibility=hidden，重试后焦点／选区和输入可编辑性恢复。原始诊断源码和日志保留在同目录；该一次性诊断携带工作树绝对路径，不能把它称为通用生产脚本。

代表对照：[原失焦全屏加载](evidence/frontend-usability/before-focus-focus-pending-0.png)／[补丁返回保持原页面](evidence/frontend-usability/focus-candidate/candidate-focus-focus-pending-0.png)，[原上传选择丢失](evidence/frontend-usability/before-focus-independent-upload-after-focus.png)／[补丁保留已选文件](evidence/frontend-usability/focus-candidate/candidate-focus-independent-upload-after-focus.png)。

## 后续局部 CSS：实际失败及最终 2 项验证

检查错误面板时继续发现三处真实前端问题，现以局部 `app/globals.css` 修复：

- `.error-box` 的横向 flex 把手机标题与登录链接挤成逐字换行；`.session-unconfirmed` 改为有限宽度的 column/stretch。
- `@max980 .practice-layout` 的 `1fr` 自动最小轨道受长输入及 field-sizing-content 撑宽，390／320px 都变成 documentWidth=402；改为 `minmax(0,1fr)`，没有通过裁切或隐藏横向内容掩盖问题。
- 按钮 `transition-all` 使 visibility 的隐私遮挡延迟约 150ms。限定 `html[data-workbench-session-hidden]` 的所有私人门户后代取消 transition／animation；公共错误屏幕保留。原延迟时序见 [诊断](evidence/frontend-usability/focus-css-timing-diagnostic/candidate-mobile-session-error-report.json)。

首次 CSS 检查因 overflow 失败，原 child exit 1 及截图完整保留在 [初次记录](evidence/frontend-usability/focus-css-initial/candidate-mobile-session-error-run-result.json)，不把它算通过。随后仅重建并定点验证 390／320px 的 503 与恢复，**2/2、child exit 0**：[最终报告](evidence/frontend-usability/focus-candidate-css/candidate-mobile-session-error-report.json)、[运行结果](evidence/frontend-usability/focus-candidate-css/candidate-mobile-session-error-run-result.json)。文档宽度等于视口；面板 x24..366／x24..296；标题宽310／240、高35；私人按钮立即 hidden，原输入 hidden+inert；重试保留同一 DOM、草稿、TEXTAREA 焦点与反向选区。截图 [390px](evidence/frontend-usability/focus-candidate-css/candidate-mobile-session-error-390.png)、[320px](evidence/frontend-usability/focus-candidate-css/candidate-mobile-session-error-320.png)。

该定点检查仍使用实验补丁 page SHA256 `799df8d4…`，最终 CSS SHA256 `409df0f86f0aeae347833b9bc12428fd89838ff70d839207383937c687431621`；空 STUDY_ROOT 构建 exit 0。此前 7 项／3 项是在其各自记录的旧 CSS 构建上执行，本次没有重跑整个集合，也不冒称它们在最新 CSS 构建上重新全过。官方分支只有上述共享 CSS 改动，入口仍由主线接管。

主线接管补丁后应在其准确集成提交上构建，并执行已存在的 `tests/browser/frontend-focus-usability.mjs`；同时保留真实标签页／应用切换的未验范围。这不是要求重复完整 HTTP、身份、预算或全量旧测试。
