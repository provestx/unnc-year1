import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { toast } from "sonner";
import { createRoot } from "react-dom/client";
import { CommandDialog, CommandInput } from "../../../components/ui/command";
import { CoursePicker } from "../../../components/course-picker";
import { PracticeUploadCard } from "../../../components/practice-upload-card";
import { UploadFilePicker } from "../../../app/intake/UploadFilePicker";
import { SavedPracticeDialog } from "../../../app/learning/SavedPracticeDialog";
import { Switch } from "../../../components/ui/switch";
import { DebouncedSearchInput } from "../../../components/debounced-search-input";
import { FileDropGuard } from "../../../components/file-drop-guard";
import { NearLimitHint } from "../../../components/near-limit-hint";
import { Toaster } from "../../../components/ui/sonner";

function App() {
  const fileInput = useRef<HTMLInputElement>(null);
  const entryButton = useRef<HTMLButtonElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [searchCommitted, setSearchCommitted] = useState("");
  const [searchValue, setSearchValue] = useState("");
  const [uploadOpen, setUploadOpen] = useState(false);
  const [practiceOpen, setPracticeOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [name, setName] = useState("资料");
  const [followup, setFollowup] = useState("");
  const [followupSubmits, setFollowupSubmits] = useState(0);
  const [followupPending, setFollowupPending] = useState(false);
  const composingName = useRef(false);
  useEffect(() => {
    toast("ready");
  }, []);
  return (
    <>
      <FileDropGuard />
      <Toaster />
      <button
        ref={entryButton}
        type="button"
        onClick={() => setPracticeOpen(true)}
      >
        Open saved practice
      </button>
      <button type="button" onClick={() => setCommandOpen(true)}>
        Open command
      </button>
      <CommandDialog open={commandOpen} onOpenChange={setCommandOpen}>
        <CommandInput placeholder="Type a command" />
      </CommandDialog>
      <section data-testid="course-picker">
        <CoursePicker
          selectedId="c1"
          onSelect={() => true}
          courses={[
            { id: "c1", name: "Mathematics", code: "MATH1045" },
            { id: "c2", name: "Programming", code: "COMP1047" },
          ]}
        />
      </section>
      <button type="button" onClick={() => setUploadOpen(true)}>
        Open upload card
      </button>
      <PracticeUploadCard
        floating
        canUpload
        showTrigger={false}
        open={uploadOpen}
        onOpenChange={setUploadOpen}
      >
        <p data-testid="upload-card-body">
          可拖选这段文字。{"长文本 ".repeat(40)}
        </p>
      </PracticeUploadCard>
      <UploadFilePicker
        file={file}
        inputRef={fileInput}
        disabled={false}
        onChange={(event) => setFile(event.target.files?.[0] ?? null)}
      />
      <input
        data-testid="standalone-file"
        type="file"
        accept=".pdf,.pptx,.docx,.png,.jpg,.jpeg"
        aria-label="重新选择原文件"
      />
      {practiceOpen && (
        <SavedPracticeDialog
          entry={{
            sessionId: "synthetic",
            revision: "1",
            createdAt: "2026-10-01T00:00:00.000Z",
            updatedAt: "2026-10-01T00:00:00.000Z",
            state: "active",
            summary: {
              readOnly: false,
              materialVersionId: "synthetic-material-version",
              materialTitle: "Synthetic saved practice title",
              answeredQuestions: 1,
              totalQuestions: 1,
              hasFeedback: false,
              sourceAvailable: true,
            },
            mode: "recall",
          }}
          session={{
            ownerId: "synthetic-owner",
            sessionId: "synthetic",
            revision: "1",
            createdAt: "2026-10-01T00:00:00.000Z",
            updatedAt: "2026-10-01T00:00:00.000Z",
            archivedAt: null,
            retentionUntil: null,
            state: "active",
            mode: "recall",
            source: {
              selection: {
                materialVersionId: "00000000-0000-4000-8000-000000000001",
                setId: "00000000-0000-4000-8000-000000000002",
                setRevision: "1",
                questionIds: ["Q1"],
              },
              fingerprint: "synthetic-fingerprint",
              questions: [
                {
                  questionId: "Q1",
                  prompt: "Synthetic question",
                  sources: [],
                },
              ],
            },
            answers: [
              {
                answerId: "A1",
                questionId: "Q1",
                text: "Saved answer",
                savedAt: "2026-10-01T00:00:00.000Z",
                grade: null,
              },
            ],
            job: null,
          }}
          busy={false}
          writing={false}
          pending={false}
          error=""
          recovery={null}
          entryButton={entryButton}
          onClose={() => setPracticeOpen(false)}
          onContinue={() => {}}
          onDelete={() => {}}
          onRestore={() => {}}
          onRetry={() => {}}
        />
      )}
      <label>
        搜索文件名
        <DebouncedSearchInput
          aria-label="搜索文件名"
          value={searchValue}
          delay={250}
          onCommit={(next) => {
            setSearchCommitted(next);
            setSearchValue(next);
          }}
        />
      </label>
      <p data-testid="search-committed">{searchCommitted}</p>
      <button
        type="button"
        data-testid="search-external"
        onClick={() => setSearchValue("external")}
      >
        外部写入
      </button>
      <div
        data-testid="touch-row"
        style={{ display: "flex", gap: 32, alignItems: "center" }}
      >
        <Switch aria-label="示例开关" />
        <button
          type="button"
          data-slot="combobox-clear"
          className="touch-hit-area"
          style={{ width: 24, height: 24 }}
          aria-label="清除"
        />
      </div>
      <form
        data-testid="name-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (composingName.current) return;
          event.currentTarget.dataset.saved = String(
            Number(event.currentTarget.dataset.saved ?? "0") + 1,
          );
          setName("saved");
        }}
      >
        <input
          aria-label="资料显示名称"
          defaultValue="资料"
          maxLength={200}
          onCompositionStart={() => {
            composingName.current = true;
          }}
          onCompositionEnd={() => {
            composingName.current = false;
          }}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              (event.nativeEvent.isComposing || event.keyCode === 229)
            )
              event.stopPropagation();
          }}
        />
        <NearLimitHint value={name} max={200} />
        <button type="submit">保存名称</button>
      </form>
      <textarea
        aria-label="继续追问"
        maxLength={1000}
        value={followup}
        onChange={(event) => setFollowup(event.target.value)}
        onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
          if (
            !(event.metaKey || event.ctrlKey) ||
            event.key !== "Enter" ||
            event.nativeEvent.isComposing ||
            event.repeat
          )
            return;
          event.preventDefault();
          if (followupPending || !event.currentTarget.value.trim()) return;
          setFollowupPending(true);
          setFollowupSubmits((count) => count + 1);
        }}
      />
      <NearLimitHint value={followup} max={1000} />
      <p data-testid="followup-submits">{followupSubmits}</p>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
