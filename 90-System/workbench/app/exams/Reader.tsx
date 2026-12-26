import { useEffect, useState } from "react";
import { Download, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StudyText as Text } from "@/components/StudyText";
import { SegmentedControl } from "@/components/ui/studio";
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
import { type Client, errorText, unitName } from "./client";

function Figure({ chart }: { chart: Chart }) {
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
            {l.points.map(([a, b]) => (
              <circle
                key={a}
                r={3}
                fill="white"
                strokeWidth={2}
                cx={x(a)}
                cy={y(b)}
              />
            ))}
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
          {l.points.map(([a, b]) => "(" + a + ", " + b + ")").join(" · ")}
        </p>
      ))}
    </figure>
  );
}
const names: Record<Part, string> = {
  paper: "试卷",
  sheet: "答题卡",
  key: "分步答案",
  notes: "讲义",
  index: "公式与图表",
  review: "中文复盘",
  formula: "公式表",
};
const letter = (i: number) => String.fromCharCode(65 + i);
const levels = { foundation: "基础", standard: "进阶", stretch: "挑战" };

function Sources({ items, batch }: { items: Reference[]; batch: Batch }) {
  if (!items.length) return null;
  return (
    <div className="exam-refs">
      {items.map((r, i) => (
        <p key={i}>
          <b>
            {batch.sources[r.source - 1].title} · {unitName(r.unit, r.page)}
          </b>
          　“{r.excerpt}”
        </p>
      ))}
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
                  <span className="exam-long-label">Suggested </span>Time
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
    q.correct ? [{ number: i + 1, answer: letter(q.correct - 1) }] : [],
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
function DocumentPage({
  batch,
  part,
  book,
  reading,
  course,
}: {
  batch: Batch;
  part: Part;
  book: number;
  reading: Reading;
  course: string;
}) {
  const { questions, chapter, overview, formulae } = reading;
  const plan = batch.plan!,
    mock = batch.input.mode === "mock";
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
    chapter?.concepts.map((c) => c.heading) ??
    overview?.map((_, i) => plan.topics[i]);
  return (
    <>
      <div className={cover ? "exam-cover" : undefined}>
        <header>
          <small>
            UNNC Study　/　{mock ? "MOCK" : "STUDY"}{" "}
            {overview ? "INDEX" : String(book).padStart(2, "0")}
            　·　自主练习，非官方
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
        <>
          {chapter.concepts.map((c, i) => (
            <section key={i}>
              <h3 tabIndex={-1} id={"exam-heading-" + i}>
                {i + 1}　<Text>{c.heading}</Text>
              </h3>
              <p>
                <Text>{c.body}</Text>
              </p>
              {c.chart && <Figure chart={c.chart} />}
              <h4>例题</h4>
              <p>
                <Text>{c.example}</Text>
              </p>
              <h4>即时自测与解析</h4>
              <p>
                <Text>{c.check}</Text>
              </p>
              <Sources items={c.refs} batch={batch} />
            </section>
          ))}
          {chapter.gaps && (
            <p>
              <b>缺少依据　</b>
              <Text>{chapter.gaps}</Text>
            </p>
          )}
          {plan.unknown && (
            <p>
              <b>待核实　</b>
              <Text>{plan.unknown}</Text>
            </p>
          )}
          {plan.excluded && (
            <p>
              <b>不在范围内　</b>
              <Text>{plan.excluded}</Text>
            </p>
          )}
        </>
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
              <Figure chart={c.chart} />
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
        const estimate = review
          ? Math.round((10 * plan.minutes * total) / score(plan)) / 10
          : 0;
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
                  {q.options.length ? "Multiple choice" : "Written response"}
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
                {levels[section.level]} · 建议用时
                {estimate ? "约 " + estimate : "不足 0.1"} 分钟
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
                      <p>
                        <b>
                          参考答案{"　"}
                          {q.correct ? letter(q.correct - 1) + ". " : ""}
                        </b>
                        <Text>{p.answer}</Text>
                      </p>
                      {p.steps?.map((s, k) => (
                        <p className="exam-marked" key={k}>
                          <span>
                            <b>{k + 1}. </b>
                            <Text>{s.text}</Text>
                          </span>
                          <b>({s.marks})</b>
                        </p>
                      ))}
                    </>
                  )}
                  {(review || (key && !mock)) && p.review && (
                    <p>
                      <b>错因复盘　</b>
                      <Text>{p.review}</Text>
                    </p>
                  )}
                </div>
              );
            })}
            {key && !!q.eliminations?.length && (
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
                <b>解题策略　</b>
                <Text>{q.strategy}</Text>
              </p>
            )}
            {(key || review) && q.refs && (
              <Sources items={q.refs} batch={batch} />
            )}
          </section>
        );
      })}
      <footer>AI 生成 · 请结合原文核对推导、图形与评分建议。</footer>
    </>
  );
}
export function Reader({
  client,
  batch,
  course,
}: {
  client: Client;
  batch: Batch;
  course: string;
}) {
  const mock = batch.input.mode === "mock";
  const [book, choose] = useState(1);
  const first = mock ? "paper" : "notes";
  const [part, show] = useState<Part>(first);
  const [loaded, set] = useState<{ id: string; reading: Reading }>();
  const [error, fail] = useState("");
  const [refresh, retry] = useState(0);
  const [busy, wait] = useState(false);

  const id =
    batch.id +
    "." +
    book +
    "." +
    part +
    (part === "index" ? "." + batch.done : "");
  const reading = loaded?.id === id ? loaded.reading : null;
  useEffect(() => {
    let open = true;
    client
      .get({ id: batch.id, book, part })
      .then((r) => {
        if (open) set({ id, reading: r.reading });
      })
      .catch((e) => {
        if (open) fail(errorText(e));
      });
    return () => {
      open = false;
    };
  }, [batch.id, book, client, id, part, refresh]);
  const parts: Part[] = mock
    ? ["paper", "sheet", "key", "review", "formula"]
    : ["notes", "paper", "key", "index"];
  return (
    <div className="exam-reader">
      <div className="exam-row">
        <select
          aria-label="阅读目录"
          value={book}
          onChange={(e) => {
            choose(+e.target.value);
            show(first);
            fail("");
          }}
          disabled={busy}
        >
          {Array.from({ length: batch.done }, (_, i) => (
            <option key={i} value={i + 1}>
              {mock
                ? "模拟卷 " + (i + 1)
                : "第 " + (i + 1) + " 章 · " + batch.plan!.topics[i]}
            </option>
          ))}
        </select>
        <div className="exam-row">
          <Button
            type="button"
            variant="outline"
            disabled={!reading || busy}
            onClick={() => window.print()}
          >
            <Printer />
            打印
          </Button>
          <Button
            type="button"
            disabled={!reading || busy}
            onClick={async () => {
              if (!reading) return;
              wait(true);
              fail("");
              try {
                await (
                  await import("./pdf")
                ).downloadPdf({ batch, course, book, part, reading });
              } catch {
                fail("当前浏览器无法直接下载，请使用打印中的“另存为 PDF”。");
              } finally {
                wait(false);
              }
            }}
          >
            <Download />
            {busy ? "准备中…" : "下载 PDF"}
          </Button>
        </div>
      </div>
      <SegmentedControl
        label="阅读内容"
        value={part}
        options={parts.map((p) => ({
          id: p,
          label: !mock && p === "paper" ? "独立练习" : names[p],
          disabled: busy,
        }))}
        onValueChange={(p: Part) => {
          show(p);
          fail("");
        }}
      />
      {error && (
        <p role="alert">
          {error}
          {!reading && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                fail("");
                retry((n) => n + 1);
              }}
            >
              重试读取
            </Button>
          )}
        </p>
      )}
      {reading ? (
        <article className="exam-document" key={id}>
          <DocumentPage {...{ reading, part, book, batch, course }} />
        </article>
      ) : !error ? (
        <p role="status">正在读取…</p>
      ) : null}
    </div>
  );
}
