"use client";
import { CalendarDays, BookOpen, Brain } from "lucide-react";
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
  { id: "tasks", label: "任务中心", icon: CalendarDays },
  { id: "courses", label: "课程与资料", icon: BookOpen },
  { id: "practice", label: "回忆练习", icon: Brain },
];
export function WorkbenchNavigation({
  view,
  practiceMode,
  accountPreview = false,
  learningOpen = false,
  onNavigate,
}: {
  view: string;
  practiceMode: RecallMode;
  accountPreview?: boolean;
  learningOpen?: boolean;
  onNavigate: (view: string, mode?: RecallMode) => boolean;
}) {
  const { setOpenMobile } = useSidebar();
  const go = (v: string, m?: RecallMode) => {
    if (onNavigate(v, m)) setOpenMobile(false);
  };
  return (
    <>
      {nav
        .filter((n) => !["history", "sync"].includes(n.id))
        .map((n) => (
          <SidebarMenuItem key={n.id}>
            {n.id === "today" && (
              <span className="nav-section-label">日常学习</span>
            )}
            {accountPreview && n.id === "practice" && !learningOpen ? (
              <SidebarMenuButton
                disabled
                aria-disabled="true"
                className="nav-item account-nav-disabled"
                title="正在确认练习权限"
              >
                <n.icon />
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
                      ? ["practice", "report", "history"].includes(view)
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
                      go(n.id);
                    }
                  }}
                  aria-current={
                    view === n.id && !["courses", "practice"].includes(n.id)
                      ? "page"
                      : undefined
                  }
                >
                  <n.icon />
                  <span>
                    {accountPreview && n.id === "sync" ? "我的状态" : n.label}
                  </span>
                </a>
              </SidebarMenuButton>
            )}
            {n.id === "courses" &&
              ["monitor", "courses", "processing"].includes(view) && (
                <SidebarMenuSub className="practice-sub-menu">
                  {[
                    { id: "monitor", label: "掌握情况" },
                    { id: "courses", label: "课程资料" },
                    { id: "processing", label: "处理队列" },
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
                          {item.label}
                        </a>
                      </SidebarMenuSubButton>
                    </SidebarMenuSubItem>
                  ))}
                </SidebarMenuSub>
              )}
            {n.id === "practice" &&
              ["practice", "report", "history"].includes(view) &&
              (!accountPreview || learningOpen) && (
                <SidebarMenuSub className="practice-sub-menu">
                  {(["recall", "drill"] as const).map((m) => (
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
                          <span>
                            {m === "recall" ? "回忆练习" : "精细追问"}
                          </span>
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
