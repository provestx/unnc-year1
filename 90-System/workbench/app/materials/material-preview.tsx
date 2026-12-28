"use client";
import {
  ClipboardCheck,
  FileText,
  LoaderCircle,
  RefreshCw,
} from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import { PdfAnnotations } from "./PdfAnnotations";
import { StudyText } from "../../components/StudyText";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { uuid, type InitialQuestionSet } from "../../lib/stage2-contracts";
import { initialSetSchema } from "../../lib/learning/domain";
import {
  personalOriginalSchema,
  selectMaterialPreview,
  type PersonalOriginal,
} from "../../lib/materials/display";

const previewDescriptor = z
  .object({
    contractVersion: z.literal("unnc-stage2-v1"),
    materialVersionId: uuid,
    personalOriginal: personalOriginalSchema.nullable(),
  })
  .strict();
const questions = initialSetSchema;

type PreviewProps = {
  materialVersionId: string;
  csrfToken: string;
  personalOriginal?: PersonalOriginal | null;
  scopeKey?: string;
  isOwned?: boolean;
};
export function MaterialPreview(props: PreviewProps) {
  return (
    <BoundPreview
      key={
        props.materialVersionId +
        ":" +
        props.csrfToken +
        ":" +
        (props.scopeKey ?? "")
      }
      {...props}
    />
  );
}
function BoundPreview({
  materialVersionId,
  personalOriginal = null,
  isOwned = false,
}: PreviewProps) {
  const [access, setAccess] = useState<PersonalOriginal | null>(
    personalOriginal,
  );
  const [initial, setInitial] = useState<InitialQuestionSet | null>(null);
  const [accessError, setAccessError] = useState("");
  const [initialError, setInitialError] = useState("");
  const [accessBusy, setAccessBusy] = useState(true);
  const [initialBusy, setInitialBusy] = useState(false);
  const accessRequest = useRef<AbortController | null>(null);
  const initialRequest = useRef<AbortController | null>(null);
  const display = selectMaterialPreview(materialVersionId, access);
  const loadAccess = useCallback(async () => {
    if (accessRequest.current) return;
    const controller = new AbortController();
    accessRequest.current = controller;
    try {
      const response = await fetch(
        "/api/local/v2/materials/preview?materialVersionId=" +
          encodeURIComponent(materialVersionId),
        {
          credentials: "same-origin",
          cache: "no-store",
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(30000),
          ]),
        },
      );
      if (!response.ok) throw Error();
      const value = previewDescriptor.parse(await response.json());
      if (value.materialVersionId !== materialVersionId) throw Error();
      if (accessRequest.current === controller)
        setAccess(value.personalOriginal);
    } catch {
      if (accessRequest.current === controller)
        setAccessError("资料状态读取未完成，请稍后重试。");
    } finally {
      if (accessRequest.current === controller) {
        accessRequest.current = null;
        setAccessBusy(false);
      }
    }
  }, [materialVersionId]);
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) void loadAccess();
    });
    return () => {
      active = false;
      accessRequest.current?.abort();
      initialRequest.current?.abort();
      accessRequest.current = null;
      initialRequest.current = null;
    };
  }, [loadAccess]);
  const loadInitial = async () => {
    if (initialRequest.current || !display.initialReady) return;
    const controller = new AbortController();
    initialRequest.current = controller;
    setInitialBusy(true);
    setInitialError("");
    try {
      const response = await fetch(
        "/api/local/v2/materials/initial-questions?materialVersionId=" +
          encodeURIComponent(materialVersionId),
        {
          credentials: "same-origin",
          cache: "no-store",
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(30000),
          ]),
        },
      );
      if (!response.ok) throw Error();
      const value = questions.parse(await response.json());
      if (value.materialVersionId !== materialVersionId) throw Error();
      if (initialRequest.current === controller) setInitial(value);
    } catch {
      if (initialRequest.current === controller) {
        setInitial(null);
        setInitialError("初始题读取未完成，当前没有可显示的题集。");
      }
    } finally {
      if (initialRequest.current === controller) {
        initialRequest.current = null;
        setInitialBusy(false);
      }
    }
  };
  return (
    <section aria-label="此版本课件预览" className="material-preview">
      <div
        className="material-preview-toolbar"
        role="toolbar"
        aria-label="课件预览按钮栏"
      >
        {display.originalId ? (
          <a
            href={
              "/api/local/v2/materials/original?originalId=" +
              encodeURIComponent(display.originalId)
            }
            data-preferred="true"
            target="_blank"
            rel="noopener noreferrer"
          >
            我的私人原件
          </a>
        ) : isOwned || personalOriginal ? (
          <button
            type="button"
            disabled
            data-preferred="true"
            aria-busy={accessBusy}
          >
            <ControlIcon icon={FileText} />
            我的私人原件
          </button>
        ) : null}
        <button
          type="button"
          disabled={!display.initialReady || initialBusy}
          aria-busy={initialBusy}
          onClick={() => void loadInitial()}
        >
          <ControlIcon icon={ClipboardCheck} />
          查看回忆题
        </button>
      </div>
      <p>
        {(display.originalId || personalOriginal || isOwned) &&
          "资料优先查看私人原件。"}
        本人待办、作答与评分保持私有。
      </p>
      {display.originalId && (
        <PdfAnnotations
          materialVersionId={materialVersionId}
          originalId={display.originalId}
        />
      )}
      {accessBusy && (
        <p role="status">
          <LoaderCircle className="spin" size={14} aria-hidden="true" />{" "}
          正在读取资料状态。
        </p>
      )}
      {!accessBusy && !accessError && isOwned && !display.originalId && (
        <p>此记录未返回可用的私人原件引用。</p>
      )}
      {accessError && (
        <div>
          <p role="alert">{accessError}</p>
          <button
            type="button"
            disabled={accessBusy}
            onClick={() => {
              if (accessRequest.current) return;
              setAccessBusy(true);
              setAccessError("");
              void loadAccess();
            }}
          >
            <ControlIcon icon={RefreshCw} />
            重新读取资料状态
          </button>
        </div>
      )}
      {initialBusy && <p role="status">正在读取回忆题。</p>}
      {initialError && <p role="alert">{initialError}</p>}
      {initial?.provenance === "private_original" && (
        <p>
          这些私人回忆题依据你上传的原件段落生成，请先对照原件核实。它们只在你的账号中使用。
        </p>
      )}
      {initial?.provenance === "private_ocr" && (
        <p>
          这些题目依据 AI 识别的页面文字生成，识别结果未经人工核实，请对照原件。
        </p>
      )}
      {initial && (
        <ol>
          {initial.questions.map((q) => (
            <li key={q.questionId}>
              <StudyText>{q.prompt}</StudyText>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
