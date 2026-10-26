"use client";
import { useId, useRef, useState, type MouseEvent } from "react";
import "./first-use-guide.css";

export function FirstUseGuide({
  accountId,
  autoOpen,
  onCourses,
  onHistory,
}: {
  accountId: string;
  autoOpen: boolean;
  onCourses: () => void;
  onHistory: () => void;
}) {
  const id = useId();
  // Only a display preference is stored; never answers, credentials or progress.
  const preference = `unnc:first-use-guide:v1:${accountId}`;
  const [dismissed] = useState(() => {
    try {
      return localStorage.getItem(preference) === "dismissed";
    } catch {
      return false;
    }
  });
  // The guide can mount during a read. Follow the eventual empty state until
  // its first toggle, then retain its UI state without remounting focused links.
  const [opened, setOpened] = useState<boolean | null>(null);
  const open = opened ?? (autoOpen && !dismissed);
  const manualToggle = useRef(false);
  const follow = (event: MouseEvent<HTMLAnchorElement>, action: () => void) => {
    if (
      event.button ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    action();
  };
  return (
    <details
      className="first-use-guide"
      open={open}
      onToggle={(event) => {
        const expanded = event.currentTarget.open;
        setOpened(expanded);
        if (!expanded && manualToggle.current) {
          try {
            localStorage.setItem(preference, "dismissed");
          } catch {
            /* The guide remains usable without device storage. */
          }
        }
        manualToggle.current = false;
      }}
    >
      <summary
        id={`${id}-title`}
        onClick={() => {
          manualToggle.current = true;
        }}
      >
        首次使用指南<span>{open ? "收起" : "随时查看"}</span>
      </summary>
      <div aria-labelledby={`${id}-title`}>
        <p>按需要走下一步；这里是使用说明，不代表你的完成进度。</p>
        <ol>
          <li>
            <strong>建一门课</strong>
            <p>在“课程与资料”填写课程名称；已建课可直接打开。</p>
          </li>
          <li>
            <strong>上传并找回原件</strong>
            <p>
              选择资料上传，核对课程后归档。生成题目默认可选，不影响归档原件。
            </p>
          </li>
          <li>
            <strong>从这份资料练习</strong>
            <p>
              在资料操作中选择“去练习”；没有题目时，按练习页提示生成回忆题。
            </p>
          </li>
          <li>
            <strong>看报告，再回访</strong>
            <p>
              全部有效作答并确认保存后才能批改。报告保留原答，之后可从“练习记录”找回。
            </p>
          </li>
        </ol>
        <nav aria-label="首次使用入口">
          <a href="/courses" onClick={(event) => follow(event, onCourses)}>
            打开课程与资料
          </a>
          <a href="/history" onClick={(event) => follow(event, onHistory)}>
            查看练习记录
          </a>
        </nav>
        <p className="first-use-save-note">
          上传或保存结果待确认时，保留原操作核对；指南不会代你提交、出题或批改。
        </p>
      </div>
    </details>
  );
}
