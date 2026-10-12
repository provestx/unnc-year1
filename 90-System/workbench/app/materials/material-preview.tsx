"use client";
import { useEffect, useState } from "react";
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
  const [error, setError] = useState("");
  const display = selectMaterialPreview(
    materialVersionId,
    access,
    personalOriginal,
  );
  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    void fetch("/api/local/v2/materials/eligibility", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        "X-Workbench-CSRF": csrfToken,
      },
      body: JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        materialVersionId,
      }),
    })
      .then(async (response) => {
        if (!response.ok) throw Error();
        const value = eligibility.parse(await response.json());
        if (value.materialVersionId !== materialVersionId) throw Error();
        if (alive) setAccess(value);
      })
      .catch(() => {
        if (alive) setError("课件资格读取未完成，请稍后重试。");
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [materialVersionId, csrfToken]);
  const loadInitial = async () => {
    setError("");
    try {
      const response = await fetch(
        "/api/local/v2/materials/initial-questions?materialVersionId=" +
          encodeURIComponent(materialVersionId),
        { credentials: "same-origin", cache: "no-store" },
      );
      if (!response.ok) throw Error();
      const value = questions.parse(await response.json());
      if (value.materialVersionId !== materialVersionId) throw Error();
      setInitial(value);
    } catch {
      setInitial(null);
      setError("初始题读取未完成，当前没有可显示的验证题集。");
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
          <button disabled>净副本尚未验证</button>
        )}
        <button
          disabled={!display.initialReady}
          onClick={() => void loadInitial()}
        >
          查看可靠初始题
        </button>
      </div>
      <p>
        {display.originalId && "本人课件优先查看私人原件。"}
        仅已验证的净副本和可靠初始题可共享。本人待办、作答与评分保持私有。
      </p>
      {error && <p role="alert">{error}</p>}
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
