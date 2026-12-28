"use client";
import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import { z } from "zod";
import { startRuntimeAcceptance } from "../../lib/intake/range-runtime-acceptance";

const id = z.string().uuid();
const contextSchema = z
  .object({
    sourceSha: z.string().regex(/^[a-f0-9]{40}$/),
    candidateVersionId: id,
    runId: z.string().regex(/^[1-9][0-9]*$/),
    leaseOwner: z.string().regex(/^[a-zA-Z0-9_:.-]{1,120}$/),
    accountId: id,
    operationId: id,
    resumeIntakeId: id.optional(),
  })
  .strict();
const allowed = new Set([
  "/api/local/v2/intake/large-start",
  "/api/local/v2/intake/large-part",
  "/api/local/v2/intake/large-finish",
  "/api/local/v2/intake/large-publish",
  "/api/local/v2/intake/candidate-advance",
  "/api/local/v2/intake/candidate-receipt",
]);

// This appears only in owner maintenance controls. The candidate Worker still
// checks the actual version, owner session, operation and lease for every write.
export function RangeAcceptance({
  courses,
}: { courses?: readonly { courseId: string; name: string }[] } = {}) {
  const [context, setContext] = useState("");
  const [course, setCourse] = useState("");
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [state, setState] = useState("等待发布任务信息");
  const [started, setStarted] = useState(false);
  const controlRef = useRef<ReturnType<typeof startRuntimeAcceptance> | null>(
    null,
  );
  useEffect(
    () => () => {
      controlRef.current?.cancel();
    },
    [],
  );
  async function run() {
    if (started) return;
    let input: z.infer<typeof contextSchema>;
    try {
      const value = JSON.parse(context);
      input = contextSchema.parse(value?.rangeAcceptance ?? value);
      id.parse(course.trim());
      if(courses?.length&&!courses.some(c=>c.courseId===course))throw Error();
    } catch {
      setState("发布任务信息或课程 ID 无效，请检查后再开始。");
      return;
    }
    setStarted(true);
    setState("正在验证，请保持页面打开。");
    let last = 0;
    try {
      const control = startRuntimeAcceptance({
        ...input,
        courseId: course.trim(),
      });
      controlRef.current = control;
      const deadline = Date.now() + 14 * 60_000;
      while (Date.now() < deadline) {
        const status = control.status();
        if (status.state === "failed") {
          setUnconfirmed(true);
          const labels = {
            session: "身份检查",
            fixture: "测试文件准备",
            version: "候选版本检查",
            upload: "上传",
            processing: "处理或保存",
            receipt: "回执",
          } as const;
          const detail = status.diagnostic;
          const stage = detail ? labels[detail.stage] : "未知";
          const code = detail?.status ? `，HTTP ${detail.status}` : "";
          setState(
            `验收未确认（${stage}${code}）。请先核对发布记录，不要重复提交。`,
          );
          return;
        }
        if (status.state === "done") {
          setState("验收回执已提交，发布任务将继续核对。");
          return;
        }
        if (status.state === "waiting") {
          if (
            status.sequence !== last + 1 ||
            !status.path ||
            !allowed.has(status.path) ||
            !control.permit(status.sequence)
          )
            throw Error("unexpected");
          last = status.sequence;
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      throw Error("timeout");
    } catch {
      controlRef.current?.cancel();
      setUnconfirmed(true);
      setState("验收未确认。请先核对发布记录，不要重复提交。");
    }
  }
  return (
    <section aria-label="候选验收" className="space-y-2">
      <h3>候选验收</h3>
      <p>粘贴当前发布任务提供的验收信息，并选择测试课程。</p>
      <label className="block">
        验收信息
        <textarea
          className="block w-full rounded border p-2"
          value={context}
          disabled={started}
          onChange={(event) => setContext(event.target.value)}
        />
      </label>
      <label className="block">
        测试课程
        {courses?.length ? (
          <select
            className="block w-full rounded border p-2"
            value={course}
            disabled={started}
            onChange={(event) => setCourse(event.target.value)}
          >
            <option value="">选择测试课程</option>
            {courses.map((c) => (
              <option key={c.courseId} value={c.courseId}>
                {c.name} · {c.courseId}
              </option>
            ))}
          </select>
        ) : (
          <input
            placeholder="测试课程 ID"
            className="block w-full rounded border p-2"
            value={course}
            disabled={started}
            onChange={(event) => setCourse(event.target.value)}
          />
        )}
      </label>
      <button type="button" disabled={started} onClick={() => void run()}>
        <ControlIcon icon={Check} />
        开始验收
      </button>
      <p role="status">{state}</p>
      {unconfirmed && (
        <button
          type="button"
          onClick={() => {
            controlRef.current?.cancel();
            controlRef.current = null;
            setStarted(false);
            setContext("");
            setUnconfirmed(false);
            setState("等待发布任务信息");
          }}
        >
          已核对发布记录，重新填写
        </button>
      )}
    </section>
  );
}
