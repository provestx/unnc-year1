// Local study intake keeps its Notion workflow; website imports are separate.
export function assertLocalStudyWebsiteImportAllowed() {
  throw new Error(
    "已停用本地学习资料到网站的导入。本地整理、Notion 和日历流程继续使用。普通代码发布请使用 npm run deploy:quick，保留已有资料。",
  );
}
