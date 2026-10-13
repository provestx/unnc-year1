"use client";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { LeavePromptCoordinator } from "../lib/leave-prompt.mjs";
import { z } from "zod";
import { IntakePanel } from "./intake/IntakePanel";
import { MaterialPreview } from "./materials/material-preview";
import { AdminBodyView } from "./admin/body-view";
import { AdminTargetView } from "./admin/target-view";
import { MaterialLifecyclePanel } from "./materials/MaterialLifecyclePanel";
import { PrivateLearningPanel } from "./learning/PrivateLearningPanel";
import {
  personalOriginalSchema,
  ownedMaterialSchema,
  type PersonalOriginal,
  type OwnedMaterial,
} from "../lib/materials/display";
import {
  uuid,
  isLegacyOwnerPrincipal,
  type CourseIdentity,
  type TrustedPrincipal,
  type ConfirmationReceipt,
} from "../lib/stage2-contracts";
import type { Data } from "../lib/workbench-types";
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
type WorkspaceProps = {
  principal: TrustedPrincipal;
  csrfToken: string;
  mode: "disabled" | "synthetic";
  learningEnabled?: boolean;
  materialLifecycleEnabled?: boolean;
  learningMode?: "disabled" | "synthetic";
  onChanged: () => void;
  onProtectionChange: (
    value: boolean,
    contents?: Array<{ id: string; content: string }>,
  ) => void;
};
export function Stage2Workspace(props: WorkspaceProps) {
  const actor = props.principal;
  if (isLegacyOwnerPrincipal(actor))
    return (
      <section className="stage2-workspace" aria-label="平台主人管理">
        <h2>平台管理 · Provest</h2>
        <AdminTargetView principal={actor} csrfToken={props.csrfToken} />
        <AdminBodyView
          enabled={actor.capabilities.includes("business:body:read")}
          accessKey={`legacy:admin:${actor.grantRevision}:${props.csrfToken}`}
          readBody={(input) =>
            fetch("/api/local/v2/admin/body", {
              method: "POST",
              credentials: "same-origin",
              headers: {
                "Content-Type": "application/json",
                "X-Workbench-CSRF": props.csrfToken,
              },
              body: JSON.stringify(input),
            })
          }
        />
      </section>
    );
  return (
    <WorkspaceSession
      key={`${actor.kind}:${actor.accountId}:${actor.grantRevision}:${props.csrfToken}:${props.mode}`}
      {...props}
    />
  );
}
function WorkspaceSession({
  principal,
  csrfToken,
  mode,
  onChanged,
  onProtectionChange,
  learningEnabled = false,
  learningMode = "disabled",
  materialLifecycleEnabled = false,
}: WorkspaceProps) {
  const [courses, setCourses] = useState<readonly CourseIdentity[]>([]);
  const [receipt, setReceipt] = useState<ConfirmationReceipt | null>(null);
  const [tasks, setTasks] = useState<Data["tasks"]>([]);
  const [personalOriginal, setPersonalOriginal] =
    useState<PersonalOriginal | null>(null);
  const [library, setLibrary] = useState<OwnedMaterial[]>([]);
  const [selectedMaterial, setSelectedMaterial] =
    useState<OwnedMaterial | null>(null);
  const [libraryRevision, setLibraryRevision] = useState(0);
  const [error, setError] = useState("");
  const protection = useRef({
    intake: {
      active: false,
      contents: [] as Array<{ id: string; content: string }>,
    },
    learning: {
      active: false,
      contents: [] as Array<{ id: string; content: string }>,
    },
  });
  const [learningProtectionId] = useState(() => crypto.randomUUID());
  const learningVersion = useRef({ content: "", version: 0 });
  const protectionMounted = useRef(true);
  const leavePrompts = useRef(new LeavePromptCoordinator());
  const reportProtection = useCallback(() => {
    if (!protectionMounted.current) return;
    const slots = Object.values(protection.current);
    onProtectionChange(
      slots.some((slot) => slot.active),
      slots.flatMap((slot) => (slot.active ? slot.contents : [])),
    );
  }, [onProtectionChange]);
  useLayoutEffect(() => {
    protectionMounted.current = true;
    reportProtection();
    return () => {
      protectionMounted.current = false;
      onProtectionChange(false, []);
    };
  }, [reportProtection, onProtectionChange]);
  const protectIntake = useCallback(
    (value: boolean, contents: Array<{ id: string; content: string }> = []) => {
      protection.current.intake = { active: value, contents };
      reportProtection();
    },
    [reportProtection],
  );
  const protectLearning = useCallback(
    (value: boolean, content = "") => {
      if (learningVersion.current.content !== content) {
        learningVersion.current.content = content;
        learningVersion.current.version += 1;
      }
      protection.current.learning = {
        active: value,
        contents: [
          {
            id: learningProtectionId,
            content: String(learningVersion.current.version),
          },
        ],
      };
      reportProtection();
      leavePrompts.current.set("learning", value, [{ id: "draft", content }]);
    },
    [reportProtection, learningProtectionId],
  );
  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    void fetch("/api/local/v2/materials/mine", {
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw Error();
        const data = z
          .object({
            contractVersion: z.literal("unnc-stage2-v1"),
            materials: ownedMaterialSchema.array().max(50),
          })
          .strict()
          .parse(await response.json());
        if (alive) setLibrary(data.materials);
      })
      .catch(() => {
        if (alive) setError("本人课件列表读取未完成，请稍后重试。");
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [libraryRevision]);
  const previewVersion =
    selectedMaterial?.materialVersionId ?? receipt?.materialVersionId;
  const currentOriginal =
    personalOriginal?.materialVersionId === previewVersion
      ? personalOriginal
      : null;
  useEffect(() => {
    if (!previewVersion) return;
    let alive = true;
    const controller = new AbortController();
    void fetch(
      "/api/local/v2/materials/preview?materialVersionId=" + previewVersion,
      {
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal,
      },
    )
      .then(async (response) => {
        if (!response.ok) throw Error();
        const metadata = z
          .object({
            contractVersion: z.literal("unnc-stage2-v1"),
            materialVersionId: uuid,
            personalOriginal: personalOriginalSchema.nullable(),
          })
          .strict()
          .parse(await response.json());
        if (metadata.materialVersionId !== previewVersion) throw Error();
        if (alive) setPersonalOriginal(metadata.personalOriginal);
      })
      .catch(() => {
        if (alive) setError("本人原件引用读取未完成，请稍后核对。");
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [previewVersion, libraryRevision]);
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
    setSelectedMaterial(null);
    setLibraryRevision((value) => value + 1);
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
        onProtectionChange={protectIntake}
      />
      {library.length > 0 && (
        <section aria-label="本人已上传课件">
          <h3>已上传的课件</h3>
          <ul>
            {library.map((item) => (
              <li key={item.materialVersionId}>
                <button
                  type="button"
                  onClick={() => {
                    if (item.materialVersionId === previewVersion) return;
                    if (
                      !leavePrompts.current.request({
                        sources: ["learning"],
                        destructive: true,
                        message:
                          "当前练习有未保存的作答或待核对操作，切换课件可能丢失本页状态。是否继续？",
                        confirm: (message: string) => window.confirm(message),
                      })
                    )
                      return;
                    setSelectedMaterial(item);
                    setReceipt(null);
                    setTasks([]);
                  }}
                >
                  {item.filename}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {selectedMaterial && (
        <section aria-label="当前本人课件">
          <h3>{selectedMaterial.filename}</h3>
          <MaterialPreview
            materialVersionId={selectedMaterial.materialVersionId}
            csrfToken={csrfToken}
            contributor={selectedMaterial.contributor}
            personalOriginal={currentOriginal}
          />
        </section>
      )}
      {receipt && (
        <section className="stage2-receipt" aria-label="本人入库结果">
          <h3>入库已确认</h3>
          <MaterialPreview
            materialVersionId={receipt.materialVersionId}
            csrfToken={csrfToken}
            contributor={receipt.contributor}
            personalOriginal={currentOriginal}
          />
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
      {materialLifecycleEnabled && (
        <MaterialLifecyclePanel
          principal={principal}
          csrfToken={csrfToken}
          materialVersionId={previewVersion}
          onChange={({ action }) => {
            setLibraryRevision((value) => value + 1);
            if (action === "withdraw") {
              setSelectedMaterial(null);
              setReceipt(null);
              setPersonalOriginal(null);
              setTasks([]);
            }
            onChanged();
          }}
        />
      )}
      {learningEnabled && (
        <PrivateLearningPanel
          principal={principal}
          csrfToken={csrfToken}
          materialVersionId={previewVersion}
          mode={learningMode}
          onProtectionChange={protectLearning}
        />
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
