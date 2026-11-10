import {
  useId,
  useState,
  type ChangeEventHandler,
  type DragEvent,
  type RefObject,
} from "react";
import { FileText, Upload } from "lucide-react";
import "./upload-entry.css";

function assignDroppedFiles(
  input: HTMLInputElement,
  files: FileList | undefined,
) {
  if (!files?.length) return;
  const transfer = new DataTransfer();
  const chosen = input.multiple ? [...files] : [files[0]];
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
        <p className="upload-file-name" role="status">
          {file && <FileText size={16} aria-hidden="true" />}
          <span>{file ? file.name : "尚未选择文件"}</span>
        </p>
        <small>
          {file
            ? `${Math.max(1, Math.round(file.size / 1024))} KB`
            : "PDF、PPTX、DOCX、PNG/JPEG"}
        </small>
      </div>
    </div>
  );
}
