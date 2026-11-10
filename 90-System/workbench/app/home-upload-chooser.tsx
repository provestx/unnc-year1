"use client";
import { useEffect, useState } from "react";
import { CalendarDays, BookOpen } from "lucide-react";
import { PracticeUploadCard } from "../components/practice-upload-card";
import { beginPending } from "@/hooks/use-action-pending";
export function HomeUploadChooser({
  open,
  onOpenChange,
  available,
  onChoose,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  available: boolean;
  onChoose: (kind: "schedule" | "material") => boolean | void;
}) {
  const [chosen, setChosen] = useState<"schedule" | "material" | null>(null);
  useEffect(() => {
    if (!open) setChosen(null);
  }, [open]);
  const pick = (kind: "schedule" | "material") => {
    beginPending(() => setChosen(kind));
    if (onChoose(kind) === false) setChosen(null);
  };
  return (
    <PracticeUploadCard
      title="选择上传内容"
      floating
      canUpload
      showTrigger={false}
      open={open}
      onOpenChange={onOpenChange}
    >
      <p>上传内容保存在本人账号中，按课程整理。</p>
      {!available && <p role="status">正在确认上传权限，请稍后重试。</p>}
      <div className="home-upload-options">
        <button
          disabled={!available || chosen !== null}
          aria-busy={chosen === "schedule" || undefined}
          onClick={() => pick("schedule")}
        >
          <CalendarDays aria-hidden="true" />
          <span>
            <strong>上传日程</strong>
            <small>
              上传课表、作业或考试安排的文档或截图，识别后核对日期。
            </small>
          </span>
        </button>
        <button
          disabled={!available || chosen !== null}
          aria-busy={chosen === "material" || undefined}
          onClick={() => pick("material")}
        >
          <BookOpen aria-hidden="true" />
          <span>
            <strong>上传资料</strong>
            <small>上传讲义、笔记等资料，选择课程并核对分类。</small>
          </span>
        </button>
      </div>
    </PracticeUploadCard>
  );
}
