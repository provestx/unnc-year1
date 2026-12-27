import { Original } from "./Checkpoint";
import { useEffect, useState } from "react";
import { StudyText as Text } from "@/components/StudyText";
import { Button } from "@/components/ui/button";
import type { Batch, Question } from "../../lib/exams/contract";
import type { Client } from "./client";
import {
  problems,
  checkpoint,
  currentStep,
  type QuestionIssue,
} from "./quality";

const reasons = {
  no_match: "没有与题意相符的选项",
  multiple_matches: "有多项符合题意，无法单选",
  changed_conditions: "解答改动了原题条件",
  wrong_answer: "答案与题意或复算结果不符",
};
type Draft = {
  issue: QuestionIssue;
  question: Pick<Question, "stem" | "parts" | "options" | "refs" | "chart">;
  calculation?: { qd: number; qs: number; excessDemand: number };
};

function Evidence({
  client,
  id,
  revision,
  issue,
}: {
  client: Client;
  id: string;
  revision: string;
  issue: QuestionIssue;
}) {
  const [draft, set] = useState<Draft>();
  const [error, fail] = useState(false);
  const { book, number, reason } = issue;
  useEffect(() => {
    const controller = new AbortController();
    client
      .get({ id, revision, draft: number }, controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return;
        const result = (response as typeof response & { draft?: Draft }).draft;
        if (
          !result ||
          result.issue.book !== book ||
          result.issue.number !== number ||
          result.issue.reason !== reason
        )
          throw Error();
        set(result);
      })
      .catch(() => {
        if (!controller.signal.aborted) fail(true);
      });
    return () => controller.abort();
  }, [client, id, revision, book, number, reason]);
  if (error)
    return (
      <p role="alert">这道题的草稿暂时不可用，请重新打开记录查看当前进度。</p>
    );
  if (!draft) return <p role="status">正在读取草稿…</p>;
  const { question: q, calculation: c } = draft;
  return (
    <div className="exam-draft">
      <strong>待修正的草稿</strong>
      <p>
        <Text>{q.stem}</Text>
      </p>
      {q.chart?.lines.map((line, i) => (
        <p key={i}>
          {line.name}　
          {line.points.map((point) => "(" + point.join(", ") + ")").join("、")}
        </p>
      ))}
      {q.parts.map((p, i) => (
        <p key={i}>
          <Text>{p.ask}</Text>
        </p>
      ))}
      <ol type="A">
        {q.options.map((option, i) => (
          <li key={i}>
            <Text>{option}</Text>
          </li>
        ))}
      </ol>
      {c && (
        <p>
          按原题复算，需求量为 {c.qd}，供给量为 {c.qs}，两者相减为{" "}
          {c.excessDemand}。
        </p>
      )}
      {q.refs?.map((r, i) => (
        <blockquote key={i}>
          资料 {r.source} · 第 {r.page} 页　{r.excerpt}
        </blockquote>
      ))}
    </div>
  );
}

type Preview = (button: HTMLButtonElement, id: string, page: number) => void;
const fields: Record<string, string> = {
  stem: "题干",
  ask: "提问",
  options: "选项",
  answer: "答案",
  steps: "评分步骤",
  review: "复盘",
  formulae: "公式表",
  refs: "引用",
  topics: "主题",
  rules: "答题规则",
  language: "语言",
  difficulty: "难度",
  minutes: "时长",
  sections: "题型",
  partMarks: "分问分值",
  optionCount: "选项数量",
  instructions: "题型要求",
  marks: "分值",
  count: "题数",
  evidence: "原文依据",
  plan: "考试范围",
};
const blocked = {
  content: "内容或格式无法安全使用。",
  conflict: "同一字段存在互相冲突的内容。",
  finish: "未能确认本次生成正常结束。",
  tool: "生成结果含不支持的操作。",
};
export function RetryDetails({
  client,
  batch,
  preview,
}: {
  batch: Batch;
  client: Client;
  preview: Preview;
}) {
  const info = checkpoint(batch);
  if (!info) return null;
  const unit = currentStep(batch);
  return (
    <div className="exam-source-text">
      {batch.failure === "blocked" && info.block && (
        <p>{blocked[info.block]}</p>
      )}
      {info.problems?.map((p, i) => {
        const source = p.source && batch.input.sources[p.source - 1];
        const title = [
          p.section != null && "第 " + (p.section + 1) + " 个题型",
          unit &&
            batch.input.mode === "mock" &&
            p.slot != null &&
            "第 " + (unit.first + p.slot) + " 题",
          p.part != null && "第 " + (p.part + 1) + " 问",
          p.formula != null && "第 " + (p.formula + 1) + " 个公式",
          p.field && fields[p.field],
          p.item != null && "第 " + (p.item + 1) + " 项",
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <div key={i}>
            {title}
            <Original batch={batch} client={client} problem={p} />
            {source && p.page && (
              <Button
                variant="ghost"
                type="button"
                onClick={(e) =>
                  preview(e.currentTarget, source.versionId, p.page!)
                }
              >
                核对资料 {p.source} 第 {p.page} 页
              </Button>
            )}
          </div>
        );
      })}
      <small>
        本步已尝试 {info.attempts} 次 · 上次用量
        {info.lastTokens == null ? "未确认" : " " + info.lastTokens + " tokens"}
      </small>
    </div>
  );
}
export function Corrections({
  batch,
  client,
  preview,
}: {
  batch: Batch;
  client: Client;
  preview: Preview;
}) {
  const [open, expand] = useState("");
  const issues = problems(batch);
  if (!issues.length || batch.state !== "failed") return null;
  // The draft endpoint reads the current step and takes only a question
  // number. A later book may contain a different question with that number.
  const unit = currentStep(batch);
  return (
    <section className="exam-corrections" aria-label="需要修正的题目">
      <p role="alert">
        请先修正以下题目，再下载对应试卷。已通过检查的题目会保留。
      </p>
      {issues.map((q, i) => {
        const key = q.book + "-" + q.number;
        const original = q.source && batch.input.sources[q.source - 1];
        return (
          <div className="exam-item" key={key}>
            <strong>
              第 {q.book} 套 · 第 {q.number} 题　{reasons[q.reason]}
            </strong>
            {original && q.page && (
              <div>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={(e) =>
                    preview(e.currentTarget, original.versionId, q.page!)
                  }
                >
                  查看资料 {q.source} 第 {q.page} 页
                </Button>
              </div>
            )}
            {(unit
              ? unit.book === q.book &&
                q.number >= unit.first &&
                q.number < unit.first + unit.size
              : i === 0) && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  className="h-auto"
                  aria-expanded={open === key}
                  aria-controls={"exam-draft-" + key}
                  onClick={() => expand(open === key ? "" : key)}
                >
                  {open === key
                    ? "收起题目与依据"
                    : "查看题目和复算依据（含答案）"}
                </Button>
                <div id={"exam-draft-" + key} hidden={open !== key}>
                  {open === key && (
                    <Evidence
                      client={client}
                      id={batch.id}
                      revision={batch.revision}
                      issue={q}
                    />
                  )}
                </div>
              </>
            )}
          </div>
        );
      })}
      <small>
        修正将使用
        AI，具体用量暂时无法估算。修正后请重新下载同一版本的试卷与答案。
      </small>
    </section>
  );
}
