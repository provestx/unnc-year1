"use client";

import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Upload, X } from "lucide-react";
import { Button } from "./ui/button";
import "./practice-upload-card.css";

const privacyAttributes = [
  "data-workbench-revalidating",
  "data-workbench-session-hidden",
  "data-workbench-maintenance",
];
const privacyBlocked = () =>
  privacyAttributes.some((name) => document.documentElement.hasAttribute(name));

// The same native dialog and editor remain mounted in both presentations.
// showModal moves the existing node into the top layer without a React portal.
export function PracticeUploadCard({
  floating,
  canUpload,
  children,
}: {
  floating: boolean;
  canUpload: boolean;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const descriptionId = useId();
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (element.open) element.close();
    if (!floating) element.setAttribute("open", "");
    // Gate transitions close the top layer immediately and release its inert
    // background, so the existing session/maintenance controls stay reachable.
    const observer = new MutationObserver(() => {
      if (floating && privacyBlocked() && element.open) element.close();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: privacyAttributes,
    });
    return () => observer.disconnect();
  }, [floating]);
  return (
    <>
      {floating && canUpload && (
        <div className="practice-upload-toolbar">
          <Button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={open}
            onClick={() => {
              if (!privacyBlocked() && dialog.current && !dialog.current.open) {
                dialog.current.showModal();
                setOpen(true);
              }
            }}
          >
            <Upload size={17} aria-hidden="true" />
            上传资料
          </Button>
        </div>
      )}
      <dialog
        ref={dialog}
        className={
          floating ? "practice-upload-card" : "practice-upload-card-inline"
        }
        role={floating ? "dialog" : "presentation"}
        aria-labelledby={floating ? titleId : undefined}
        aria-describedby={floating ? descriptionId : undefined}
        onClose={() => setOpen(false)}
        onClick={(event) => {
          if (!floating || event.target !== event.currentTarget) return;
          const box = event.currentTarget.getBoundingClientRect();
          if (
            event.clientX < box.left ||
            event.clientX > box.right ||
            event.clientY < box.top ||
            event.clientY > box.bottom
          )
            event.currentTarget.close();
        }}
      >
        <header className="practice-upload-card-heading" hidden={!floating}>
          <div>
            <h2 id={titleId}>上传资料</h2>
            <p id={descriptionId}>关闭卡片后，当前文件与上传草稿仍会保留。</p>
          </div>
          <Button
            type="button"
            variant="ghost"
            aria-label="关闭上传卡片"
            onClick={() => dialog.current?.close()}
          >
            <X size={20} aria-hidden="true" />
          </Button>
        </header>
        {children}
      </dialog>
    </>
  );
}
