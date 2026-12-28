import {
  documentPlan,
  answerLetter,
  currentEdition,
  timeBudget,
  reviewAdvice,
  sourceNote,
  sourceQuote,
  valueNote,
} from "./paper-plan";
import { examLanguage, withChinese } from "../../lib/exams/language";
import { StudyText as Text } from "@/components/StudyText";
import { labels as names } from "./files";
import {
  score,
  type Batch,
  type Chart,
  type Part,
  type Plan,
  type Reference,
  type Chapter,
  type Question,
  type Reading,
} from "../../lib/exams/contract";
import { unitName } from "./client";
import { guideMarks, intervalEndpoints, legend } from "./notes-figure";
import { NotesReader } from "./notes-reader";
import "./notes-reader.css";

function Figure({ chart, guide = false }: { chart: Chart; guide?: boolean }) {
  const marks = guide ? guideMarks(chart) : [];
  const endpoints = guide ? intervalEndpoints(chart) : undefined;
  const points = chart.lines.flatMap((l) => l.points);
  const xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1]);
  const x0 = Math.min(...xs),
    x1 = Math.max(...xs),
    y0 = Math.min(...ys),
    y1 = Math.max(...ys);
  const x = (v: number) =>
    x0 === x1 ? 226 : 72 + (326 * (v - x0)) / (x1 - x0);
  const y = (v: number) =>
    y0 === y1 ? 105 : 182 - (155 * (v - y0)) / (y1 - y0);
  return (
    <figure>
      <figcaption>
        <b>
          <Text>{chart.title}</Text>
        </b>
        {chart.caption && (
          <span>
            <Text>{chart.caption}</Text>
          </span>
        )}
      </figcaption>
      <p>
        <Text>{chart.y}</Text> ↑
      </p>
      <svg
        viewBox="0 0 450 220"
        role="img"
        aria-label={chart.title}
        width="450"
      >
        <path d="M72 14 V182 H411" stroke="currentColor" fill="none" />
        <g fontSize="14" textAnchor="middle" fill="currentColor">
          {Array.from(new Set([x0, x1])).map((v) => (
            <text key={v} x={x(v)} y={205}>
              {String(v).length > 7 ? v.toExponential(1) : v}
            </text>
          ))}
          {Array.from(new Set([y0, y1])).map((v) => (
            <text key={v} x={62} textAnchor="end" y={y(v) + 4}>
              {String(v).length > 7 ? v.toExponential(1) : v}
            </text>
          ))}
        </g>
        {chart.lines.map((l, i) => (
          <g key={i} stroke={["#193d5b", "#9b4426", "#2d5c57", "#85571e"][i]}>
            <polyline
              fill="none"
              strokeWidth={2.5}
              strokeDasharray={["none", "8 4", "3 3", "8 3 2 3"][i]}
              points={l.points.map(([a, b]) => x(a) + "," + y(b)).join(" ")}
            />
            {(endpoints ?? l.points).map(([a, b]) => (
              <circle
                key={a}
                r={endpoints ? 3.5 : 3}
                fill={endpoints ? "#173e5c" : "white"}
                strokeWidth={endpoints ? 0 : 2}
                cx={x(a)}
                cy={y(b)}
              />
            ))}
          </g>
        ))}
        {marks.length === 3 && (
          <line
            x1={x(marks[1].x)}
            x2={x(marks[2].x)}
            y1={y(marks[1].y)}
            y2={y(marks[1].y)}
            stroke="#9b4426"
            strokeWidth={4}
          />
        )}
        {marks.map((m) => (
          <g key={m.name} fill="#173e5c">
            {m.name !== "E" && (
              <line
                x1={x(m.x)}
                x2={x(m.x)}
                y1={m.name === "V" ? 26 : y(m.y)}
                y2={182}
                stroke="currentColor"
                strokeDasharray="3 3"
              />
            )}
            <circle cx={x(m.x)} cy={y(m.y)} r={3.5} />
            <text
              x={x(m.x) + (m.name === "Qs" ? -6 : 6)}
              textAnchor={m.name === "Qs" ? "end" : "start"}
              y={y(m.y) - 6}
              stroke="white"
              strokeWidth={3}
              paintOrder="stroke"
              fontSize={14}
              fontWeight={700}
            >
              {m.name}
            </text>
          </g>
        ))}
      </svg>
      <p>
        → <Text>{chart.x}</Text>
      </p>
      {chart.lines.map((l, i) => (
        <p key={i}>
          <b>
            {["━━", "┅┅", "···", "┅·"][i]} <Text>{l.name}</Text>
          </b>
          {" · "}
          {guide
            ? legend(l, marks, endpoints)
            : l.points.map(([a, b]) => "(" + a + ", " + b + ")").join(" · ")}
        </p>
      ))}
    </figure>
  );
}
function StudyFigure({ chart }: { chart: Chart }) {
  return <Figure chart={chart} guide />;
}
const letter = (i: number) => String.fromCharCode(65 + i);
const levels = { foundation: "基础", standard: "进阶", stretch: "挑战" };

