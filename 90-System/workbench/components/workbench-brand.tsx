import { BookOpen } from "lucide-react";
import "./workbench-brand.css";

export function WorkbenchBrand() {
  return (
    <div className="workbench-brand">
      <div className="workbench-brand-mark" aria-hidden="true">
        <BookOpen size={21} strokeWidth={1.8} />
      </div>
      <div className="workbench-brand-copy">
        <strong>学习工作台</strong>
        <span>UNNC</span>
      </div>
    </div>
  );
}
