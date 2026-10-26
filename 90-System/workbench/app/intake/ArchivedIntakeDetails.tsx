"use client";
import { MaterialNameEditor } from "../materials/MaterialNameEditor";
import { useEffect, useState } from "react";
import { z } from "zod";
import type { CourseIdentity, IntakeStatus } from "../../lib/stage2-contracts";
import { uuid } from "../../lib/stage2-contracts";
import {
  personalOriginalSchema,
  type PersonalOriginal,
} from "../../lib/materials/display";
import { MaterialPreview } from "../materials/material-preview";
export function ArchivedIntakeDetails({
  status,
  accountId,
  courses,
  csrfToken,
  onPractice,
  onMaterial,
}: {
  status: IntakeStatus;
  accountId: string;
  courses: readonly CourseIdentity[];
  csrfToken: string;
  onPractice?: (materialVersionId: string) => void;
  onMaterial?: (materialVersionId: string, courseId?: string) => void;
}) {
  const receipt = status.receipt;
  const version = receipt?.materialVersionId;
  const [original, setOriginal] = useState<PersonalOriginal | null>(null);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!version) return;
    let active = true;
    void fetch(
      "/api/local/v2/materials/preview?materialVersionId=" +
        encodeURIComponent(version),
      {
        credentials: "same-origin",
        cache: "no-store",
        signal: AbortSignal.timeout(30000),
      },
    )
      .then(async (response) => {
        if (!response.ok) throw Error();
        const value = z
          .object({
            contractVersion: z.literal("unnc-stage2-v1"),
            materialVersionId: uuid,
            personalOriginal: personalOriginalSchema.nullable(),
          })
          .strict()
          .parse(await response.json());
        if (value.materialVersionId !== version) throw Error();
        if (active) {
          setOriginal(value.personalOriginal);
          setFailed(false);
          setLoaded(true);
        }
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [version, retry]);
  if (!version)
    return <p role="alert">归档记录缺少可核对的资料引用，请关闭后重新读取。</p>;
  const classification = status.draft?.value.classification;
  const course = courses.find(
    (item) => item.courseId === classification?.courseId,
  );
  return (
    <section className="archived-intake-details" aria-label="已归档资料详情">
      <p role="status">资料已归档，当前为只读详情。</p>
      <div className="intake-actions" aria-label="归档后的下一步">
        {onPractice && (
          <button type="button" onClick={() => onPractice(version)}>
            开始这份资料的练习
          </button>
        )}
        {onMaterial && (
          <button type="button" onClick={() => onMaterial(version)}>
            查看这份课程资料
          </button>
        )}
      </div>
      <h3>
        {classification?.title
          ? "识别草稿 · " + classification.title
          : "已归档课件"}
      </h3>
      <dl>
        <dt>识别时建议课程</dt>
        <dd>{course?.name ?? "课程信息未提供"}</dd>
        <dt>归档时间</dt>
        <dd>
          {receipt?.committedAt
            ? new Date(receipt.committedAt).toLocaleString("zh-CN", {
                timeZone: "Asia/Shanghai",
                hour12: false,
              }) + "（北京时间）"
            : "未提供"}
        </dd>
      </dl>
      {status.draft ? (
        <>
          <h4>识别时的原始警告</h4>
          {status.draft.value.warnings.length ? (
            <ul>
              {status.draft.value.warnings.map((warning, index) => (
                <li key={index}>{warning}</li>
              ))}
            </ul>
          ) : (
            <p>没有附加警告。</p>
          )}
        </>
      ) : (
        <p>此记录没有可展示的识别草稿，仍可核对已归档的原件。</p>
      )}
      {!loaded && !failed && <p role="status">正在读取原件引用…</p>}
      {loaded && !original && <p>此记录未返回可用的私人原件引用。</p>}
      {failed && (
        <div role="alert">
          <p>原件引用读取失败，尚未确认当前可用性。</p>
          <button
            type="button"
            onClick={() => {
              setFailed(false);
              setLoaded(false);
              setRetry((value) => value + 1);
            }}
          >
            重新读取原件引用
          </button>
        </div>
      )}
      <MaterialNameEditor
        materialVersionId={version}
        csrfToken={csrfToken}
        scopeKey={accountId}
      />
      <MaterialPreview
        materialVersionId={version}
        csrfToken={csrfToken}
        isOwned
        personalOriginal={original}
      />
    </section>
  );
}
