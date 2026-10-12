"use client";
import { useEffect, useState } from "react";
import { z } from "zod";
import { IntakePanel } from "./intake/IntakePanel";
import { MaterialPreview } from "./materials/material-preview";
import { AdminBodyView } from "./admin/body-view";
import { AdminTargetView } from "./admin/target-view";
import {
  uuid,
  type CourseIdentity,
  type TrustedPrincipal,
  type ConfirmationReceipt,
} from "../lib/stage2-contracts";
import type { Data } from "../lib/workbench-types";
import { validatedIntakeStatus } from "../lib/intake/client";
import "./stage2-workspace.css";

const course = z
  .object({
    courseId: uuid,
    academicYear: z.string(),
    term: z.enum(["semester_1", "semester_2", "summer", "other"]),
    name: z.string(),
    code: z.string(),
    aliases: z.array(
      z
        .object({ source: z.enum(["legacy", "display"]), value: z.string() })
        .strict(),
    ),
  })
  .strict();
export function Stage2Workspace({
  principal,
  csrfToken,
  mode,
  onChanged,
  onProtectionChange,
}: {
  principal: TrustedPrincipal;
  csrfToken: string;
  mode: "disabled" | "synthetic";
  onChanged: () => void;
  onProtectionChange: (value: boolean) => void;
}) {
  const [courses, setCourses] = useState<readonly CourseIdentity[]>([]);
  const [receipt, setReceipt] = useState<ConfirmationReceipt | null>(null);
  const [tasks, setTasks] = useState<Data["tasks"]>([]);
  const [privateSource, setPrivateSource] = useState<{
    originalId: string;
    serverHash: string;
  } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    void fetch("/api/local/v2/courses", {
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("课程目录读取未完成");
        const parsed = z
          .object({
            contractVersion: z.literal("unnc-stage2-v1"),
            courses: z.array(course),
          })
          .strict()
          .parse(await response.json());
        if (alive) setCourses(parsed.courses);
      })
      .catch(() => {
        if (alive) setError("课程目录读取未完成，请稍后重试。");
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [principal]);
  const committed = (saved: ConfirmationReceipt) => {
    setReceipt(saved);
    if (principal.kind === "account")
      void fetch("/api/local/v2/intake/status?intakeId=" + saved.intakeId, {
        credentials: "same-origin",
        cache: "no-store",
      })
        .then(async (response) => {
          if (!response.ok) throw Error();
          const status = validatedIntakeStatus(
            await response.json(),
            saved.intakeId,
            principal.accountId,
          );
          if (
            status.state !== "committed" ||
            status.receipt?.receiptId !== saved.uploadReceiptId
          )
            throw Error();
          setPrivateSource({
            originalId: status.receipt.originalId,
            serverHash: status.receipt.serverSha256,
          });
        })
        .catch(() =>
          setError("入库已确认，本人原件引用读取未完成，请稍后核对。"),
        );
    onChanged();
    void fetch("/api/local/data", {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("reload failed");
        const own = (await response.json()) as Data;
        if (
          principal.kind === "account" &&
          own.account?.id === principal.accountId &&
          Array.isArray(own.tasks)
        )
          setTasks(
            own.tasks.filter((task) => saved.taskIds.includes(task.id || "")),
          );
      })
      .catch(() => setError("保存已确认，本人任务读取未完成，请刷新核对。"));
  };
  return (
    <section className="stage2-workspace">
      <AdminTargetView principal={principal} csrfToken={csrfToken} />
      {mode === "synthetic" ? (
        <p className="stage2-preview-notice">
          隔离合成预览：使用测试资料和合成草稿，没有发送真实模型请求。
        </p>
      ) : (
        <p className="stage2-preview-notice">
          AI 草稿服务尚未启用。上传原件保持私有，未验证内容不会共享。
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <IntakePanel
        principal={principal}
        csrfToken={csrfToken}
        exactCourses={courses}
        onCommitted={committed}
        onProtectionChange={onProtectionChange}
      />
      {receipt && (
        <section className="stage2-receipt" aria-label="本人入库结果">
          <h3>入库已确认</h3>
          <MaterialPreview
            materialVersionId={receipt.materialVersionId}
            csrfToken={csrfToken}
            contributor={receipt.contributor}
          />
          {privateSource && (
            <p>
              <a
                href={
                  "/api/local/v2/materials/original?originalId=" +
                  privateSource.originalId
                }
                target="_blank"
                rel="noopener noreferrer"
              >
                本人原件（可能含笔记，仅本人）
              </a>
              <br />
              <small>
                原件标识：{privateSource.originalId} · 服务端 SHA256：
                {privateSource.serverHash}
              </small>
            </p>
          )}
          <p>
            已保存 {receipt.taskIds.length}{" "}
            项本人待办。净副本和初始题仍需可靠来源验证。
          </p>
          <ul>
            {tasks.map((task) => (
              <li key={task.id}>{task.title}</li>
            ))}
          </ul>
        </section>
      )}
      {principal.kind === "account" &&
        principal.capabilities.includes("business:body:read") && (
          <AdminBodyView
            enabled={principal.capabilities.includes("business:body:read")}
            accessKey={`${principal.accountId}:${principal.grantRevision}`}
            readBody={(input) =>
              fetch("/api/local/v2/admin/body", {
                method: "POST",
                credentials: "same-origin",
                headers: {
                  "Content-Type": "application/json",
                  "X-Workbench-CSRF": csrfToken,
                },
                body: JSON.stringify(input),
              })
            }
          />
        )}
    </section>
  );
}
