import { useEffect, useRef, useState } from "react";
import { Download, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StudyText as Text } from "@/components/StudyText";
import { SegmentedControl } from "@/components/ui/studio";
import {
  score,
  type Batch,
  type Chart,
  type Part,
  type Reading,
} from "../../lib/exams/contract";
import { type Client, errorText, unitName } from "./client";
import { downloadPdf } from "./pdf";

function Figure({ chart }: { chart: Chart }) {
  const points = chart.lines.flatMap((l) => l.points);
  const xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1]);
  const x0 = Math.min(...xs),
    x1 = Math.max(...xs),
    y0 = Math.min(...ys),
    y1 = Math.max(...ys);
  const x = (v: number) => 56 + (340 * (v - x0)) / (x1 - x0);
  const y = (v: number) =>
    y0 === y1 ? 105 : 182 - (155 * (v - y0)) / (y1 - y0);
  return (
    <figure>
      <figcaption>
        <Text>{chart.title}</Text>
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
        <path d="M56 14 V182 H411" stroke="currentColor" fill="none" />
        <g fontSize="14" textAnchor="middle" fill="currentColor">
          {Array.from(new Set([x0, x1])).map((v) => (
            <text key={v} x={x(v)} y={205}>
              {v}
            </text>
          ))}
          {Array.from(new Set([y0, y1])).map((v) => (
            <text key={v} x={27} y={y(v) + 4}>
              {v}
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
  key: "答案与复盘",
  review: "中文复盘",
  formula: "公式表",
  notes: "讲义",
  index: "公式与图表",
};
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
  const { questions, chapter, overview } = reading;
  const plan = batch.plan!,
    mock = batch.input.mode === "mock";
  const sections = plan.sections.flatMap((s) =>
    Array.from({ length: s.count }, () => s),
  );
  const key = part === "key",
    sheet = part === "sheet";
  function refs(items: NonNullable<Reading["questions"][number]["refs"]>) {
    return (
      <div className="exam-refs">
        {items.map((r, i) => (
          <p key={i}>
            {batch.sources[r.source - 1].title} · {unitName(r.unit, r.page)}　“
            {r.excerpt}”
          </p>
        ))}
      </div>
    );
  }
  return (
    <>
      <header>
        <small>
          UNNCStudy　/　{mock ? "MOCK" : "STUDY"}{" "}
          {overview ? "INDEX" : String(book).padStart(2, "0")}
          　·　自主练习，非官方
        </small>
        <h2>
          {overview
            ? "术语、公式与图表"
            : mock
              ? course
              : plan.topics[book - 1]}
        </h2>
        <p>
          {overview
            ? "已完成 " + overview.length + " 章"
            : !mock && part === "paper"
              ? "独立练习"
              : names[part]}
          {" · "}
          {mock ? plan.minutes + " min　/　" + score(plan) + " marks" : course}
        </p>
      </header>
      {sheet && <p>Name ____________________　　 Date ______________</p>}
      {chapter && part === "notes" && (
        <>
          {chapter.concepts.map((c, i) => (
            <section key={i}>
              <h3>
                {i + 1}　<Text>{c.heading}</Text>
              </h3>
              <p>
                <Text>{c.body}</Text>
              </p>
              {c.chart && <Figure chart={c.chart} />}
              <p>
                <b>例题　</b>
                <Text>{c.example}</Text>
              </p>
              <p>
                <b>即时自测　</b>
                <Text>{c.check}</Text>
              </p>
              {refs(c.refs)}
            </section>
          ))}
          {chapter.gaps && (
            <p>
              <b>缺少依据　</b>
              <Text>{chapter.gaps}</Text>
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
      {overview?.map((entry, n) => (
        <div className="exam-index" key={n}>
          <h3>
            第 {n + 1} 章 · <Text>{plan.topics[n]}</Text>
          </h3>
          {entry.index.map((t, i) => (
            <section key={i}>
              <h4>
                {{ term: "术语", formula: "公式", tool: "工具" }[t.kind]}
                {" · "}
                <Text>{t.name}</Text>
              </h4>
              <p>
                <Text>{t.detail}</Text>
              </p>
              {refs(t.refs)}
            </section>
          ))}
          {entry.figures.map((c, i) => (
            <section key={i}>
              <Figure chart={c.chart} />
              {refs(c.refs)}
            </section>
          ))}
          {!entry.index.length && !entry.figures.length && (
            <p>本章没有可单列的公式、术语或图表。</p>
          )}
        </div>
      ))}
      {questions.map((q, i) => (
        <section key={i}>
          {sections[i] && sections[i] !== sections[i - 1] && (
            <h3>
              {sections[i].type}　·　{sections[i].count * sections[i].marks}{" "}
              marks
            </h3>
          )}
          <h4>
            Q{i + 1}　<Text>{q.stem}</Text>
          </h4>
          {q.chart && <Figure chart={q.chart} />}
          {sheet && !!q.options.length ? (
            <p>
              {q.options
                .map((_, j) => "○ " + String.fromCharCode(65 + j))
                .join("　　 ")}
            </p>
          ) : (
            q.options.map((o, j) => (
              <p key={j}>
                {String.fromCharCode(65 + j)}.　<Text>{o}</Text>
              </p>
            ))
          )}
          {q.parts.map((p, j) => (
            <div key={j}>
              <p className="exam-ask">
                <b>
                  {q.parts.length > 1
                    ? "(" + String.fromCharCode(97 + j) + ") "
                    : ""}
                </b>
                <Text>{p.ask}</Text>　[{p.marks}]
              </p>
              {sheet && !q.options.length && (
                <div className="exam-lines">
                  {Array.from(
                    { length: Math.min(16, Math.max(3, p.marks + 2)) },
                    (_, line) => (
                      <div key={line} />
                    ),
                  )}
                </div>
              )}
              {key && (
                <>
                  <p>
                    <b>
                      {q.correct
                        ? String.fromCharCode(q.correct + 64) + ". "
                        : "参考答案　"}
                    </b>
                    <Text>{p.answer}</Text>
                  </p>
                  {p.steps?.map((s, k) => (
                    <p key={k}>
                      <b>+{s.marks}　</b>
                      <Text>{s.text}</Text>
                    </p>
                  ))}
                  <p>
                    <b>错因复盘　</b>
                    <Text>{p.review}</Text>
                  </p>
                </>
              )}
            </div>
          ))}
          {key && q.refs && refs(q.refs)}
        </section>
      ))}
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
  const doc = useRef<HTMLElement>(null);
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
    ? ["paper", "sheet", "key"]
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
              wait(true);
              fail("");
              try {
                await downloadPdf(
                  doc.current!,
                  course +
                    "-" +
                    (part === "index" ? "总览" : book) +
                    "-" +
                    (!mock && part === "paper" ? "独立练习" : names[part]),
                );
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
        <article className="exam-document" ref={doc}>
          <DocumentPage {...{ reading, part, book, batch, course }} />
        </article>
      ) : !error ? (
        <p role="status">正在读取…</p>
      ) : null}
    </div>
  );
}
