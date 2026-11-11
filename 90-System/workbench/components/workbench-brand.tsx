import "./workbench-brand.css";
import { GraduationCap } from "lucide-react";

export function WorkbenchBrand() {
  return (
    <div className="workbench-brand">
      <div className="workbench-brand-icon">
        <GraduationCap className="size-4" aria-hidden="true" />
      </div>
      <span>UNNCStudy</span>
    </div>
  );
}
