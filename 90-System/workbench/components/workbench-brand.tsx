import "./workbench-brand.css";
import { GraduationCap } from "lucide-react";

export function WorkbenchBrand() {
  return (
    <div className="workbench-brand">
      <div className="workbench-brand-icon">
        <GraduationCap className="size-4" aria-hidden="true" />
      </div>
      <div className="workbench-brand-copy">
        <span className="workbench-brand-name">UNNCStudy</span>
        <span className="workbench-brand-sub">个人学习书桌</span>
      </div>
    </div>
  );
}