function Sources({
  items,
  batch,
  question,
  concise,
}: {
  items: Reference[];
  batch: Batch;
  question?: Question;
  concise?: boolean;
}) {
  if (!items.length) return null;
  return (
    <div className="exam-refs">
      {items.map((r, i) => (
        <p key={i}>
          <b>
            {question && sourceNote(batch, r) + " · "}
            {concise
              ? "资料 " + r.source
              : batch.sources[r.source - 1].title} · {unitName(r.unit, r.page)}
          </b>
          　{question ? sourceQuote(batch, r) : "“" + r.excerpt + "”"}
        </p>
      ))}
      {question && valueNote(question) && <p>{valueNote(question)}</p>}
    </div>
  );
}
function IndexTable({
  items,
  batch,
}: {
  items: Chapter["index"];
  batch: Batch;
}) {
  if (!items.length) return null;
  return (
    <table className="exam-terms">
      <thead>
        <tr>
          <th scope="col">条目</th>
          <th scope="col">说明与出处</th>
        </tr>
      </thead>
      <tbody>
        {items.map((t, i) => (
          <tr key={i}>
            <th scope="row">
              <small>
                {{ term: "术语", formula: "公式", tool: "工具" }[t.kind]}
              </small>
              <Text>{t.name}</Text>
            </th>
            <td>
              <Text>{t.detail}</Text>
              <Sources items={t.refs} batch={batch} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
function Summary({ plan, sheet }: { plan: Plan; sheet: boolean }) {
  const total = score(plan);
  // Round cumulative times to keep the section totals equal to the paper duration.
  const minutes = (end: number) =>
    Math.round(
      (plan.minutes *
        plan.sections
          .slice(0, end)
          .reduce((n, s) => n + s.count * s.marks, 0)) /
        total,
    );
  return (
    <>
      {sheet && (
        <div className="exam-identity">
          <span>Name</span>
          <span>ID</span>
          <span>Date</span>
        </div>
      )}
      <table className="exam-summary">
        <thead>
          <tr>
            <th scope="col">Section</th>
            <th scope="col">Items</th>
            <th scope="col">Marks</th>
            <th scope="col">
              {sheet ? (
                "Score"
              ) : (
                <>
                  <span className="exam-long-label">Budgeted </span>Time
                </>
              )}
            </th>
          </tr>
        </thead>
        <tbody>
          {plan.sections.map((s, i) => {
            const duration = minutes(i + 1) - minutes(i);
            return (
              <tr key={i}>
                <th scope="row">
                  {letter(i)} · <Text>{s.type}</Text>
                </th>
                <td>{s.count}</td>
                <td>{s.count * s.marks}</td>
                <td>{!sheet && (duration ? duration + " min" : "<1 min")}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Total</th>
            <td>{plan.sections.reduce((n, s) => n + s.count, 0)}</td>
            <td>{total}</td>
            <td>{!sheet && plan.minutes + " min"}</td>
          </tr>
        </tfoot>
      </table>
      {!sheet && !!plan.rules?.length && (
        <>
          <h3>Instructions</h3>
          <ul>
            {plan.rules.map((r, i) => (
              <li key={i}>
                <Text>{r}</Text>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
function QuickKey({ questions }: { questions: Question[] }) {
  const choices = questions.flatMap((q, i) =>
    q.correct
      ? [
          {
            number: i + 1,
            answer: answerLetter(q),
          },
        ]
      : [],
  );
  if (!choices.length) return null;
  return (
    <table className="exam-quick">
      <caption>单选答案速查</caption>
      {Array.from({ length: Math.ceil(choices.length / 5) }, (_, i) => {
        const group = choices.slice(i * 5, i * 5 + 5);
        return (
          <tbody key={i}>
            <tr>
              {group.map((c) => (
                <th scope="col" key={c.number}>
                  Q{c.number}
                </th>
              ))}
            </tr>
            <tr>
              {group.map((c) => (
                <td key={c.number}>{c.answer}</td>
              ))}
            </tr>
          </tbody>
        );
      })}
    </table>
  );
}
function SheetPart({ part }: { part: Question["parts"][number] }) {
  return (
    <div className="exam-lines">
      {part.drawing && <div className="exam-drawing" />}
      {Array.from(
        {
          length: Math.min(part.drawing ? 5 : 16, Math.max(3, part.marks + 2)),
        },
        (_, line) => (
          <div key={line} />
        ),
      )}
    </div>
  );
}
export function DocumentPage({
  batch,
  part,
  book,
  reading,
  course,
  openSource,
  onRefresh,
}: {
  batch: Batch;
  part: Part;
  book: number;
  reading: Reading;
  course: string;
  openSource: (button: HTMLButtonElement, id: string, page: number) => void;
  onRefresh: () => void;
}) {
  const { questions, chapter, overview, formulae } = reading;
  if (!currentEdition(batch, book, reading))
    return (
      <p role="alert">
        本卷已更新或仍有题目需修正。{" "}
        <button type="button" className="underline" onClick={onRefresh}>
          刷新当前版本
        </button>
      </p>
    );
  const plan = documentPlan(batch, part, reading),
    mock = batch.input.mode === "mock";
  const english = examLanguage(plan.language) === "en";
  const sections = mock
    ? plan.sections.flatMap((s) => Array.from({ length: s.count }, () => s))
    : [];
  const key = part === "key",
    sheet = part === "sheet",
    review = part === "review",
    cover = mock && part === "paper";
  const title = overview
    ? "术语、公式与图表"
    : mock
      ? course
      : plan.topics[book - 1];
  const contents =
    part === "notes" && chapter
      ? undefined
      : (chapter?.concepts.map((c) => c.heading) ??
        overview?.map((_, i) => plan.topics[i]));
  return (
    <>
      <div className={cover ? "exam-cover" : undefined}>
        <header>
          <small>
            UNNC Study　/　{mock ? "MOCK" : "STUDY"}{" "}
            {overview ? "INDEX" : String(book).padStart(2, "0")}
            　·　自主练习，非官方
            {reading.questionVersion &&
              " · 版本 " + reading.questionVersion.slice(0, 10)}
          </small>
          <h2>{mock ? title : <Text>{title}</Text>}</h2>
          <p>
            {overview
              ? "已完成 " + overview.length + " 章"
              : !mock && part === "paper"
                ? "独立练习"
                : names[part]}
            {" · "}
            {mock
              ? plan.minutes + " min　/　" + score(plan) + " marks"
              : course}
          </p>
        </header>
        {(sheet || cover) && <Summary plan={plan} sheet={sheet} />}
      </div>
      {contents && (
        <nav className="exam-outline" aria-label="章节导航">
          {contents.map((heading, i) => (
            <a key={i} href={"#exam-heading-" + i}>
              <b>{String(i + 1).padStart(2, "0")}</b> <Text>{heading}</Text>
            </a>
          ))}
        </nav>
      )}
      {chapter && part === "notes" && (
        <NotesReader
          key={batch.id + ":" + batch.revision + ":" + book}
          batch={batch}
          chapter={chapter}
          excluded={plan.excluded}
          Figure={StudyFigure}
          openSource={openSource}
        />
      )}
      {part === "formula" &&
        (formulae?.length ? (
          <IndexTable items={formulae} batch={batch} />
        ) : (
          <p>本卷没有可单列的公式。</p>
        ))}
      {overview?.map((entry, n) => (
        <div className="exam-index" key={n}>
          <h3 tabIndex={-1} id={"exam-heading-" + n}>
            第 {n + 1} 章 · <Text>{plan.topics[n]}</Text>
          </h3>
          <IndexTable items={entry.index} batch={batch} />
          {entry.figures.map((c, i) => (
            <section key={i}>
              <StudyFigure chart={c.chart} />
              <Sources items={c.refs} batch={batch} />
            </section>
          ))}
          {!entry.index.length && !entry.figures.length && (
            <p>本章没有可单列的公式、术语或图表。</p>
          )}
        </div>
      ))}
      {key && <QuickKey questions={questions} />}
      {questions.map((q, i) => {
        const section = sections[i],
          total = q.parts.reduce((sum, p) => sum + p.marks, 0);
        const start = section && section !== sections[i - 1];
        const showQuestion = !sheet && !review;
        return (
          <section
            className={
              sheet && q.options.length
                ? "exam-question exam-choice-sheet"
                : "exam-question"
            }
            key={i}
          >
            {start && (
              <>
                <h3>
                  Section {letter(plan.sections.indexOf(section))} ·{" "}
                  <Text>{section.type}</Text>　{section.count * section.marks}{" "}
                  marks
                </h3>
                {cover && section.instructions && (
                  <p className="exam-instructions">
                    <Text>{section.instructions}</Text>
                  </p>
                )}
              </>
            )}
            {!mock &&
              (i === 0 ||
                !!q.options.length !== !!questions[i - 1].options.length) && (
                <h3>
                  {english
                    ? q.options.length
                      ? "Multiple choice"
                      : "Written response"
                    : q.options.length
                      ? "选择题"
                      : "简答题"}
                </h3>
              )}
            <h4 className="exam-marked">
              <span>
                Q{i + 1}
                {"　"}
                {showQuestion ? (
                  <Text>{q.stem}</Text>
                ) : review ? (
                  <Text>{q.topic}</Text>
                ) : null}
              </span>
              {(q.parts.length > 1 || !showQuestion) && <b>[{total}]</b>}
            </h4>
            {review && section && (
              <p>
                {levels[section.level]} · {timeBudget(plan, total)}
                {q.correct && " · 参考答案 " + answerLetter(q)}
              </p>
            )}
            {showQuestion && q.chart && <Figure chart={q.chart} />}
            {q.parts.map((p, j) => {
              const label =
                q.parts.length > 1
                  ? "(" + String.fromCharCode(97 + j) + ") "
                  : "";
              return (
                <div key={j} className={sheet ? "exam-response" : undefined}>
                  {(label || showQuestion) && (
                    <p className="exam-ask exam-marked">
                      <span>
                        <b>
                          {sheet && "Q" + (i + 1)}
                          {label}
                        </b>
                        {showQuestion && <Text>{p.ask}</Text>}
                      </span>
                      <b>[{p.marks}]</b>
                    </p>
                  )}
                  {sheet &&
                    (!!q.options.length ? (
                      <p className="exam-bubbles">
                        {q.options.map((_, k) => (
                          <span key={k}>○ {letter(k)}</span>
                        ))}
                      </p>
                    ) : (
                      <SheetPart part={p} />
                    ))}
                  {showQuestion &&
                    q.options.map((o, k) => (
                      <p className="exam-option" key={k}>
                        <b>{letter(k)}.</b>
                        <span>
                          <Text>{o}</Text>
                        </span>
                      </p>
                    ))}
                  {key && (
                    <>
                      {q.unverifiedParts?.includes(j) ? (
                        <p>
                          计算结果待核对，请结合题设复算以下步骤。
                          {!q.options.length && (
                            <Text>{withChinese(p.answer, p.answerZh)}</Text>
                          )}
                        </p>
                      ) : (
                        <p>
                          <b>
                            参考答案　
                            {q.correct ? letter(q.correct - 1) + ". " : ""}
                          </b>
                          <Text>{withChinese(p.answer, p.answerZh)}</Text>
                        </p>
                      )}
                      {p.steps?.map((s, k) => (
                        <p className="exam-marked" key={k}>
                          <span>
                            <b>{k + 1}. </b>
                            <Text>{withChinese(s.text, s.textZh)}</Text>
                          </span>
                          <b>({s.marks})</b>
                        </p>
                      ))}
                    </>
                  )}
                  {(review || (key && !mock)) && p.review && (
                    <p>
                      <Text>
                        {reviewAdvice(
                          withChinese(p.review, p.reviewZh),
                          "错因复盘",
                        )}
                      </Text>
                    </p>
                  )}
                </div>
              );
            })}
            {key &&
              !q.unverifiedParts?.includes(0) &&
              !!q.eliminations?.length && (
                <>
                  <h4>选项解析</h4>
                  {q.eliminations.map((e, k) => (
                    <p key={k}>
                      <b>{letter(k)}. </b>
                      <Text>{e}</Text>
                    </p>
                  ))}
                </>
              )}
            {review && q.strategy && (
              <p>
                <Text>{reviewAdvice(q.strategy)}</Text>
              </p>
            )}
            {(key || review) && q.refs && (
              <Sources
                items={q.refs}
                batch={batch}
                question={mock ? q : undefined}
              />
            )}
          </section>
        );
      })}
      <footer>AI 生成 · 请结合原文核对推导、图形与评分建议。</footer>
    </>
  );
}
