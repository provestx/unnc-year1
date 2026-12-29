"use client";
import {
  Home,
  BookOpen,
  Lightbulb,
  PenLine,
  GraduationCap,
  ListTodo,
  History,
  ChartNoAxesCombined,
  Settings,
  ShieldCheck,
  Toolbox,
} from "lucide-react";
import {
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarMenuSub,
  SidebarMenuSubItem,
  SidebarMenuSubButton,
  useSidebar,
} from "./ui/sidebar";
import { locationHref, locationDefaults } from "../lib/workbench-state.mjs";
import type { RecallMode } from "../lib/workbench-types";
export const primarySections = [
  { id: "today", label: "今天", short: "今天", icon: Home },
  { id: "courses", label: "课程与资料", short: "课程", icon: BookOpen },
  { id: "tasks", label: "任务中心", short: "任务", icon: ListTodo },
  {
    id: "practice",
    label: "日常回忆与错题",
    short: "回忆",
    icon: Lightbulb,
  },
  {
    id: "exams",
    label: "备考 · 讲义与模拟卷",
    short: "备考",
    icon: GraduationCap,
  },
  { id: "study", label: "专注自习", short: "自习", icon: PenLine },
  { id: "history", label: "练习记录", short: "记录", icon: History },
];
export function sectionActive(id: string, view: string) {
  if (id === "courses")
    return ["courses", "monitor", "processing"].includes(view);
  if (id === "history") return ["history", "report"].includes(view);
  return id === view;
}
export function sectionLocked(
  id: string,
  accountPreview: boolean,
  learningOpen: boolean,
) {
  return accountPreview && id === "practice" && !learningOpen;
}
export function WorkbenchNavigation({
  view,
  practiceMode,
  accountPreview = false,
  learningOpen = false,
  followupLocked = false,
  onNavigate,
}: {
  view: string;
  practiceMode: RecallMode;
  accountPreview?: boolean;
  learningOpen?: boolean;
  followupLocked?: boolean;
  onNavigate: (view: string, mode?: RecallMode) => boolean;
}) {
  const { isMobile, setOpenMobile } = useSidebar();
  const go = (v: string, m?: RecallMode) => {
    if (onNavigate(v, m)) setOpenMobile(false);
  };
  return (
    <>
      {primarySections.map((n) => (
        <SidebarMenuItem key={n.id}>
          {sectionLocked(n.id, accountPreview, learningOpen) ? (
            <SidebarMenuButton
              disabled
              aria-disabled="true"
              className="nav-item account-nav-disabled"
              title="正在准备回忆练习…"
            >
              <n.icon aria-hidden="true" />
              <span title={n.label}>{n.label}</span>
              <small>加载中</small>
            </SidebarMenuButton>
          ) : (
            <SidebarMenuButton
              asChild
              isActive={sectionActive(n.id, view)}
              className="nav-item"
            >
              <a
                aria-label={n.label}
                href={locationHref({
                  ...locationDefaults,
                  view: n.id,
                })}
                onClick={(e) => {
                  if (
                    e.button === 0 &&
                    !e.metaKey &&
                    !e.ctrlKey &&
                    !e.shiftKey &&
                    !e.altKey
                  ) {
                    e.preventDefault();
                    go(n.id, n.id === "practice" ? "recall" : undefined);
                  }
                }}
                aria-current={
                  view === n.id &&
                  (n.id !== "practice" || practiceMode === "recall")
                    ? "page"
                    : undefined
                }
              >
                <n.icon aria-hidden="true" />
                <span title={n.label}>{n.label}</span>
              </a>
            </SidebarMenuButton>
          )}
          {n.id === "courses" && (
            <SidebarMenuSub className="practice-sub-menu">
              {[
                { id: "processing", label: "处理队列" },
                {
                  id: "monitor",
                  label: "掌握情况",
                  icon: ChartNoAxesCombined,
                },
              ].map((item) => (
                <SidebarMenuSubItem key={item.id}>
                  <SidebarMenuSubButton
                    asChild
                    isActive={view === item.id}
                    className="practice-sub-item"
                  >
                    <a
                      href={locationHref({
                        ...locationDefaults,
                        view: item.id,
                      })}
                      aria-current={view === item.id ? "page" : undefined}
                      onClick={(e) => {
                        if (
                          e.button === 0 &&
                          !e.metaKey &&
                          !e.ctrlKey &&
                          !e.shiftKey &&
                          !e.altKey
                        ) {
                          e.preventDefault();
                          go(item.id);
                        }
                      }}
                    >
                      {"icon" in item && item.icon ? (
                        <item.icon aria-hidden="true" />
                      ) : null}
                      {item.label}
                    </a>
                  </SidebarMenuSubButton>
                </SidebarMenuSubItem>
              ))}
            </SidebarMenuSub>
          )}
          {n.id === "practice" &&
            (!accountPreview || learningOpen || followupLocked) && (
              <SidebarMenuSub className="practice-sub-menu">
                {(["drill"] as const).map((m) => (
                  <SidebarMenuSubItem key={m}>
                    <SidebarMenuSubButton
                      asChild
                      isActive={view === "practice" && practiceMode === m}
                      className="practice-sub-item"
                    >
                      <a
                        href={"/practice/" + m}
                        onClick={(e) => {
                          if (
                            e.button === 0 &&
                            !e.metaKey &&
                            !e.ctrlKey &&
                            !e.shiftKey &&
                            !e.altKey
                          ) {
                            e.preventDefault();
                            go("practice", m);
                          }
                        }}
                        aria-current={
                          view === "practice" && practiceMode === m
                            ? "page"
                            : undefined
                        }
                      >
                        <span>错题追问</span>
                      </a>
                    </SidebarMenuSubButton>
                  </SidebarMenuSubItem>
                ))}
              </SidebarMenuSub>
            )}
        </SidebarMenuItem>
      ))}
      {isMobile && (
        <SidebarMenuItem>
          <SidebarMenuButton asChild className="nav-item">
            <a
              href="/hub"
              target="_blank"
              rel="noopener noreferrer"
              title="在新标签页打开工具箱"
            >
              <Toolbox aria-hidden="true" />
              工具箱
            </a>
          </SidebarMenuButton>
        </SidebarMenuItem>
      )}
    </>
  );
}

export function WorkbenchSettingsLink({
  label = "状态与设置",
  showQuota = false,
  active,
  onNavigate,
}: {
  label?: string;
  showQuota?: boolean;
  active: boolean;
  onNavigate: () => boolean;
}) {
  const { setOpenMobile } = useSidebar();
  return (
    <a
      href="/sync"
      className="account-logout workbench-settings-link"
      aria-current={active ? "page" : undefined}
      onClick={(event) => {
        if (
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        event.preventDefault();
        if (onNavigate()) setOpenMobile(false);
      }}
    >
      <Settings className="size-4" aria-hidden="true" />
      <span>{label}</span>
      {showQuota && <small>今日批改额度</small>}
    </a>
  );
}

export function WorkbenchAdminLink({
  active,
  onNavigate,
}: {
  active: boolean;
  onNavigate: () => boolean;
}) {
  const { setOpenMobile } = useSidebar();
  return (
    <a
      href="/admin"
      className="account-logout workbench-settings-link"
      aria-current={active ? "page" : undefined}
      onClick={(event) => {
        if (
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        event.preventDefault();
        if (onNavigate()) setOpenMobile(false);
      }}
    >
      <ShieldCheck className="size-4" aria-hidden="true" />
      <span>网站管理</span>
    </a>
  );
}
