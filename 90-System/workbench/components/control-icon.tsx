import type { LucideIcon } from "lucide-react";

/** Fixed 16px glyph so waiting labels and icon swaps cannot change control size. */
export const CONTROL_ICON_PX = 16;

export function ControlIcon({
  icon: Icon,
  className,
}: {
  icon: LucideIcon;
  className?: string;
}) {
  return (
    <Icon
      className={className ? `control-icon ${className}` : "control-icon"}
      size={CONTROL_ICON_PX}
      width={CONTROL_ICON_PX}
      height={CONTROL_ICON_PX}
      aria-hidden="true"
    />
  );
}
