import { useState } from "react";
import { StudyText } from "@/components/StudyText";
import {
  schedule,
  type Batch,
  type ExamProblem,
  type QuestionIssue,
} from "../../lib/exams/contract";
import {
  type Client,
  type CorrectionDraft,
  unitName,
  errorText,
} from "./client";

function scope(batch: Batch) {
  if (!batch.plan || batch.input.mode !== "mock") return;
  const unit = schedule("mock", batch.plan, batch.count)[batch.progress];
  if (!unit) return;
  const sections = batch.plan.sections;
  const first =
    1 +
    unit.start +
    sections.slice(0, unit.section).reduce((sum, s) => sum + s.count, 0);
  const issues =
    batch.questionIssues?.filter(
      (i) =>
        i.book === unit.book &&
        i.number >= first &&
        i.number < first + unit.size,
    ) ?? [];
  const slots =
    batch.checkpoint?.remaining ??
    (issues.length
      ? issues.map((i) => i.number - first)
      : Array.from({ length: unit.size }, (_, i) => i));
  return {
    first,
    issues,
    type: sections[unit.section].type,
    book: unit.book,
    questions: slots.map((i) => first + i),
    saved: first - 1 + unit.size - slots.length,
  };
}

export function resumeLabel(batch: Batch) {
  if (batch.translating) return "继续补译";
  if (!batch.plan) return "重新分析范围";
  if (batch.missing === "chapter") return "补全讲义正文";
  if (batch.input.mode === "notes")
    return batch.missing === "questions" ? "补全题目" : "继续生成本章";
  const current = scope(batch);
  if (
    current?.issues.length &&
    current.issues.length === current.questions.length
  )
    return "只重做第 " + current.questions.join("、") + " 题";
  if (current && batch.checkpoint?.remaining)
    return current.questions.length
      ? "补全第 " + current.questions.join("、") + " 题"
      : "只补公式表";
  return "只重试第 " + (batch.progress + 1) + " 步";
}

const blocked = {
  content: "返回的文字或格式无法安全使用。",
  conflict: "返回的同一字段有多个值，无法确认应采用哪一个。",
  finish: "生成服务没有确认本步正常结束。",
  tool: "返回内容包含不支持的操作。",
};

const fields = {
  stem: "题干",
  ask: "提问",
  options: "选项",
  answer: "答案",
  steps: "评分步骤",
  review: "复盘",
  refs: "引用",
  formulae: "公式表",
  topics: "主题",
  rules: "作答规则",
  language: "语言",
  difficulty: "难度",
  minutes: "考试时长",
  sections: "题型",
  partMarks: "分问分值",
  optionCount: "选项数",
  instructions: "题型要求",
  marks: "分值",
  count: "题数",
  evidence: "依据",
  plan: "蓝图",
};

function Original({
  client,
  batch,
  problem,
}: {
  client: Client;
  batch: Batch;
  problem: ExamProblem;
}) {
  const [original, set] = useState<{ text: string; unit: string }>();
  const [error, fail] = useState("");
  const { source, page, line, span } = problem;
  if (!source || !page) return null;
  const material = batch.input.sources[source - 1];
  if (!material) return null;
  async function open() {
    try {
      const { preview } = await client.get({
        courseId: batch.input.courseId,
        preview: material.versionId,
        page: page!,
      });
      set({
        unit: preview.unit,
        text: preview.text.trim().replace(/\s+/g, " "),
      });
    } catch (e) {
      fail(errorText(e));
    }
  }
  return (
    <details
      className="exam-citations"
      onToggle={(e) => {
        if (e.currentTarget.open && !original) void open();
      }}
    >
      <summary>
        核对原文 · {batch.sources[source - 1].title} ·{" "}
        {unitName(original?.unit ?? "page", page)}
        {line && " · 引用片段 " + line}
      </summary>
      {original ? (
        <blockquote className="exam-source-text">
          {span ? (
            <>
              {original.text.slice(Math.max(0, span[0] - 160), span[0])}
              <mark>{original.text.slice(...span)}</mark>
              {original.text.slice(span[1], span[1] + 160)}
            </>
          ) : (
            <>
              未能定位到原句，请核对本页内容。<p>{original.text}</p>
            </>
          )}
        </blockquote>
      ) : (
        <p role="status">{error || "读取中…"}</p>
      )}
    </details>
  );
}

