"use client";

import { FolderOpen, Upload } from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import { Button } from "../../components/ui/button";
import "./recall-preparation.css";

// The workspace keeps ownership of material reads and their retry action.
// This fills the recall entry only while there is no material to select.
export function RecallPreparationState({
  state,
  materialCount,
  onCourses,
  onUpload,
  title = "准备回忆练习",
}: {
  state: "loading" | "ready" | "failed";
  materialCount: number;
  onCourses: () => void;
  onUpload?: () => void;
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
          <p>还没有可练习的资料。上传并保存到课程后，就可以生成练习题。</p>
          {onUpload && (
            <Button type="button" onClick={onUpload}>
              <ControlIcon icon={Upload} />
              上传资料
            </Button>
          )}
          <Button
            type="button"
            variant={onUpload ? "outline" : "default"}
            onClick={onCourses}
          >
            <ControlIcon icon={FolderOpen} />
            前往课程资料
          </Button>
        </>
      )}
    </section>
  );
}
