"use client";
import { PdfReader } from "../pdf-reader";
import { MaterialNameEditor } from "./MaterialNameEditor";

import { useFollowupAvailability } from "../../hooks/use-followup-availability";
import { createLearningClient } from "../../lib/learning/client";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { beginPending } from "../../hooks/use-action-pending";
import { actionPendingProps } from "../../lib/action-feedback";
import { z } from "zod";
import {
  ArrowLeft,
  BarChart3,
  CircleHelp,
  FileText,
  History,
  Lock,
  Sparkles,
  X,
} from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import { practiceLaunchState } from "../../lib/materials/practice-source";
import { Button } from "../../components/ui/button";
import {
  personalOriginalSchema,
  type OwnedMaterial,
} from "../../lib/materials/display";
import type { TrustedPrincipal } from "../../lib/stage2-contracts";
import type { FollowupBasis } from "../../lib/learning/followup-context";
import type { RecallMode } from "../../lib/workbench-types";
import {
  MaterialLifecyclePanel,
  type MaterialWithdrawResult,
} from "./MaterialLifecyclePanel";
import type { MaterialLifecycleView } from "../../lib/materials/lifecycle";
import { MaterialUnderstanding } from "./MaterialUnderstanding";
import { PrivateLearningPanel } from "../learning/PrivateLearningPanel";
import { QuestionRegeneration } from "./QuestionRegeneration";

