"use client";

import {
  useCallback,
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
  title = "上传资料",
  description,
  serviceNotice,
  floating,
  canUpload,
  showTrigger = true,
  open: requestedOpen,
  onOpenChange,
  id,
  children,
}: {
  title?: string;
  description?: string;
  serviceNotice?: string;
  floating: boolean;
  canUpload: boolean;
  showTrigger?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  id?: string;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pointerStartTarget = useRef<EventTarget | null>(null);
  const [localOpen, setLocalOpen] = useState(false);
  const open = requestedOpen ?? localOpen;
  const changeOpen = useCallback(
    (value: boolean) => {
      setLocalOpen(value);
      onOpenChange?.(value);
    },
    [onOpenChange],
  );
  const ownDialogId = useId();
  const dialogId = id ?? ownDialogId;
  const titleId = useId();
  const descriptionId = useId();
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (!floating) {
      if (element.matches(":modal")) element.close();
      element.setAttribute("open", "");
    } else if (open && canUpload && !privacyBlocked()) {
      if (element.open && !element.matches(":modal")) element.close();
      if (!element.open) element.showModal();
    } else {
      if (element.open) element.close();
      if (open) {
        // Reject a request that the native surface cannot present. Defer the
        // acknowledgement so this DOM synchronization never cascades renders.
        let current = true;
        queueMicrotask(() => {
          if (current) changeOpen(false);
        });
        return () => {
          current = false;
        };
      }
    }
  }, [floating, open, canUpload, changeOpen]);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    // Gate transitions close the top layer immediately and release its inert
    // background, so the existing session/maintenance controls stay reachable.
    const observer = new MutationObserver(() => {
      if (floating && privacyBlocked()) {
        if (element.open) element.close();
        changeOpen(false);
      }
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: privacyAttributes,
    });
    return () => observer.disconnect();
  }, [floating, changeOpen]);
  return (
    <>
      {floating && canUpload && showTrigger && (
        <div className="practice-upload-toolbar">
          <Button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-controls={dialogId}
            onClick={() => {
              if (!privacyBlocked()) changeOpen(true);
            }}
          >
            <Upload size={17} aria-hidden="true" />
            上传资料
          </Button>
        </div>
      )}
      <dialog
        id={dialogId}
        ref={dialog}
        className={
          floating ? "practice-upload-card" : "practice-upload-card-inline"
        }
        role={floating ? "dialog" : "presentation"}
        aria-labelledby={floating ? titleId : undefined}
        aria-describedby={floating && description ? descriptionId : undefined}
        onClose={() => {
          // A previous close event may arrive after a new open request.
          if (!dialog.current?.open) changeOpen(false);
        }}
        onPointerDown={(event) => {
          pointerStartTarget.current = event.target;
        }}
        onPointerUp={(event) => {
          if (!floating) return;
          const startedOnBackdrop =
            pointerStartTarget.current === event.currentTarget;
          pointerStartTarget.current = null;
          if (!startedOnBackdrop || event.target !== event.currentTarget)
            return;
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
            <h2 id={titleId}>{title}</h2>
            {description && <p id={descriptionId}>{description}</p>}
          </div>
          <span className="upload-service-status" role="status">
            {serviceNotice}
          </span>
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
