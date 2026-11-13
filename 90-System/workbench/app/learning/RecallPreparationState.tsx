"use client";

import { FolderOpen } from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import { Button } from "../../components/ui/button";
import "./recall-preparation.css";

// The workspace keeps ownership of material reads and their retry action.
// This fills the recall entry only while there is no material to select.
export function RecallPreparationState({
  state,
  materialCount,
  onCourses,
  title = "准备回忆练习",
}: {
  state: "loading" | "ready" | "failed";
  materialCount: number;
  onCourses: () => void;
  title?: string;
}) {
  if (materialCount > 0 || state === "failed") return null;
  return (
    <section
      className="recall-preparation-state stage2-empty-action"
      aria-label={title}
      aria-busy={state === "loading"}
    >
      <h3>{title}</h3>
      {state === "loading" ? (
        <p role="status">
          <span className="recall-preparation-waiting" aria-hidden="true" />
          正在读取可练习的资料…
        </p>
      ) : (
        <>
          <p>
            当前没有可选的练习资料。请先前往课程资料上传或打开一份资料，归档后就可以在这里生成练习题。
          </p>
          <Button type="button" onClick={onCourses}>
            <ControlIcon icon={FolderOpen} />
            前往课程资料
          </Button>
        </>
      )}
    </section>
  );
}
