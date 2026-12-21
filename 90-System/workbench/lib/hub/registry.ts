export type HubModuleCategory = "academic" | "campus" | "focus";

export type HubModuleAccess = "public" | "account";

export type HubModuleStatus = "live" | "planned";

export interface HubModule {
  readonly slug: string;
  readonly title: string;
  readonly category: HubModuleCategory;
  readonly summary: string;
  readonly access: HubModuleAccess;
  readonly status: HubModuleStatus;
  readonly href?: string;
}

export interface CampusLink {
  readonly label: string;
  readonly url: string;
  readonly note: string;
  readonly group: "学习与教务" | "校园与行政";
}

export const HUB_MODULES: readonly HubModule[] = Object.freeze([
  {
    slug: "campus-links",
    title: "UNNC 常用入口导航",
    category: "campus",
    summary: "聚合 Moodle、课表、图书馆、邮件与教务常用官方入口，免登录直达。",
    access: "public",
    status: "live",
  },
  {
    slug: "grade-calculator",
    title: "成绩与英制学位等级计算器",
    category: "academic",
    summary:
      "单科多权重加权算分、期末保 2:1 / First 目标分反推与学位加权模拟。",
    access: "public",
    status: "planned",
  },
  {
    slug: "citation-guide",
    title: "学术规范与引用速查",
    category: "academic",
    summary: "Harvard / IEEE 常见文献格式速查与 Academic Integrity 避坑清单。",
    access: "public",
    status: "planned",
  },
  {
    slug: "focus-countdown",
    title: "专注计时与考试倒计时",
    category: "focus",
    summary:
      "轻量番茄钟与重要节点倒计时；未登录存本地，登录后可联动任务中心 DDL。",
    access: "public",
    status: "planned",
  },
]);

export const UNNC_CAMPUS_LINKS: readonly CampusLink[] = Object.freeze([
  {
    label: "Moodle（课程与作业平台）",
    url: "https://moodle.nottingham.ac.uk/",
    note: "课件下载、Coursework 提交与课程公告",
    group: "学习与教务",
  },
  {
    label: "UNNC 官网与学生门户",
    url: "https://www.nottingham.edu.cn/",
    note: "校历、教务通知与学院信息",
    group: "学习与教务",
  },
  {
    label: "UNNC 图书馆",
    url: "https://www.nottingham.edu.cn/en/library/index.aspx",
    note: "馆藏检索、数据库与学习空间预约",
    group: "学习与教务",
  },
  {
    label: "学校邮箱（Outlook）",
    url: "https://outlook.office.com/",
    note: "@nottingham.edu.cn 官方通知与导师往来",
    group: "校园与行政",
  },
  {
    label: "IT 服务与密码管理",
    url: "https://www.nottingham.edu.cn/en/it-services/index.aspx",
    note: "校园网、MFA 验证与软件授权指引",
    group: "校园与行政",
  },
]);
