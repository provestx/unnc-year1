import { examLanguage } from "../../lib/exams/language";
import { useEffect, useRef, useState } from "react";
import { startPlan, suggestedPlan, type EditedPlan, type Goal } from "./drafts";
import { Button } from "@/components/ui/button";
import { FieldGroup, Field } from "@/components/ui/field";
import { Plus, RotateCcw, X } from "lucide-react";
import {
  blueprint,
  score,
  sectionParts,
  type Batch,
  type Plan,
  type Reference,
} from "../../lib/exams/contract";
import { validLayout } from "../../lib/exams/parts";
import { unitName } from "./client";
export function Citations({
  refs,
  batch,
}: {
  refs: Reference[];
  batch: Batch;
}) {
  return (
    <div className="exam-citations">
      {refs.map((r, i) => (
        <details key={i}>
          <summary>
            {batch.sources[r.source - 1].title} · {unitName(r.unit, r.page)}
          </summary>
          <blockquote>{r.excerpt}</blockquote>
        </details>
      ))}
    </div>
  );
}
function pages(source: Batch["input"]["sources"][number]) {
  if (source.allPages) return `全部 ${source.to} 页`;
  if (!source.from && !source.to) return "已有文字";
  const from = source.from ?? 1;
  const range =
    source.to === from
      ? `第 ${from} 页`
      : `第 ${from} 至 ${source.to ?? "末"} 页`;
  return source.readableOnly ? range + "（可读部分）" : range;
}

export function Scope({ batch }: { batch: Batch }) {
  return (
    <div className="exam-scope">
      {batch.sources.map((s, i) => (
        <div key={i}>
          <strong>{s.title}</strong>
          <p>
            {pages(batch.input.sources[i])} · 已读取 {s.used} / {s.total}{" "}
            个来源页
            {s.scan ? " · 含 OCR 识别文字，请核对原文" : ""}
            {s.partial ? " · 仅选取部分原文" : ""}
            {s.missing ? " · " + s.missing + " 页缺少正文" : ""}
          </p>
        </div>
      ))}
      {batch.plan?.unknown && (
        <p className="exam-warning">待核实 · {batch.plan.unknown}</p>
      )}
    </div>
  );
}
const levels = { foundation: "基础", standard: "进阶", stretch: "挑战" };
export function Distribution({ plan }: { plan: Plan }) {
  const total = score(plan);
  return (
    <div className="exam-distribution">
      <strong>
        {plan.sections.reduce((a, s) => a + s.count, 0)} 题 · {total} 分 ·{" "}
        {plan.minutes || "待定"} 分钟
      </strong>
      <div className="exam-bar" aria-hidden>
        {plan.sections.map((s, i) => (
          <span
            key={i}
            data-level={s.level}
            style={{ flex: s.marks * s.count }}
          />
        ))}
      </div>
      <div className="exam-legend">
        {Object.entries(levels).map(([k, v]) => (
          <span key={k}>
            <i data-level={k} />
            {v}{" "}
            {plan.sections.reduce(
              (a, s) => a + (s.level === k ? s.count * s.marks : 0),
              0,
            )}{" "}
            分
          </span>
        ))}
      </div>
      {plan.sections.map((s, i) => (
        <div className="exam-weight" key={i}>
          <span>
            {s.type} × {s.count}
          </span>
          <meter
            min={0}
            max={total || 1}
            value={s.marks * s.count}
            aria-label={s.type}
          />
          <span>{Math.round((s.marks * s.count * 100) / (total || 1))}%</span>
        </div>
      ))}
    </div>
  );
}
type Section = Plan["sections"][number];
const sum = (marks: number[]) => marks.reduce((a, b) => a + b, 0);
const positive = (value: number, max: number) =>
  Number.isInteger(value) && value >= 1 && value <= max;

