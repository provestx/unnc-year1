"use client";
import {
  CalendarDays,
  BookOpen,
  CircleCheck,
  ListTodo,
  History,
  ChartNoAxesCombined,
  Settings,
  ShieldCheck,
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
const nav = [
  { id: "today", label: "今天", icon: CalendarDays },
  { id: "tasks", label: "任务中心", icon: ListTodo },
  { id: "courses", label: "课程与资料", icon: BookOpen },
  { id: "practice", label: "回忆练习", icon: CircleCheck },
  { id: "history", label: "练习记录", icon: History },
];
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
  const { setOpenMobile } = useSidebar();
  const go = (v: string, m?: RecallMode) => {
    if (onNavigate(v, m)) setOpenMobile(false);
  };
  return (
    <>
      {nav
        .filter((n) => n.id !== "sync")
        .map((n) => (
          <SidebarMenuItem key={n.id}>
            {accountPreview && n.id === "practice" && !learningOpen ? (
              <SidebarMenuButton
                disabled
                aria-disabled="true"
                className="nav-item account-nav-disabled"
                title="正在连接学习服务…"
              >
                <n.icon aria-hidden="true" />
                <span>{n.label}</span>
                <small>权限待确认</small>
              </SidebarMenuButton>
            ) : (
              <SidebarMenuButton
                asChild
                isActive={
                  n.id === "courses"
                    ? ["courses", "monitor", "processing"].includes(view)
                    : n.id === "practice"
                      ? ["practice", "report"].includes(view)
                      : view === n.id
                }
                className="nav-item"
              >
                <a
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
                  <span>
                    {accountPreview && n.id === "sync" ? "我的状态" : n.label}
                  </span>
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
                          <span>精细追问</span>
                        </a>
                      </SidebarMenuSubButton>
                    </SidebarMenuSubItem>
                  ))}
                </SidebarMenuSub>
              )}
          </SidebarMenuItem>
        ))}
    </>
  );
}

export function WorkbenchSettingsLink({
  active,
  onNavigate,
}: {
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
      <span>我的状态与设置</span>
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
