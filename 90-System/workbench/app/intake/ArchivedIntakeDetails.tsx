"use client";
import { BookOpen, ClipboardCheck } from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import { MaterialNameEditor } from "../materials/MaterialNameEditor";
import type { CourseIdentity, IntakeStatus } from "../../lib/stage2-contracts";
import { MaterialPreview } from "../materials/material-preview";
export function ArchivedIntakeDetails({
  status,
  accountId,
  courses,
  csrfToken,
  onPractice,
  onMaterial,
  archivedCourseId,
}: {
  status: IntakeStatus;
  accountId: string;
  courses: readonly CourseIdentity[];
  csrfToken: string;
  onPractice?: (materialVersionId: string) => void;
  onMaterial?: (materialVersionId: string, courseId?: string) => void;
  archivedCourseId?: string;
}) {
  const receipt = status.receipt;
  const version = receipt?.materialVersionId;
  if (!version)
    return <p role="alert">保存记录缺少可核对的资料引用，请关闭后重新读取。</p>;
  const classification = status.draft?.value.classification;
  const confirmed = courses.find(
    (item) => item.courseId === classification?.courseId,
  );
  const selected = courses.find((item) => item.courseId === archivedCourseId);
  const archived = confirmed ?? selected;
  const courseId = archived?.courseId;
  return (
    <section className="archived-intake-details" aria-label="已保存的资料详情">
      <p role="status">资料已保存到课程，当前为只读详情。</p>
      <div className="intake-actions" aria-label="保存后的下一步">
        {onPractice && (
          <button type="button" onClick={() => onPractice(version)}>
            <ControlIcon icon={ClipboardCheck} />
            查看这份资料的练习准备
          </button>
        )}
        {onMaterial && (
          <button type="button" onClick={() => onMaterial(version, courseId)}>
            <ControlIcon icon={BookOpen} />
            查看这份课程资料
          </button>
        )}
      </div>
      <h3>
        {classification?.title
          ? "识别草稿 · " + classification.title
          : "已保存的资料"}
      </h3>
      <dl>
        <dt>目标课程</dt>
        <dd>{archived?.name ?? "课程信息未提供"}</dd>
        {selected && confirmed && selected.courseId !== confirmed.courseId && (
          <>
            <dt>上传时选择的课程</dt>
            <dd>{selected.name}</dd>
          </>
        )}
        <dt>保存时间</dt>
        <dd>
          {receipt?.committedAt
            ? new Date(receipt.committedAt).toLocaleString("zh-CN", {
                timeZone: "Asia/Shanghai",
                hour12: false,
              })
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
        <p>此记录没有可展示的识别草稿，仍可核对已保存到课程的原件。</p>
      )}
      {!onMaterial && (
        <>
          <MaterialNameEditor
            materialVersionId={version}
            csrfToken={csrfToken}
            scopeKey={accountId}
          />
          <MaterialPreview
            materialVersionId={version}
            csrfToken={csrfToken}
            isOwned
            scopeKey={accountId}
          />
        </>
      )}
    </section>
  );
}
