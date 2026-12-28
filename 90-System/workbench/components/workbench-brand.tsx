import "./workbench-brand.css";

export function WorkbenchBrand() {
  return (
    <div className="workbench-brand">
      <span className="workbench-monogram" aria-hidden="true">
        U
      </span>
      <div className="workbench-brand-copy">
        <span className="workbench-brand-name">UNNCStudy</span>
        <span className="workbench-brand-sub">个人学习工作台</span>
      </div>
    </div>
  );
}
