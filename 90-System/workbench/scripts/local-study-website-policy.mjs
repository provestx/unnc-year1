// Local study intake keeps its Notion workflow; website imports are separate.
export function assertLocalStudyWebsiteImportAllowed() {
  throw new Error(
    "已停用本地学习资料到网站的导入；继续本地整理、Notion 和日历流程。代码发布须使用 --code-only 并保留已有资料。",
  );
}
