import {
  useId,
  useState,
  type ChangeEventHandler,
  type DragEvent,
  type RefObject,
} from "react";
import { FileText, Upload, X } from "lucide-react";
import {
  MAX_NEW_UPLOAD_BYTES,
  requiresLargeUpload,
} from "../../lib/intake/upload-limits";
import "./upload-entry.css";

function selectionError(file: File, largeUploads: boolean) {
  if (/\.ppt$/i.test(file.name))
    return "这是旧版 PowerPoint 文件。请用 PowerPoint 或 WPS 另存为 .pptx，或导出为 PDF 后再选择。仅改后缀无法转换格式。";
  if (!/\.(pdf|pptx|docx|png|jpe?g)$/i.test(file.name))
    return "格式不支持。请选择 PDF、PPTX、DOCX、PNG 或 JPEG 文件。";
  if (file.name.length > 200 || /[\x00-\x1f\x7f/\\]/.test(file.name))
    return "请先缩短文件名至 200 个字符以内，并移除路径和控制字符。";
  if (!file.size) return "文件为空。请重新选择有内容的文件。";
  if (file.size > MAX_NEW_UPLOAD_BYTES)
    return "文件超过 90 MB。请拆分或压缩后重新选择。";
  if (!largeUploads && requiresLargeUpload(file))
    return "直接上传的图片最多 8 MB，其他文件最多 20 MB。请压缩或拆分后重新选择。";
  return "";
}

function replaceFile(input: HTMLInputElement, file: File | null) {
  const transfer = new DataTransfer();
  if (file) transfer.items.add(file);
  input.files = transfer.files;
}

export function UploadFilePicker({
  file,
  inputRef,
  selectionIssue,
  onSelectionIssue,
  largeUploads = false,
  autoFocus,
  disabled,
  onChange,
}: {
  file: File | null;
  inputRef: RefObject<HTMLInputElement | null>;
  selectionIssue?: string;
  onSelectionIssue?: (issue: string) => void;
  largeUploads?: boolean;
  autoFocus?: boolean;
  disabled: boolean;
  onChange: ChangeEventHandler<HTMLInputElement>;
}) {
  const descriptionId = useId();
  const [localIssue, setLocalIssue] = useState("");
  const issue = selectionIssue ?? localIssue;
  const setIssue = onSelectionIssue ?? setLocalIssue;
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
    const files = event.dataTransfer.files;
    if (!input || !files.length) return;
    if (files.length > 1) {
      setIssue("每次只能上传一个文件。请单独拖入要上传的文件。");
      return;
    }
    replaceFile(input, files[0]);
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };
  return (
    <div
      className={"upload-file-picker" + (dragging ? " is-dragover" : "")}
      data-file-drop-zone=""
      data-empty={!file && !issue ? "" : undefined}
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
          aria-describedby={
            issue
              ? descriptionId + " " + descriptionId + "-error"
              : descriptionId
          }
          disabled={disabled}
          onChange={(event) => {
            const next = event.currentTarget.files?.[0];
            const error = next ? selectionError(next, largeUploads) : "";
            setIssue(error);
            if (error) {
              replaceFile(event.currentTarget, file);
              return;
            }
            onChange(event);
          }}
        />
        <span aria-hidden="true">
          <Upload size={18} />
          {file ? "更换文件" : "选择文件"}
        </span>
      </label>
      <div className="upload-file-description" id={descriptionId}>
        <div className="upload-file-status-group" role="status">
          {dragging ? (
            <p className="upload-file-name">松开即可选择文件</p>
          ) : file ? (
            <>
              <p className="upload-file-name">
                <FileText size={16} aria-hidden="true" />
                <span title={file.name}>{file.name}</span>
              </p>
              <small className="upload-file-meta">
                {file.name.split(".").pop()?.toUpperCase()} ·{" "}
                {file.size >= 1_000_000
                  ? (file.size / 1_000_000).toFixed(2) + " MB"
                  : Math.max(1, Math.round(file.size / 1000)) + " KB"}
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
      {file && !disabled && (
        <button
          type="button"
          className="upload-remove"
          onClick={() => {
            const input = inputRef.current;
            if (!input) return;
            input.value = "";
            input.dispatchEvent(new Event("change", { bubbles: true }));
            input.focus();
          }}
        >
          <X size={16} aria-hidden="true" />
          移除文件
        </button>
      )}
      {issue && (
        <p
          id={descriptionId + "-error"}
          className="intake-error upload-selection-issue"
          role="alert"
        >
          {issue}
          {file && (
            <>
              未更换文件。
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  setIssue("");
                  inputRef.current?.focus();
                }}
              >
                继续使用原文件
              </button>
            </>
          )}
        </p>
      )}
    </div>
  );
}