function sectionIssue(s: Section) {
  if (!s.type.trim()) return "请填写题型名称。";
  if (!positive(s.count, 60)) return "每种题型需填 1 至 60 题，限整数。";
  const parts = s.choice ? undefined : sectionParts(s);
  if (parts?.some((n) => !positive(n, 300)))
    return "每问请填写 1 至 300 的整数分值。";
  if (!positive(s.marks, 300)) return "每题合计需为 1 至 300 的整数分值。";
  if (validLayout(s)) return "";
  if (s.choice) return "单选题不设分问。请删除题型名称或要求中的分问说明。";
  const mismatch = "请核对题型名称或要求中的分问数量，确保与每题设置一致。";
  if (!parts?.length) return mismatch;
  if (parts.length > 15) return "每题最多 15 问，请减少分问。";
  if (sum(parts) !== s.marks)
    return "分问合计与每题分值不同，请调整分问分值或题型要求。";
  const original = sectionParts({ ...s, partMarks: undefined });
  if (original?.length && original.join() !== parts.join()) {
    return (
      "题型名称或要求中仍写有 " +
      original.join(" + ") +
      " 分，请修改或删除旧分值。"
    );
  }
  return mismatch;
}

function PartsEditor({
  section,
  parts,
  change,
}: {
  section: Section;
  parts: number[];
  change: (changes: Partial<Section>) => void;
}) {
  const original = sectionParts({ ...section, partMarks: undefined });
  const total = sum(parts);
  const valid = parts.length
    ? parts.every((n) => positive(n, 300))
    : positive(section.marks, 300);
  function apply(next: number[]) {
    change(
      next.length
        ? { partMarks: next, marks: sum(next) }
        : { partMarks: undefined },
    );
  }
  function add() {
    const next = parts.length ? [...parts] : [section.marks];
    const largest = Math.max(...next);
    // Keep the total stable when the current allocation can be split.
    if (largest > 1) {
      next[next.indexOf(largest)] = Math.ceil(largest / 2);
      next.push(Math.floor(largest / 2));
    } else if (parts.length) next.push(1);
    apply(next);
  }
  return (
    <fieldset className="exam-parts">
      <legend>每题分问</legend>
      {!!parts.length && (
        <>
          <p role="status">
            {parts.length} 问 · 每题 {total} 分 · 本题型共{" "}
            {total * section.count} 分
          </p>
          {valid && (
            <div className="exam-bar" aria-hidden="true">
              {parts.map((value, j) => (
                <span key={j} style={{ flex: value }} />
              ))}
            </div>
          )}
          <div className="exam-parts-grid">
            {parts.map((value, j) => (
              <div key={j} className="exam-part">
                <label>
                  ({String.fromCharCode(97 + j)})
                  <input
                    type="number"
                    required
                    inputMode="numeric"
                    min={1}
                    max={300}
                    aria-label={"第 " + (j + 1) + " 问分值"}
                    aria-invalid={!positive(value, 300)}
                    value={value || ""}
                    onChange={(e) =>
                      apply(
                        parts.map((n, k) => (k === j ? +e.target.value : n)),
                      )
                    }
                  />
                  分
                </label>
                {!(parts.length === 1 && original?.length) && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={"删除第 " + (j + 1) + " 问"}
                    onClick={() => apply(parts.filter((_, k) => k !== j))}
                  >
                    <X />
                  </Button>
                )}
              </div>
            ))}
          </div>
        </>
      )}
      {!parts.length && <p>可按每题分值拆分，或按题型要求生成。</p>}
      {original?.length ? (
        <small>
          名称或要求中的分值为 {original.join(" + ")}{" "}
          分。取消限定时请一并删除原有分值。
        </small>
      ) : null}
      <div className="exam-row">
        {parts.length < 15 && (
          <Button
            type="button"
            variant="outline"
            disabled={!valid}
            onClick={add}
          >
            <Plus />
            {parts.length ? "添加分问" : "设置分问"}
          </Button>
        )}
        {section.partMarks?.length && !original?.length ? (
          <Button type="button" variant="ghost" onClick={() => apply([])}>
            不限定分问
          </Button>
        ) : null}
        {original?.length &&
        (original.join() !== parts.join() ||
          sum(original) !== section.marks) ? (
          <Button type="button" variant="ghost" onClick={() => apply(original)}>
            按要求还原
          </Button>
        ) : null}
      </div>
    </fieldset>
  );
}