export function MaterialActionsCard({
  material,
  courseName,
  principal,
  csrfToken,
  learningEnabled,
  lifecycleEnabled,
  mode,
  onClose,
  onPractice,
  onFollowup,
  onMastery,
  onUnderstandingRecord,
  onChanged,
  onQuestionsReady,
  questionCount,
  onMaterialChange,
  onProtectionChange,
  onBeforeWithdraw,
  getWithdrawWarning,
  onWithdraw,
}: {
  material: OwnedMaterial;
  courseName?: string;
  principal: TrustedPrincipal;
  csrfToken: string;
  learningEnabled: boolean;
  lifecycleEnabled: boolean;
  mode: "disabled" | "synthetic" | "approved_live";
  onClose: () => void;
  onPractice?: (
    sessionId?: string,
    mode?: RecallMode,
    materialVersionId?: string,
    reviewStart?: boolean,
    courseId?: string,
  ) => void;
  onFollowup?: (basis: FollowupBasis) => void;
  onMastery?: (materialVersionId: string, courseId?: string) => void;
  onUnderstandingRecord?: (sessionId?: string) => void;
  onChanged: () => void;
  questionCount?: number;
  onQuestionsReady?: (materialVersionId: string, count: number) => void;
  onMaterialChange: (change: {
    materialVersionId: string;
    action: "withdraw" | "restore";
  }) => void;
  onBeforeWithdraw: (id: string) => Promise<boolean>;
  getWithdrawWarning?: () => string;
  onWithdraw?: (
    material: MaterialLifecycleView,
  ) => Promise<MaterialWithdrawResult>;
  onProtectionChange: (
    active: boolean,
    contents: Array<{ id: string; content: string }>,
  ) => void;
}) {
  const [readingPage, setReadingPage] = useState(1);
  const dialog = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const understandingHeading = useRef<HTMLHeadingElement>(null);
  const entry = useRef<HTMLElement | null>(null);
  const [detail, setDetail] = useState<
    "history" | "understanding" | "questions" | null
  >(null);
  const [displayName, setDisplayName] = useState(
    material.displayName ?? material.filename,
  );
  const [nameLocked, setNameLocked] = useState(false);
  const [lifecycleBusy, setLifecycleBusy] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [withdrawn, setWithdrawn] = useState(false);
  const [questionRevision, setQuestionRevision] = useState(0);
  const detailRevision = useRef(0);
  const withdrawDetailRevision = useRef<number | null>(null);
  const protectedSlots = useRef(new Map<string, string>());
  const protect = useCallback(
    (active: boolean, contents: Array<{ id: string; content: string }>) => {
      for (const item of contents) {
        if (
          ["material-history", "material-understanding"].includes(item.id) &&
          protectedSlots.current.get(item.id) !==
            (active ? item.content : undefined)
        )
          detailRevision.current++;
        if (active) protectedSlots.current.set(item.id, item.content);
        else protectedSlots.current.delete(item.id);
      }
      onProtectionChange(active, contents);
    },
    [onProtectionChange],
  );
  const protectHistory = useCallback(
    (active: boolean, content = "") =>
      protect(active, [{ id: "material-history", content }]),
    [protect],
  );
  const protectUnderstanding = useCallback(
    (active: boolean, content = "") =>
      protect(active, [{ id: "material-understanding", content }]),
    [protect],
  );
  const hasProtectedDetail = () =>
    protectedSlots.current.has("material-history") ||
    protectedSlots.current.has("material-understanding");
  const close = () => {
    if (opening) return;
    if (nameLocked) {
      setNotice("请先保存或取消名称编辑；保存结果待核对时请重试本次保存。");
      return;
    }
    if (
      protectedSlots.current.size &&
      !window.confirm("当前资料操作或练习尚未保存、核对，确认关闭？")
    )
      return;
    onClose();
  };
  useLayoutEffect(() => {
    entry.current = document.activeElement as HTMLElement | null;

    heading.current?.focus({ preventScroll: true });
    return () => {
      if (entry.current?.isConnected)
        entry.current.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => {
    if (detail === "understanding" || detail === "questions") {
      dialog.current?.scrollTo({ top: 0 });
      if (detail === "understanding")
        understandingHeading.current?.focus({ preventScroll: true });
    }
  }, [detail]);
  const canLeaveDetail = () =>
    !nameLocked &&
    (!protectedSlots.current.size ||
      window.confirm("当前资料操作或练习尚未保存、核对，确认切换？"));
  const chooseDetail = (value: "history" | "understanding" | "questions") => {
    if (detail !== value && canLeaveDetail())
      beginPending(() => setDetail(value));
  };
  const practice = (mode: RecallMode) => {
    if (!canLeaveDetail()) return;
    onPractice?.(
      undefined,
      mode,
      material.materialVersionId,
      false,
      material.courseId ?? undefined,
    );
    onClose();
  };
  // Old cached lists may lack the display-only original id. Only an explicit
  // open needs a descriptor read; the original endpoint still enforces access.
  const open = async () => {
    if (opening) return;
    const target = window.open("about:blank", "_blank");
    if (target) target.opener = null;
    beginPending(() => {
      setOpening(true);
      setError("");
    });
    try {
      const response = await fetch(
        "/api/local/v2/materials/preview?materialVersionId=" +
          encodeURIComponent(material.materialVersionId),
        { credentials: "same-origin", cache: "no-store" },
      );
      if (!response.ok) throw Error();
      const data = z
        .object({
          contractVersion: z.literal("unnc-stage2-v1"),
          materialVersionId: z.literal(material.materialVersionId),
          personalOriginal: personalOriginalSchema.nullable(),
        })
        .strict()
        .parse(await response.json());
      if (!data.personalOriginal) throw Error();
      const href =
        "/api/local/v2/materials/original?originalId=" +
        encodeURIComponent(data.personalOriginal.originalId);
      if (target) target.location.href = href;
      else {
        const link = document.createElement("a");
        link.href = href;
        link.click();
      }
    } catch {
      target?.close();
      setError("原件暂时无法打开，请稍后重试。");
    } finally {
      setOpening(false);
    }
  };
  const [generated, setGenerated] = useState<{
    count: number;
    notices: string[];
  } | null>(null);
  const availableCount = generated?.count ?? questionCount;
  const owner = principal.kind === "account" ? principal.accountId : null;
  useEffect(() => {
    if (
      !owner ||
      !learningEnabled ||
      withdrawn ||
      availableCount ||
      !onQuestionsReady ||
      material.sourceReady !== "questions"
    )
      return;
    const id = material.materialVersionId;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    void createLearningClient({
      accountId: owner,
      csrfToken,
      signal: controller.signal,
    })
      .initial(id)
      .then((set) => {
        if (
          !controller.signal.aborted &&
          set?.materialVersionId === id &&
          set.questions.length
        )
          onQuestionsReady(id, set.questions.length);
      })
      .catch(() => {
        // Count is supplementary. A failed read must not block an existing practice.
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [
    owner,
    learningEnabled,
    withdrawn,
    availableCount,
    onQuestionsReady,
    material.sourceReady,
    material.materialVersionId,
    csrfToken,
  ]);
  const launch = practiceLaunchState(
    availableCount ? { ...material, sourceReady: "questions" } : material,
    learningEnabled && !!onPractice,
  );
  const practiceReady = launch.ready;
  const practiceReason = launch.reason;
  const availability = useFollowupAvailability(
    owner,
    csrfToken,
    practiceReady && !withdrawn,
    material.materialVersionId,
  );
  const drillCount = availability.count(material.materialVersionId);
  const drillReady = practiceReady && drillCount !== 0;
  const canRegenerate =
    !withdrawn &&
    principal.kind === "account" &&
    principal.capabilities.includes("own:uploads:write");
  const inlineQuestions =
    canRegenerate &&
    !availableCount &&
    (material.sourceReady === "page_text" ||
      material.sourceReady === "empty_questions");
  const preparation =
    canRegenerate && principal.kind === "account" ? (
      <QuestionRegeneration
        alwaysVisible
        onQuestionsRead={(count) =>
          onQuestionsReady?.(material.materialVersionId, count)
        }
        accountId={principal.accountId}
        csrfToken={csrfToken}
        materialVersionId={material.materialVersionId}
        initialRevision={questionRevision}
        pageText={
          material.sourceReady === "none"
            ? "empty"
            : material.sourceReady === "page_text" ||
                material.sourceReady === "questions" ||
                material.sourceReady === "empty_questions"
              ? "present"
              : undefined
        }
        onReady={(count, notices = []) => {
          if (count) {
            setGenerated({ count, notices });
            onQuestionsReady?.(material.materialVersionId, count);
            setDetail(null);
          }
          setQuestionRevision((value) => value + 1);
          onChanged();
        }}
      />
    ) : null;
  return (
    <>
      <button
        type="button"
        className="material-actions-scrim"
        aria-label="关闭资料"
        onClick={close}
      />
      <aside
        ref={dialog}
        className="material-actions-card"
        data-understanding={detail === "understanding" || undefined}
        data-questions={detail === "questions" || undefined}
        data-reading={
          (detail === "understanding" &&
            !!material.originalId &&
            /\.pdf$/i.test(material.filename)) ||
          undefined
        }
        aria-labelledby="material-actions-title"
        role="dialog"
        aria-modal="false"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
          }
        }}
      >
        <header>
          <div>
            <p>资料操作</p>
            <h3 id="material-actions-title" ref={heading} tabIndex={-1}>
              {displayName}
            </h3>
          </div>
          <Button
            variant="ghost"
            disabled={opening}
            aria-label="关闭资料操作"
            onClick={close}
          >
            <ControlIcon icon={X} />
            关闭
          </Button>
        </header>
        <MaterialNameEditor
          materialVersionId={material.materialVersionId}
          csrfToken={csrfToken}
          scopeKey={principal.accountId ?? ""}
          disabled={lifecycleBusy || withdrawn}
          onProtectionChange={(active, contents) => {
            setNameLocked(active);
            protect(active, contents);
          }}
          onChanged={(view) => {
            setDisplayName(view.displayName);
            onChanged();
          }}
        />
        <p className="material-course-name">
          {courseName ?? "课程归属尚未确认"}
        </p>
        <p className="material-upload-time">
          上传时间：
          {material.uploadedAt ? (
            <time dateTime={material.uploadedAt}>
              {new Date(material.uploadedAt).toLocaleString("zh-CN", {
                timeZone: "Asia/Shanghai",
              })}
            </time>
          ) : (
            "暂未提供"
          )}
        </p>
        {generated && (
          <div role="status" className="material-generation-result">
            <strong>已生成 {generated.count} 题</strong>
            {generated.notices.map((notice, i) => (
              <p key={i}>{notice}</p>
            ))}
          </div>
        )}
        <div className="material-fixed-actions" aria-label="此资料的操作">
          <div>
            {material.originalId ? (
              <a
                className="material-open-action material-action-primary"
                href={
                  "/api/local/v2/materials/original?originalId=" +
                  encodeURIComponent(material.originalId)
                }
                target="_blank"
                rel="noopener noreferrer"
              >
                打开资料
              </a>
            ) : (
              <Button
                className="material-action-primary"
                disabled={opening}
                {...actionPendingProps(opening)}
                onClick={() => void open()}
              >
                <ControlIcon icon={FileText} />
                打开资料
              </Button>
            )}
            <small>{opening ? "正在打开原件…" : "查看本人上传的原件"}</small>
          </div>
          {inlineQuestions ? (
            !detail && (
              <div className="material-inline-generation">{preparation}</div>
            )
          ) : (
            <div>
              <Button
                className={
                  practiceReady ? "material-action-primary" : undefined
                }
                variant={practiceReady ? "default" : "outline"}
                disabled={!practiceReady}
                title={practiceReady ? undefined : practiceReason}
                onClick={() => practice("recall")}
              >
                {!practiceReady && <Lock aria-hidden="true" size={14} />}
                开始练习
              </Button>
              <small>
                {availableCount && practiceReady
                  ? `共 ${availableCount} 题`
                  : practiceReason}
              </small>
            </div>
          )}
          <div>
            <Button
              variant="outline"
              disabled={!drillReady}
              title={
                drillReady
                  ? undefined
                  : drillCount === 0
                    ? "暂无可补练的错题"
                    : practiceReason
              }
              onClick={() => practice("drill")}
            >
              {!drillReady && <Lock aria-hidden="true" size={14} />}
              练错题
            </Button>
            <small>
              {practiceReady
                ? drillCount === undefined
                  ? "查看可练错题"
                  : drillCount === 0
                    ? "暂无可补练的错题"
                    : drillCount + " 道错题可练"
                : practiceReason}
            </small>
          </div>
          <div>
            <Button
              variant="outline"
              disabled={!learningEnabled}
              onClick={() => chooseDetail("history")}
            >
              <ControlIcon icon={History} />
              查看相关练习记录
            </Button>
            <small>
              {learningEnabled ? "只显示此资料的记录" : "当前记录入口不可用"}
            </small>
          </div>
          <div>
            <Button
              variant="outline"
              disabled={!learningEnabled || withdrawn}
              title={learningEnabled ? undefined : "当前理解入口不可用"}
              onClick={() => chooseDetail("understanding")}
            >
              {!learningEnabled && <Lock aria-hidden="true" size={14} />}
              <ControlIcon icon={CircleHelp} />
              帮我理解
            </Button>
            <small>
              {learningEnabled ? "选一页或一段原文提问" : "当前理解入口不可用"}
            </small>
          </div>
          {canRegenerate && !inlineQuestions && !practiceReady && (
            <div>
              <Button
                className={
                  material.sourceReady && material.sourceReady !== "questions"
                    ? "material-action-primary"
                    : undefined
                }
                variant={
                  material.sourceReady && material.sourceReady !== "questions"
                    ? "default"
                    : "outline"
                }
                disabled={withdrawn}
                onClick={() => chooseDetail("questions")}
              >
                <ControlIcon icon={Sparkles} />
                生成练习题
              </Button>
              <small>
                {material.sourceReady === "none"
                  ? "没有可提取文字时，可在这里补识别"
                  : material.sourceReady === "page_text"
                    ? "归档后可在这里补题，不必重新上传"
                    : material.sourceReady === "empty_questions"
                      ? "识别已完成，没有可用练习题；仍可在这里对照原件补题"
                      : "查看或补做这份资料的练习题"}
              </small>
            </div>
          )}
          {onMastery && (
            <div>
              <Button
                variant="outline"
                disabled={!learningEnabled}
                onClick={() => {
                  if (!canLeaveDetail()) return;
                  onMastery(
                    material.materialVersionId,
                    material.courseId ?? undefined,
                  );
                  onClose();
                }}
              >
                <ControlIcon icon={BarChart3} />
                查看掌握情况
              </Button>
              <small>查看此资料的作答证据与缺漏</small>
            </div>
          )}
        </div>
        {!detail && (
          <div className="material-danger-zone">
            {lifecycleEnabled ? (
              <MaterialLifecyclePanel
                compact
                onWithdraw={onWithdraw}
                externallyLocked={nameLocked}
                onBusyChange={setLifecycleBusy}
                materialName={displayName}
                principal={principal}
                csrfToken={csrfToken}
                materialVersionId={material.materialVersionId}
                onProtectionChange={protect}
                onReconciled={(view) =>
                  setWithdrawn(view.state === "withdrawn")
                }
                getWithdrawWarning={() =>
                  [
                    getWithdrawWarning?.(),
                    hasProtectedDetail()
                      ? "当前资料有未保存的内容或待核对学习操作；继续将关闭资料窗口，未保存内容不会自动保存。"
                      : "",
                  ]
                    .filter(Boolean)
                    .join("")
                }
                onBeforeWithdraw={async (id) => {
                  const consentRevision = detailRevision.current;
                  const allowed = await onBeforeWithdraw(id);
                  if (allowed) withdrawDetailRevision.current = consentRevision;
                  return allowed;
                }}
                onChange={(change) => {
                  setWithdrawn(change.action === "withdraw");
                  onMaterialChange(change);
                  onChanged();
                  if (change.action === "withdraw") {
                    if (
                      hasProtectedDetail() &&
                      withdrawDetailRevision.current !== detailRevision.current
                    )
                      setNotice(
                        "资料已移入回收站。确认后产生的练习操作仍留在当前窗口，请先核对后再关闭。",
                      );
                    else onClose();
                  }
                }}
              />
            ) : (
              <>
                <Button variant="outline" disabled title="当前不可删除">
                  <Lock aria-hidden="true" size={14} />
                  删除资料
                </Button>
                <small>当前不可删除</small>
              </>
            )}
          </div>
        )}
        {error && (
          <p className="material-actions-alert" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="material-actions-notice" role="status">
            {notice}
          </p>
        )}
        {detail === "understanding" && (
          <div hidden={withdrawn} className="material-understanding-workspace">
            <div className="material-understanding-heading">
              <Button
                variant="ghost"
                onClick={() => {
                  if (canLeaveDetail()) setDetail(null);
                }}
              >
                <ControlIcon icon={ArrowLeft} />
                返回资料操作
              </Button>
              <h3 ref={understandingHeading} tabIndex={-1}>
                理解当前资料
              </h3>
            </div>
            {material.originalId && /\.pdf$/i.test(material.filename) && (
              <section
                className="material-understanding-reader"
                aria-label="对照课件"
              >
                <PdfReader
                  url={
                    "/api/local/v2/materials/original?originalId=" +
                    encodeURIComponent(material.originalId)
                  }
                  name={displayName}
                  page={readingPage}
                  onPageChange={setReadingPage}
                  expectedOwner={principal.accountId ?? undefined}
                />
              </section>
            )}
            <div className="material-understanding-conversation">
              <MaterialUnderstanding
                initialOpen
                embedded
                principal={principal}
                csrfToken={csrfToken}
                materialVersionId={material.materialVersionId}
                materialName={displayName}
                originalId={material.originalId ?? undefined}
                mode={mode}
                onLocatePage={
                  material.originalId && /\.pdf$/i.test(material.filename)
                    ? setReadingPage
                    : undefined
                }
                onViewRecord={onUnderstandingRecord}
                onPrepareQuestions={
                  canRegenerate ? () => chooseDetail("questions") : undefined
                }
                onProtectionChange={protectUnderstanding}
              />
            </div>
          </div>
        )}
        {detail === "questions" &&
          canRegenerate &&
          principal.kind === "account" && (
            <div
              hidden={withdrawn}
              className="material-understanding-workspace"
            >
              <div className="material-understanding-heading">
                <Button
                  variant="ghost"
                  onClick={() => {
                    if (canLeaveDetail()) setDetail(null);
                  }}
                >
                  <ControlIcon icon={ArrowLeft} />
                  返回资料操作
                </Button>
                <h3>生成练习题</h3>
              </div>
              {preparation}
            </div>
          )}
        {detail === "history" && (
          <PrivateLearningPanel
            principal={principal}
            csrfToken={csrfToken}
            mode={mode}
            presentation="history"
            historyMaterialVersionId={material.materialVersionId}
            onContinue={(id, recallMode) => {
              onPractice?.(id, recallMode, material.materialVersionId);
              onClose();
            }}
            onFollowup={
              onFollowup
                ? (basis) => {
                    onFollowup(basis);
                    onClose();
                  }
                : undefined
            }
            onProtectionChange={protectHistory}
          />
        )}
      </aside>
    </>
  );
}
