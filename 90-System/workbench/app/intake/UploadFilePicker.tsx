import {
  useId,
  useState,
  type ChangeEventHandler,
  type DragEvent,
  type RefObject,
} from "react";
import { FileText, Upload } from "lucide-react";
import "./upload-entry.css";

function fileMatchesAccept(file: File, accept: string) {
  if (!accept.trim()) return true;
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  return accept.split(",").some((raw) => {
    const token = raw.trim().toLowerCase();
    if (!token) return false;
    if (token.startsWith(".")) return name.endsWith(token);
    if (token.endsWith("/*")) return type.startsWith(token.slice(0, -1));
    return type === token;
  });
}

function assignDroppedFiles(
  input: HTMLInputElement,
  files: FileList | undefined,
) {
  if (!files?.length) return;
  const transfer = new DataTransfer();
  const matched = [...files].filter((file) =>
    fileMatchesAccept(file, input.accept),
  );
  const chosen = input.multiple ? matched : matched.slice(0, 1);
  if (!chosen.length) return;
  for (const file of chosen) transfer.items.add(file);
  input.files = transfer.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

export function UploadFilePicker({
  file,
  inputRef,
  autoFocus,
  disabled,
  onChange,
}: {
  file: File | null;
  inputRef: RefObject<HTMLInputElement | null>;
  autoFocus?: boolean;
  disabled: boolean;
  onChange: ChangeEventHandler<HTMLInputElement>;
}) {
  const descriptionId = useId();
  const [dragging, setDragging] = useState(false);
  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (![...event.dataTransfer.types].includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = disabled ? "none" : "copy";
    if (!disabled) setDragging(true);
  };
  const onDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null))
      return;
    setDragging(false);
  };
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    if (disabled) return;
    const input = inputRef.current;
    if (input) assignDroppedFiles(input, event.dataTransfer.files);
  };
  return (
    <div
      className={"upload-file-picker" + (dragging ? " is-dragover" : "")}
      data-file-drop-zone=""
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <label
        className="upload-file-button"
        data-disabled={disabled || undefined}
      >
        <input
          ref={inputRef}
          autoFocus={autoFocus}
          type="file"
          accept=".pdf,.pptx,.docx,.png,.jpg,.jpeg"
          aria-label={file ? "更换文件" : "选择文件"}
          aria-describedby={descriptionId}
          disabled={disabled}
          onChange={onChange}
        />
        <span aria-hidden="true">
          <Upload size={18} />
          {file ? "更换文件" : "选择文件"}
        </span>
      </label>
      <div className="upload-file-description" id={descriptionId}>
        <div className="upload-file-status-group" role="status">
          {file ? (
            <>
              <p className="upload-file-name">
                <FileText size={16} aria-hidden="true" />
                <span>{file.name}</span>
              </p>
              <small className="upload-file-meta">
                {Math.max(1, Math.round(file.size / 1024))} KB
              </small>
            </>
          ) : (
            <>
              <p className="upload-file-name upload-file-lead">
                <span>点击或将课件拖拽到这里</span>
              </p>
              <small className="upload-file-hint">
                支持 PDF、PPTX、DOCX、PNG、JPEG
              </small>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
