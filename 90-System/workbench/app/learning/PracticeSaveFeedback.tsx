"use client";

import type { ReactNode } from "react";
import { Info, Save } from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../../components/ui/popover";
import "./practice-save-feedback.css";

// Frequent save transitions keep the answering surface in one document position.
// Detailed errors and the original operation's recovery controls stay available
// without being repeatedly inserted above the question the learner is editing.
export function PracticeSaveFeedback({
  progress,
  status,
  recovery = false,
  children,
}: {
  progress: ReactNode;
  status: string;
  recovery?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="practice-save-feedback">
      <div className="recall-answer-status" role="status" aria-live="polite">
        <span className="recall-answer-count">{progress}</span>
        <span className="practice-save-feedback-message">{status}</span>
      </div>
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="practice-save-feedback-trigger"
            data-practice-feedback-trigger
            data-first-practice={recovery ? "save-recovery" : undefined}
          >
            <ControlIcon icon={recovery ? Save : Info} />
            {recovery ? "保存与恢复" : "保存详情"}
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="practice-save-feedback-popover"
          aria-label="本轮保存状态与恢复"
        >
          <p className="practice-save-feedback-current">{status}</p>
          {children}
        </PopoverContent>
      </Popover>
    </div>
  );
}
