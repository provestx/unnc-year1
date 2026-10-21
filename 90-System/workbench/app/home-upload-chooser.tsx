"use client";
import { CalendarDays, BookOpen } from "lucide-react";
import { PracticeUploadCard } from "../components/practice-upload-card";
export function HomeUploadChooser({
  open,
  onOpenChange,
  available,
  onChoose,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  available: boolean;
  onChoose: (kind: "schedule" | "material") => void;
}) {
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
        <button disabled={!available} onClick={() => onChoose("schedule")}>
          <CalendarDays aria-hidden="true" />
          <span>
            <strong>上传日程</strong>
            <small>
              上传课表、作业或考试安排的文档或截图，识别后核对日期。
            </small>
          </span>
        </button>
        <button disabled={!available} onClick={() => onChoose("material")}>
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
