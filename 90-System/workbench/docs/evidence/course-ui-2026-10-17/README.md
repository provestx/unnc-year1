<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 课程页 UI 与页面过渡：本地验证

基线为只读拉取核实的 `main`：`ad70c45780d812d8735b762cc0bbdc629ff8277c`。
独立分支为 `codex/1.1-ui-polish`。用户本轮强调课程页，并明确豁免今晚 GitHub CI；本分支不合并、不部署、不操作维护开关，由父线程串行集成发布。

## 可见改动

- 课程目录和新建课程位于上传区之前；目录标题旁的“上传新资料”按现有上传权限显示，定位现有上传标题。课程卡选择与上传课程选择继续保持现有逻辑。
- 用户随后要求整张课程页重做。新建课程折叠但保留组件挂载；课程页独立样式统一目录、上传、课件、练习的宽度与卡片层级。文件选择区使用原生选择按钮，不宣称支持拖拽；正常 AI 服务提示使用中性底色，所有告知保留。
- 课程流程提示、紧凑账号说明、有效日期元数据、课件预览操作、练习子卡重新排版。原生账号课程卡片以课程名和“打开课程”为主，不把空适配字段显示成已核实的 0 份资料/0 题统计；真实资料列表与筛选继续保留。
- 课程页增加分区标题与行动说明，紧凑空状态；手机课程卡片单列，减少名称与统计换行。短页仅水平居中，各页标题不再因内容较少而上下跳动。
- 复用现有绿色主题、Sidebar 与 Button，调整导航分组、卡片、控件和主次按钮，保留预算展示数值。
- 原生 View Transition 对旧页淡出、新页淡入；无原生 API 时短淡入。筛选不触发切页效果。减少动态效果时直接切换，隐私门立即隐藏过渡图层并停止动画。

## 验证范围

仅使用 loopback 合成 Worker/D1、合成账号和受控测试响应，没有真实 AI 请求。桌面及 320/390px 视口检查不替代物理设备或生产验收。

本地完成：

- `tsc --noEmit`、改动文件 ESLint（0 errors；courses-view 保留原有 img 性能 warning）、Prettier 和 `git diff --check`。
- `STUDY_ROOT=/tmp/unnc-ui-empty-study CLOUDFLARE_DEPLOY=1 npm run build`。
- `node --test tests/workbench-state.mjs tests/audit-navigation.mjs`：14 项通过。
- `node tests/browser/navigation-guard.mjs`：13 项通过。
- `node tests/browser/navigation.mjs`：12 项通过。
- `node tests/browser/native-course-navigation-ui.mjs`：2 项通过。
- `node tests/browser/frontend-focus-usability.mjs`：8 项通过；含同账号恢复、输入/选区、真实浏览器标签返回、失败重试与隐私遮挡。
- `node tests/browser/workbench-visual-flow.mjs`：详细检查、截图和源码 SHA-256 见相邻 `visual-flow-report.json`。

运行时为 Node 24.21.0 与本机 Chrome，启动命令通过 `CHROMIUM_EXECUTABLE` 指定 Chrome。`visual-flow-report.json` 的 `provenance.sha` 是运行前的基线 HEAD，`status` 如实记录未提交修改；最终代码对应其中各源码哈希。后续只添加证据文件并提交，不把该基线 SHA 称为已测最终提交。

最初新增 UI 测试曾误把“今天”的真实路径 `/` 写成 `/today`，以及在 Sheet 关闭动画结束前检查主页面可访问性；已修正测试预期/等待后重新运行。失败尝试保留在本机 `outputs/ui-flow/after-attempt1-*`、`after-attempt2-*`，不计为通过。

GitHub CI 本轮未运行，以上均为本地定向检查；未宣称完整 CI 或生产验收通过。上传执行器、`IntakePanel`、`CourseCreator`、`stage2-workspace` 业务代码、权限、预算、凭据与生产数据没有在本分支修改。

用户明确实际账号验收使用 provest，随后确认 provestx 也可以。Chrome 已只读确认当前会话为 provestx，并打开其课程详情；当时线上仍是原界面，不能把这次浏览称为新 UI 的生产验收。仓库内截图均来自隔离合成数据，真实账号画面不提交 Git。

## 截图

- [原课程页桌面](before-desktop-courses.png)
- [原课程页手机](before-mobile-390-courses.png)
- [改后课程页桌面](after-release-desktop-courses.png)
- [改后课程页手机](after-release-mobile-390-courses.png)
- [真实合成 native 账号课程页桌面](after-release-native-desktop-courses.png)
- [真实合成 native 账号课程页手机](after-release-native-mobile-390-courses.png)
- [真实合成 native 账号练习页](after-release-native-mobile-390-practice.png)

## 集成注意

展示源码边界为 `app/page.tsx`、`app/globals.css`、新增 `app/course-workspace.css`、`app/courses-view.tsx`、`components/workbench-page-transition.tsx`、`hooks/use-workbench-location.ts`。courses-view 只调整课程创建折叠和目录展示；路由 hook 仅增加可选展示提交回调，原离开保护、URL/history 与同步返回值保留；React 编辑器没有按页面 key 重挂载。上传线程若调整标题，请保留现有 `intake-title` 定位 ID。