function describe(plan: Plan, mock: boolean) {
  const topics = plan.topics.length + " 个主题";
  return mock
    ? topics +
        "、" +
        plan.sections.reduce((n, s) => n + s.count, 0) +
        " 题、" +
        score(plan) +
        " 分、" +
        (plan.minutes || "未定") +
        " 分钟"
    : topics;
}

export function Blueprint({
  batch,
  busy,
  confirm,
  goal,
  previous,
  onEdit,
}: {
  batch: Batch;
  goal: Goal;
  previous?: EditedPlan;
  onEdit: (value: EditedPlan) => void;
  busy: boolean;
  confirm: (p: Plan, count: number) => void;
}) {
  const [initial] = useState(() => startPlan(batch, goal, previous));
  const [last] = useState(previous?.id !== batch.id ? previous : undefined);
  const [plan, set] = useState(initial.plan);
  const [count, setCount] = useState(initial.count);
  const [topic, changeTopic] = useState(initial.topic);
  const [topics, allTopics] = useState(initial.topics);
  useEffect(() => {
    onEdit({ ...initial, plan, count, topic, topics });
  }, [onEdit, initial, plan, count, topic, topics]);
  const topicHeading = useRef<HTMLHeadingElement>(null);
  const settingsHeading = useRef<HTMLHeadingElement>(null);
  const [customize, setCustomize] = useState(!!previous);
  const suggestion = batch.plan!;
  const mock = batch.input.mode === "mock";
  const quick = mock && goal === "quick";
  const expanded = !quick || customize;
  const selected = batch.sources.reduce((n, s) => n + s.total, 0);
  const used = batch.sources.reduce((n, s) => n + s.used, 0);
  const missing = batch.sources.reduce((n, s) => n + s.missing, 0);
  const draft = topic.trim();
  const full = plan.topics.length >= 24;
  const duplicate = plan.topics.includes(draft);
  const canAdd = !!draft && !duplicate && !full && !busy;
  const issues = mock ? plan.sections.map(sectionIssue) : [];
  const invalidSection = issues.findIndex(Boolean);
  const countError =
    mock && !positive(count, 12) ? "套数请填 1 至 12 的整数。" : "";
  const minutesError =
    mock && !positive(plan.minutes, 600) ? "时长请填 1 至 600 的整数。" : "";
  const total = plan.sections.reduce((n, s) => n + s.count, 0);
  const totalError =
    mock && !plan.sections.length
      ? "请添加至少一种题型。"
      : total > 80
        ? "单卷共 " + total + " 题，最多 80 题，请减少题量。"
        : "";
  const topicError =
    plan.topics.length > 24
      ? "最多选择 24 个主题。"
      : !plan.topics.length
        ? "请至少选择一个主题。"
        : "";
  const languageError = !plan.language.trim() ? "请填写语言。" : "";
  const difficultyError = !plan.difficulty.trim() ? "请填写难度。" : "";
  const formError =
    topicError ||
    countError ||
    minutesError ||
    languageError ||
    difficultyError ||
    totalError;
  const valid =
    !formError &&
    invalidSection === -1 &&
    !draft &&
    blueprint.safeParse(plan).success &&
    (!mock ||
      (Number.isInteger(count) &&
        count >= 1 &&
        count <= 12 &&
        plan.minutes > 0 &&
        plan.sections.length > 0));
  const patch = (p: Partial<Plan>) => set({ ...plan, ...p });
  function addTopic() {
    if (!canAdd) return;
    const next = topics.includes(draft) ? topics : [...topics, draft];
    allTopics(next);
    patch({
      topics: next.filter((t) => t === draft || plan.topics.includes(t)),
    });
    changeTopic("");
  }
  function edit(index: number, changes: Partial<Plan["sections"][number]>) {
    patch({
      sections: plan.sections.map((s, i) =>
        i === index ? { ...s, ...changes } : s,
      ),
    });
  }
  return (
    <form onSubmit={(e) => e.preventDefault()}>
      <p role="status" className={missing ? "exam-warning" : undefined}>
        <strong>
          已读取 {used} / {selected} 页
        </strong>
        {missing > 0 && ` · ${missing} 页没有可用文字，已跳过`}
        {batch.sources.some((s) => s.partial) && " · 含原文节选"}
      </p>
      {last && (
        <div className="exam-comparison">
          <h3>重新分析的建议</h3>
          <p>
            上次 {describe(last.original, mock)}，本次{" "}
            {describe(suggestion, mock)}。已保留原设置。
          </p>
          <details>
            <summary>逐项查看或采用新建议</summary>
            {(
              [
                "topics",
                "sections",
                "minutes",
                "excluded",
                "difficulty",
                "language",
              ] as const
            ).map((key) => {
              if (!mock && (key === "sections" || key === "minutes"))
                return null;
              const value = (p: Plan) =>
                JSON.stringify(
                  key === "sections" ? [p.sections, p.rules] : p[key],
                );
              if (value(initial.plan) === value(suggestion)) return null;
              const name = {
                topics: "主题",
                sections: "题型",
                minutes: "时长",
                excluded: "不考范围",
                difficulty: "难度",
                language: "语言",
              }[key];
              const describeValue = (p: Plan) =>
                key === "topics"
                  ? p.topics.join("、")
                  : key === "sections"
                    ? p.sections
                        .map(
                          (s) =>
                            s.type +
                            " × " +
                            s.count +
                            " 题，每题 " +
                            s.marks +
                            " 分 · " +
                            levels[s.level] +
                            (s.optionCount
                              ? " · " + s.optionCount + " 个选项"
                              : "") +
                            (s.partMarks?.length
                              ? " · 分问 " + s.partMarks.join(" + ")
                              : "") +
                            (s.instructions ? " · " + s.instructions : ""),
                        )
                        .concat(p.rules ?? [])
                        .join("、")
                    : key === "minutes"
                      ? p.minutes + " 分钟"
                      : p[key] || "无";
              return (
                <div className="exam-item" key={key}>
                  <strong>{name}</strong>
                  <p>现在 · {describeValue(plan)}</p>
                  <p>建议 · {describeValue(suggestion)}</p>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={value(plan) === value(suggestion)}
                    onClick={() => {
                      if (key === "sections")
                        patch({
                          sections: suggestion.sections,
                          rules: suggestion.rules,
                        });
                      else patch({ [key]: suggestion[key] });
                    }}
                  >
                    采用建议的{name}
                  </Button>
                </div>
              );
            })}
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                set(initial.plan);
                setCount(initial.count);
                changeTopic(initial.topic);
                allTopics(initial.topics);
              }}
            >
              撤销更改，沿用上次设置
            </Button>
          </details>
        </div>
      )}
      <div className="exam-grid" data-compact={!expanded || undefined}>
        <aside>
          <h2 ref={topicHeading} tabIndex={-1} aria-live="polite">
            {quick ? "确认考点" : mock ? "确认考点和题型" : "确认章节"} ·{" "}
            {plan.topics.length} 个主题
          </h2>
          {topicError && (
            <p role="alert" className="exam-field-error">
              {topicError}
            </p>
          )}
          <p>
            已勾选的主题决定{mock ? "命题范围" : "讲义章节"}
            。展开来源可核对原文。
          </p>
          <div className="exam-scroll">
            {topics.map((t) => (
              <div key={t} className="exam-item">
                <label className="exam-check">
                  <input
                    type="checkbox"
                    checked={plan.topics.includes(t)}
                    disabled={full && !plan.topics.includes(t)}
                    onChange={(e) =>
                      patch({
                        topics: topics.filter((x) =>
                          x === t ? e.target.checked : plan.topics.includes(x),
                        ),
                      })
                    }
                  />
                  {t}
                </label>
                {batch.evidence?.find((e) => e.topic === t) ? (
                  <Citations
                    refs={batch.evidence
                      .filter((e) => e.topic === t)
                      .map((e) => e.ref)}
                    batch={batch}
                  />
                ) : (
                  <small>本次未定位原文，请核对范围</small>
                )}
              </div>
            ))}
          </div>
          <div className="exam-row">
            <input
              aria-label="补充主题"
              value={topic}
              maxLength={140}
              placeholder="补充主题"
              enterKeyHint="done"
              onKeyDown={(e) => {
                if (
                  e.key !== "Enter" ||
                  e.nativeEvent.isComposing ||
                  e.keyCode === 229
                )
                  return;
                e.preventDefault();
                addTopic();
              }}
              onChange={(e) => changeTopic(e.target.value)}
            />
            <Button
              type="button"
              variant="outline"
              disabled={!canAdd}
              onClick={addTopic}
            >
              添加
            </Button>
          </div>
          {draft && (
            <p role="status">
              {duplicate
                ? "这个主题已经选中，请清空输入框或填写其他主题。"
                : full
                  ? "最多选 24 个主题，可取消勾选后再添加。"
                  : "按回车或点击添加，将这个主题纳入范围。"}
            </p>
          )}
          {expanded && (
            <label>
              不考范围
              <textarea
                value={plan.excluded}
                maxLength={800}
                placeholder="没有明确排除项"
                onChange={(e) => patch({ excluded: e.target.value })}
              />
            </label>
          )}
          {expanded && <Scope batch={batch} />}
          {quick && (
            <div className="exam-row">
              <strong>
                {total} 题 · {score(plan)} 分 · {plan.minutes || "待定"} 分钟
              </strong>
              <Button
                type="button"
                variant="outline"
                aria-controls="exam-plan-settings"
                aria-expanded={expanded}
                onClick={() => setCustomize(!expanded)}
              >
                {expanded ? "收起快练设置" : "调整快练设置"}
              </Button>
            </div>
          )}
        </aside>
        <section id="exam-plan-settings" hidden={!expanded}>
          <div className="exam-row">
            <h2 ref={settingsHeading} tabIndex={-1}>
              {mock
                ? goal === "quick"
                  ? "快练设置"
                  : "题型与分值"
                : "讲义安排"}
            </h2>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                changeTopic("");
                set(suggestedPlan(batch.plan!, goal));
                allTopics([...new Set([...topics, ...batch.plan!.topics])]);
              }}
            >
              <RotateCcw />
              还原建议
            </Button>
          </div>
          {mock ? (
            <>
              <small>
                题量、分值和时长为练习建议，未注明的权重按估算处理。
              </small>
              <Distribution plan={plan} />
              {totalError && (
                <p
                  id="exam-total-error"
                  role="alert"
                  className="exam-field-error"
                >
                  {totalError}
                </p>
              )}
            </>
          ) : (
            <p role="status">
              已选 {plan.topics.length} 个主题，将生成 {plan.topics.length} 章。
            </p>
          )}
          <FieldGroup className="exam-fields">
            {mock && (
              <>
                <Field>
                  <label>
                    套数
                    <input
                      type="number"
                      required
                      min={1}
                      max={12}
                      aria-invalid={!!countError}
                      aria-describedby={
                        countError ? "exam-count-error" : undefined
                      }
                      value={count || ""}
                      onChange={(e) => setCount(+e.target.value)}
                    />
                  </label>
                  {countError && (
                    <small
                      className="exam-field-error"
                      role="alert"
                      id="exam-count-error"
                    >
                      {countError}
                    </small>
                  )}
                  <div
                    className="exam-presets"
                    role="group"
                    aria-label="套数预设"
                  >
                    {[1, 3, 5, 10].map((n) => (
                      <button
                        type="button"
                        key={n}
                        aria-pressed={n === count}
                        onClick={() => setCount(n)}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                </Field>
                <Field>
                  <label>
                    时长（分钟）
                    <input
                      type="number"
                      required
                      min={1}
                      max={600}
                      aria-invalid={!!minutesError}
                      aria-describedby={
                        minutesError ? "exam-minutes-error" : undefined
                      }
                      value={plan.minutes || ""}
                      onChange={(e) => patch({ minutes: +e.target.value })}
                    />
                  </label>
                  {minutesError && (
                    <small
                      className="exam-field-error"
                      role="alert"
                      id="exam-minutes-error"
                    >
                      {minutesError}
                    </small>
                  )}
                </Field>
              </>
            )}
            <Field>
              <label>
                语言
                <input
                  required
                  list="exam-languages"
                  aria-invalid={!!languageError}
                  aria-describedby={
                    languageError ? "exam-language-error" : undefined
                  }
                  value={plan.language}
                  maxLength={140}
                  onChange={(e) => patch({ language: e.target.value })}
                />
              </label>
              {languageError && (
                <small
                  className="exam-field-error"
                  role="alert"
                  id="exam-language-error"
                >
                  {languageError}
                </small>
              )}
              <datalist id="exam-languages">
                <option value="英文题目，中英双语解析与讲义" />
                <option value="全英文" />
                <option value="全中文" />
              </datalist>
            </Field>
            <Field>
              <label>
                难度
                <input
                  required
                  list="exam-levels"
                  maxLength={400}
                  aria-invalid={!!difficultyError}
                  aria-describedby={
                    difficultyError ? "exam-difficulty-error" : undefined
                  }
                  value={plan.difficulty}
                  onChange={(e) => patch({ difficulty: e.target.value })}
                />
              </label>
              {difficultyError && (
                <small
                  className="exam-field-error"
                  role="alert"
                  id="exam-difficulty-error"
                >
                  {difficultyError}
                </small>
              )}
              <datalist id="exam-levels">
                <option value="基础巩固" />
                <option value="与参考材料相近" />
                <option value="进阶应用" />
              </datalist>
            </Field>
          </FieldGroup>
          {mock ? (
            <>
              {plan.sections.map((s, i) => {
                const parts = s.choice ? [] : (sectionParts(s) ?? []);
                return (
                  <details
                    className="exam-item"
                    key={i}
                    open={goal === "custom" && i === 0}
                  >
                    <summary>
                      {i + 1}　{s.type} · {s.count} 题 × {s.marks} 分 ·{" "}
                      {levels[s.level]}
                      {!!parts.length && (
                        <small className="exam-parts-summary">
                          每题 {parts.join(" + ")} 分
                        </small>
                      )}
                      {s.choice && s.optionCount && (
                        <small className="exam-parts-summary">
                          每题 {s.optionCount} 个选项
                        </small>
                      )}
                      {issues[i] && (
                        <span
                          className="exam-parts-issue"
                          role="status"
                          id={"exam-section-error-" + i}
                        >
                          {issues[i]}
                        </span>
                      )}
                    </summary>
                    {issues[i] && (
                      <p className="exam-field-error">{issues[i]}</p>
                    )}
                    <div className="exam-fields">
                      <label>
                        题型名称
                        <input
                          aria-invalid={!s.type.trim()}
                          aria-describedby={
                            !s.type.trim()
                              ? "exam-section-error-" + i
                              : undefined
                          }
                          value={s.type}
                          maxLength={140}
                          onChange={(e) => edit(i, { type: e.target.value })}
                        />
                      </label>
                      <label>
                        作答形式
                        <select
                          aria-label="作答形式"
                          value={s.choice ? "one" : "open"}
                          onChange={(e) =>
                            edit(i, {
                              choice: e.target.value === "one",
                              partMarks: undefined,
                              optionCount: undefined,
                            })
                          }
                        >
                          <option value="one">单选</option>
                          <option value="open">分步作答</option>
                        </select>
                      </label>
                      <label>
                        题数
                        <input
                          type="number"
                          min={1}
                          max={60}
                          aria-invalid={!positive(s.count, 60) || !!totalError}
                          aria-describedby={
                            !positive(s.count, 60)
                              ? "exam-section-error-" + i
                              : totalError
                                ? "exam-total-error"
                                : undefined
                          }
                          value={s.count || ""}
                          onChange={(e) => edit(i, { count: +e.target.value })}
                        />
                      </label>
                      <label>
                        每题分值
                        <input
                          type="number"
                          min={1}
                          max={300}
                          aria-invalid={!positive(s.marks, 300)}
                          aria-describedby={
                            !positive(s.marks, 300)
                              ? "exam-section-error-" + i
                              : undefined
                          }
                          value={s.marks || ""}
                          aria-label="每题分值"
                          readOnly={!!parts.length}
                          onChange={(e) => edit(i, { marks: +e.target.value })}
                        />
                        {!!parts.length && <small>按下方分问自动合计</small>}
                      </label>
                      <label>
                        难度分组
                        <select
                          value={s.level}
                          onChange={(e) =>
                            edit(i, { level: e.target.value as typeof s.level })
                          }
                        >
                          {Object.entries(levels).map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                        </select>
                      </label>
                      {s.choice ? (
                        <label>
                          选项数量
                          <select
                            aria-label="选项数量"
                            value={s.optionCount ?? ""}
                            onChange={(e) =>
                              edit(i, {
                                optionCount: +e.target.value || undefined,
                              })
                            }
                          >
                            <option value="">不限定</option>
                            {[3, 4, 5, 6].map((n) => (
                              <option key={n} value={n}>
                                {n} 个（A–{String.fromCharCode(64 + n)}）
                              </option>
                            ))}
                          </select>
                        </label>
                      ) : (
                        <PartsEditor
                          section={s}
                          parts={parts}
                          change={(changes) => edit(i, changes)}
                        />
                      )}
                      <label className="exam-requirements">
                        字数、图表与分问要求
                        <textarea
                          aria-label="字数、图表与分问要求"
                          value={s.instructions}
                          maxLength={300}
                          onChange={(e) =>
                            edit(i, { instructions: e.target.value })
                          }
                        />
                      </label>
                    </div>
                    <Button
                      variant="ghost"
                      type="button"
                      onClick={() =>
                        patch({
                          sections: plan.sections.filter((_, n) => n !== i),
                        })
                      }
                    >
                      移除此题型
                    </Button>
                  </details>
                );
              })}
              <Button
                type="button"
                variant="outline"
                disabled={plan.sections.length >= 20}
                onClick={() =>
                  patch({
                    sections: [
                      ...plan.sections,
                      {
                        type: "简答",
                        choice: false,
                        count: 1,
                        marks: 5,
                        level: "standard",
                        instructions: "",
                      },
                    ],
                  })
                }
              >
                <Plus />
                添加题型
              </Button>
            </>
          ) : (
            <p>
              每个主题单独成章，含概念、示例、即时自测、独立习题和分步答案。按资料整理术语、公式与图表。
            </p>
          )}
        </section>
      </div>
      <details className="exam-final-scope">
        <summary>
          核对范围 · {batch.sources.length} 份资料
          {batch.sources.length === 1
            ? " · " + pages(batch.input.sources[0])
            : ` · 已读 ${used}/${selected} 页`}
          {mock
            ? ` · ${plan.minutes || "待定"} 分钟 · ${count || "待定"} 套`
            : ` · ${plan.topics.length} 章`}
        </summary>
        <Scope batch={batch} />
        <p>已选主题 · {plan.topics.join("、") || "未选择"}</p>
        <div className="exam-row">
          <Button
            type="button"
            variant="outline"
            onClick={() => topicHeading.current?.focus()}
          >
            调整主题
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setCustomize(true);
              requestAnimationFrame(() => settingsHeading.current?.focus());
            }}
          >
            {mock ? "调整试卷设置" : "调整讲义设置"}
          </Button>
        </div>
      </details>
      <div className="exam-actions">
        <small>
          {draft
            ? "请先添加主题或清空输入框"
            : invalidSection !== -1
              ? "请检查第 " +
                (invalidSection + 1) +
                " 个题型。" +
                issues[invalidSection]
              : !valid
                ? formError || "请检查各项设置。"
                : examLanguage(plan.language) === "bilingual"
                  ? "缺少中文解析时，会另请 AI 补译。不会添加待办或排期。"
                  : "自主练习，不会添加待办或排期。"}
          {valid && !draft && " 内容不完整时，AI 每步最多自动补一次。"}
        </small>
        <Button
          type="button"
          disabled={!valid || busy}
          onClick={(e) => {
            if (valid && !busy && e.currentTarget.form?.reportValidity())
              confirm(plan, count);
          }}
        >
          确认生成 {mock ? count + " 套" : plan.topics.length + " 章"}
        </Button>
      </div>
    </form>
  );
}
