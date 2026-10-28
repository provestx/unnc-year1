import { LoaderCircle } from "lucide-react";
import type { ReactNode } from "react";

// The caller owns the real pending condition and any live-region semantics.
export function InlinePending({ children }: { children: ReactNode }) {
  return (
    <span className="inline-pending">
      <LoaderCircle
        className="inline-pending-icon"
        size={16}
        aria-hidden="true"
      />
      <span>{children}</span>
    </span>
  );
}
