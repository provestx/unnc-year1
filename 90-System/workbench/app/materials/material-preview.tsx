"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  uuid,
  sha256,
  sourceUnitSchema,
  type Eligibility,
  type InitialQuestionSet,
} from "../../lib/stage2-contracts";
import { ContributorBadge, type Contributor } from "./contributor-badge";
import {
  selectMaterialPreview,
  type PersonalOriginal,
} from "../../lib/materials/display";

const eligibility = z
  .object({
    materialVersionId: uuid,
    receiptId: uuid.nullable(),
    eligible: z.boolean(),
    reason: z.enum([
      "verified_upload",
      "upload_required",
      "version_mismatch",
      "reclaimed",
    ]),
    cleanState: z.enum(["pending", "partial", "ready", "failed"]),
    availablePages: z.array(z.number().int().min(1).max(2000)).max(2000),
    initialQuestions: z.enum(["ready", "pending", "unavailable"]),
  })
  .strict();
const questions = z
  .object({
    setId: uuid,
    materialVersionId: uuid,
    revision: z.string().min(1).max(120),
    provenance: z.enum(["existing_verified", "generated_verified"]),
    questions: z
      .array(
        z
          .object({
            questionId: z.string().min(1).max(120),
            prompt: z.string().min(1).max(4000),
            sources: z
              .array(
                z
                  .object({
                    page: z.number().int().min(1).max(2000),
                    excerptHash: sha256,
                    unit: sourceUnitSchema.optional(),
                  })
                  .strict(),
              )
              .min(1)
              .max(20),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();

type PreviewProps = {
  materialVersionId: string;
  csrfToken: string;
  contributor: Contributor | null;
  personalOriginal?: PersonalOriginal | null;
};
export function MaterialPreview(props: PreviewProps) {
  return (
    <BoundPreview
      key={
        props.materialVersionId +
        ":" +
        props.csrfToken +
        ":" +
        JSON.stringify(props.personalOriginal ?? null)
      }
      {...props}
    />
  );
}
function BoundPreview({
  materialVersionId,
  csrfToken,
  contributor,
  personalOriginal = null,
}: PreviewProps) {
  const [access, setAccess] = useState<Eligibility | null>(null);
  const [initial, setInitial] = useState<InitialQuestionSet | null>(null);
  const [accessError, setAccessError] = useState("");
  const [initialError, setInitialError] = useState("");
  const [accessBusy, setAccessBusy] = useState(true);
  const [initialBusy, setInitialBusy] = useState(false);
  const accessRequest = useRef<AbortController | null>(null);
  const initialRequest = useRef<AbortController | null>(null);
  const display = selectMaterialPreview(
    materialVersionId,
    access,
    personalOriginal,
  );
  const loadAccess = useCallback(async () => {
    if (accessRequest.current) return;
    const controller = new AbortController();
    accessRequest.current = controller;
    try {
      const response = await fetch("/api/local/v2/materials/eligibility", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(30000),
        ]),
        headers: {
          "Content-Type": "application/json",
          "X-Workbench-CSRF": csrfToken,
        },
        body: JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          materialVersionId,
        }),
      });
      if (!response.ok) throw Error();
      const value = eligibility.parse(await response.json());
      if (value.materialVersionId !== materialVersionId) throw Error();
      if (accessRequest.current === controller) setAccess(value);
    } catch {
      if (accessRequest.current === controller)
        setAccessError("课件资格读取未完成，请稍后重试。");
    } finally {
      if (accessRequest.current === controller) {
        accessRequest.current = null;
        setAccessBusy(false);
      }
    }
  }, [materialVersionId, csrfToken]);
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
        setInitialError("初始题读取未完成，当前没有可显示的验证题集。");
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
        <ContributorBadge contributor={contributor} />
        {display.originalId && (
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
        )}
        {display.cleanPages.length ? (
          display.cleanPages.map((page) => (
            <a
              key={page}
              href={
                "/api/local/v2/materials/clean-page?materialVersionId=" +
                encodeURIComponent(materialVersionId) +
                "&page=" +
                page
              }
              target="_blank"
              rel="noopener noreferrer"
              data-preferred={display.preferred === "verified_clean"}
            >
              净副本 · 第 {page} 单位
            </a>
          ))
        ) : (
          <button type="button" disabled>
            净副本尚未验证
          </button>
        )}
        <button
          type="button"
          disabled={!display.initialReady || initialBusy}
          aria-busy={initialBusy}
          onClick={() => void loadInitial()}
        >
          查看可靠初始题
        </button>
      </div>
      <p>
        {display.originalId && "本人课件优先查看私人原件。"}
        仅已验证的净副本和可靠初始题可共享。本人待办、作答与评分保持私有。
      </p>
      {accessBusy && <p role="status">正在读取课件资格。</p>}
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
            重新读取课件资格
          </button>
        </div>
      )}
      {initialBusy && <p role="status">正在读取可靠初始题。</p>}
      {initialError && <p role="alert">{initialError}</p>}
      {initial && (
        <ol>
          {initial.questions.map((q) => (
            <li key={q.questionId}>{q.prompt}</li>
          ))}
        </ol>
      )}
    </section>
  );
}