const reasons = {
  no_match: "没有匹配的选项",
  multiple_matches: "有多个匹配的选项",
  changed_conditions: "解析更改了题设",
  wrong_answer: "答案与题目不符",
};

function Correction({
  batch,
  client,
  issue,
}: {
  batch: Batch;
  client: Client;
  issue: QuestionIssue;
}) {
  const [draft, show] = useState<CorrectionDraft>();
  const [failure, fail] = useState("");
  async function open() {
    try {
      const { draft } = await client.get({
        id: batch.id,
        revision: batch.revision,
        draft: issue.number,
      });
      if (
        !draft ||
        draft.issue.book !== issue.book ||
        draft.issue.number !== issue.number
      )
        throw new Error();
      show(draft);
    } catch {
      fail("当前无法读取该题，请从考试库重新打开。");
    }
  }
  const calculation = draft?.calculation;
  return (
    <div>
      第 {issue.number} 题{reasons[issue.reason]}，修正前本套暂不能下载。
      <details
        className="exam-citations"
        onToggle={(e) => {
          if (e.currentTarget.open && !draft) void open();
        }}
      >
        <summary>查看题目和计算依据（含答案）</summary>
        {draft ? (
          <>
            <p>
              <StudyText>{draft.question.stem}</StudyText>
            </p>
            {draft.question.parts.map((part, i) => (
              <p key={i}>
                <StudyText>{part.ask}</StudyText>
              </p>
            ))}
            {draft.question.options.map((item, i) => (
              <p key={i}>
                {String.fromCharCode(65 + i)}. <StudyText>{item}</StudyText>
              </p>
            ))}
            {calculation && (
              <p>
                按原题复算，需求量 {calculation.qd} − 供给量 {calculation.qs} ={" "}
                {calculation.excessDemand}。
              </p>
            )}
            {draft.question.refs?.map((r, i) => (
              <p key={i}>
                {batch.sources[r.source - 1]?.title} ·{" "}
                {unitName(r.unit, r.page)} “{r.excerpt}”
              </p>
            ))}
          </>
        ) : (
          <p role="status">{failure || "读取中…"}</p>
        )}
      </details>
    </div>
  );
}

export function Checkpoint({
  batch,
  client,
}: {
  batch: Batch;
  client: Client;
}) {
  const current = scope(batch);
  const { checkpoint } = batch;
  const failed = batch.state === "failed";
  return (
    <>
      {current && !batch.translating && (
        <p>
          第 {current.book} 套 ·{" "}
          {current.questions.length
            ? current.type + " · 第 " + current.questions.join("、") + " 题"
            : "公式表"}
          {current.saved > 0 && " · 本套已保留 " + current.saved + " 题"}
        </p>
      )}
      {failed &&
        current?.issues.map((issue) => (
          <Correction
            key={issue.number}
            client={client}
            batch={batch}
            issue={issue}
          />
        ))}
      {failed &&
        checkpoint?.problems?.map((problem, i) => (
          <div key={i}>
            {problem.section !== undefined &&
              "第 " + (problem.section + 1) + " 个题型 "}
            {current &&
              problem.slot !== undefined &&
              "第 " + (current.first + problem.slot) + " 题 "}
            {problem.part !== undefined && "第 " + (problem.part + 1) + " 问 "}
            {problem.field && fields[problem.field]}
            {problem.item !== undefined && " " + (problem.item + 1)}
            {problem.formula !== undefined &&
              " 第 " + (problem.formula + 1) + " 个公式"}
            <Original batch={batch} problem={problem} client={client} />
          </div>
        ))}
      {failed && batch.failure === "blocked" && checkpoint?.block && (
        <p>{blocked[checkpoint.block]}</p>
      )}
      {failed && checkpoint && (
        <small>
          本步已尝试 {checkpoint.attempts} 次 · 上次用量
          {checkpoint.lastTokens == null
            ? "未确认"
            : " " + checkpoint.lastTokens + " tokens"}
        </small>
      )}
      {(failed || batch.state === "uncertain") && (
        <small className="exam-source-text"> 记录编号 {batch.id}</small>
      )}
    </>
  );
}
