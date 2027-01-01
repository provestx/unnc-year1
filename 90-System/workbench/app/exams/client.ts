import { CONTRACT_VERSION } from "../../lib/stage2-contracts";
import { readSharedCourseCatalog } from "../../lib/materials/course-catalog-read";
import { writeExam } from "../../lib/exams/contract";
import type {
  Inputs,
  Batch,
  Reading,
  Question,
  QuestionIssue,
  BatchSummary,
  ScanExam,
  ScanProgress,
} from "../../lib/exams/contract";
import type { OwnedMaterial } from "../../lib/materials/display";
import {
  PERSONAL_MATERIAL_FORMAT_HEADER,
  PERSONAL_MATERIAL_FORMAT,
} from "../../lib/materials/wire-format";

export type Preview = {
  text: string;
  unit: string;
  title: string;
  page: number;
  total: number;
};
export type CorrectionDraft = {
  issue: QuestionIssue;
  question: Pick<Question, "stem" | "options" | "parts" | "refs">;
  calculation?: { qd: number; qs: number; excessDemand: number };
};
type Result = {
  draft?: CorrectionDraft;
  batch: Batch;
  scan: ScanProgress;
  coverage: Omit<ScanProgress, "busy">;
  list: BatchSummary[];
  preview: Preview;
  reading: Reading;
};
export const unitName = (unit: string, page: number) =>
  unit === "document"
    ? "文档第 " + page + " 段"
    : unit === "slide"
      ? "幻灯片 " + page
      : unit === "image"
        ? "图片 " + page
        : "第 " + page + " 页";
const errors: Record<string, string> = {
  SOURCE_UNAVAILABLE: "资料已变更、已移入回收站或不属于所选课程。请重新选择。",
  NO_PAGE_TEXT: "所选范围缺少可读正文。请先完成识别或更换页码。",
  REVISION_CONFLICT: "文件版本已更新，请从考试库重新打开。",
  NOT_FOUND: "没有找到已保存的内容，请返回选材。",
  INVALID_INPUT: "请检查题型、分值、页码和所选范围。",
  AUTH_REQUIRED: "请重新登录。",
  FORBIDDEN: "账号权限已变化，请重新登录。",
  UNSAFE_OUTPUT: "请检查范围和题型，移除不支持的公式或链接。",
  USAGE_LIMIT: "本次生成已达使用上限，请稍后继续。",
};
export class ExamError extends Error {
  constructor(
    readonly code: string,
    readonly reason = "",
  ) {
    super(errors[code] ?? "暂时无法确认状态，请重新读取。");
  }
}
export function examClient(owner: string, csrf: string, grantRevision: string) {
  async function send(path: string, body?: object, signal?: AbortSignal) {
    const r = await fetch("/api/local/v2/" + path, {
      signal,
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      method: body ? "POST" : "GET",
      headers: body
        ? { "Content-Type": "application/json", "X-Workbench-CSRF": csrf }
        : {
            [PERSONAL_MATERIAL_FORMAT_HEADER]: PERSONAL_MATERIAL_FORMAT,
            "X-Workbench-Material-Details": "1",
          },
      body: body
        ? JSON.stringify({ contractVersion: CONTRACT_VERSION, ...body })
        : undefined,
    });
    const data = (await r.json()) as Result & {
      contractVersion: string;
      owner: string;
      materials: OwnedMaterial[];
      error?: { code: string; reason?: string };
    };
    if (!r.ok) throw new ExamError(data.error?.code ?? "", data.error?.reason);
    if (
      data.contractVersion !== CONTRACT_VERSION ||
      (path.startsWith("exams") && data.owner !== owner)
    )
      throw new Error("账号已变化，请刷新页面。");
    return data;
  }
  // Save the pending selection only in this tab. No OCR, filenames or
  // credentials go into browser storage. Reload never starts a scan or model.
  const draftKey = "exam-scan:" + owner;
  return {
    saveSelection(id: string, input: Inputs, index: number) {
      try {
        sessionStorage.setItem(draftKey, JSON.stringify({ id, input, index }));
      } catch {}
    },
    pendingSelection() {
      try {
        const saved = sessionStorage.getItem(draftKey);
        if (!saved) return;
        const { id, input, index } = JSON.parse(saved);
        const cmd = writeExam.parse({
          contractVersion: CONTRACT_VERSION,
          action: "create",
          id,
          input,
        });
        if (
          cmd.action === "create" &&
          Number.isInteger(index) &&
          cmd.input.sources[index]
        )
          return { id: cmd.id, input: cmd.input, index: Number(index) };
      } catch {}
    },
    forgetSelection() {
      try {
        sessionStorage.removeItem(draftKey);
      } catch {}
    },
    async courses(signal: AbortSignal) {
      return (
        await readSharedCourseCatalog(
          { accountId: owner, grantRevision, csrfToken: csrf },
          signal,
          { retainForNavigation: true },
        )
      ).courses;
    },
    async materials(signal: AbortSignal) {
      const materials: OwnedMaterial[] = [];
      let before = "";
      let data = await send("materials/mine", undefined, signal);
      for (;;) {
        materials.push(...data.materials);
        if (data.materials.length < 1000) break;
        const last = data.materials.at(-1)!.materialVersionId;
        if (last === before) break;
        before = last;
        data = await send("materials/mine?before=" + before, undefined, signal);
      }
      return materials;
    },
    async get(
      params: Record<string, string | number>,
      signal?: AbortSignal,
    ): Promise<Result> {
      const query = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) query.set(k, String(v));
      return send("exams?" + query, undefined, signal);
    },
    async scan(
      input: Omit<ScanExam, "contractVersion" | "action">,
      signal: AbortSignal,
    ) {
      return (await send("exams", { action: "scan", ...input }, signal)).scan;
    },
    async post(body: object): Promise<Batch> {
      return (await send("exams", body)).batch;
    },
  };
}
export type Client = ReturnType<typeof examClient>;
export const errorText = (err: unknown) =>
  err instanceof Error &&
  !(err instanceof TypeError) &&
  !(err instanceof SyntaxError)
    ? err.message
    : "连接中断，请重新读取已保存的进度。";
