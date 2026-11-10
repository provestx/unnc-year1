"use client";

import { useEffect, type ComponentProps, type ReactNode } from "react";
import { Button, buttonVariants } from "./ui/button";
import type { VariantProps } from "class-variance-authority";
import { actionPendingProps, bindActionPress } from "@/lib/action-feedback";
import type { ActionResult } from "@/hooks/use-action-pending";
import { cn } from "@/lib/utils";

export function ActionPressRoot() {
  useEffect(() => bindActionPress(), []);
  return null;
}

export function WorkbenchNavProgress() {
  return (
    <div
      className="workbench-nav-progress"
      role="progressbar"
      aria-hidden="true"
    />
  );
}

export function ActionLive({ result }: { result: ActionResult | null }) {
  if (!result?.message) return null;
  return (
    <p
      role={result.tone === "alert" ? "alert" : "status"}
      aria-live={result.tone === "alert" ? "assertive" : "polite"}
    >
      {result.message}
    </p>
  );
}

export function ActionPendingLabel({
  pending = false,
  pendingLabel,
  children,
}: {
  pending?: boolean;
  pendingLabel?: ReactNode;
  children: ReactNode;
}) {
  return (
    <span className="action-control-face">
      <span className="action-control-sizer" aria-hidden="true">
        {children}
      </span>
      {pendingLabel ? (
        <span className="action-control-sizer" aria-hidden="true">
          {pendingLabel}
        </span>
      ) : null}
      <span className="action-control-label">
        {pending ? (pendingLabel ?? children) : children}
      </span>
    </span>
  );
}

export function ActionControl({
  pending = false,
  pendingLabel,
  children,
  disabled,
  className,
  variant,
  size,
  type = "button",
  ...props
}: ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    pending?: boolean;
    pendingLabel?: ReactNode;
  }) {
  const busy = pending || props["aria-busy"] === true;
  return (
    <Button
      type={type}
      variant={variant}
      size={size}
      className={cn("action-control", className)}
      {...props}
      disabled={disabled || busy}
      {...actionPendingProps(busy)}
    >
      <ActionPendingLabel pending={busy} pendingLabel={pendingLabel}>
        {children}
      </ActionPendingLabel>
    </Button>
  );
}
