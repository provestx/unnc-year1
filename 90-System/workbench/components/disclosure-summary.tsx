import type { ComponentProps } from "react";
import { ChevronDown } from "lucide-react";
import { ControlIcon } from "./control-icon";
import { cn } from "@/lib/utils";

export function DisclosureSummary({
  className,
  children,
  ...props
}: ComponentProps<"summary">) {
  return (
    <summary className={cn("disclosure-summary", className)} {...props}>
      <ControlIcon icon={ChevronDown} />
      {children}
    </summary>
  );
}
