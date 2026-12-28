import {
  createContext,
  useContext,
  useId,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import { StudyText as Text } from "@/components/StudyText";
import type {
  Batch,
  Chapter,
  Chart,
  Reference,
} from "../../lib/exams/contract";
import { unitName } from "./client";
import { chapterDisplay, studyGuide } from "./notes-display";

const RevealContext = createContext<{
  all: boolean;
  exceptions: Set<string>;
  toggle: (id: string) => void;
} | null>(null);
function Reveal({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const { all, exceptions, toggle } = useContext(RevealContext)!;
  const open = all !== exceptions.has(id);
  // Collapse only on screen so printing a closed chapter includes every answer.
  return (
    <>
      <button
        className="notes-reveal"
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => toggle(id)}
      >
        {label}
        <span aria-hidden="true">{open ? "−" : "+"}</span>
      </button>
      <div className="notes-detail" id={id}>
        {children}
      </div>
    </>
  );
}

function Answer({
  label,
  item,
}: {
  label: string;
  item: { answer: string; reason: string };
}) {
  return (
    <div className="notes-answer">
      <Reveal label={label}>
        <p>
          <strong>
            <Text>{item.answer}</Text>
          </strong>
        </p>
        {item.reason && item.reason !== item.answer && (
          <p>
            <Text>{item.reason}</Text>
          </p>
        )}
      </Reveal>
    </div>
  );
}

export function NotesReader({
  batch,
  chapter,
  excluded,
  Figure,
  openSource,
}: {
  batch: Batch;
  chapter: Chapter;
  excluded: string;
  Figure: ComponentType<{ chart: Chart }>;
  openSource: (button: HTMLButtonElement, id: string, page: number) => void;
}) {
  const { english, units, formulas, checks } = studyGuide(batch, chapter);
  const { references, warnings } = chapterDisplay(batch, chapter);
  const text = (zh: string, en: string) => (english ? en : zh);
  const unitFormulas = new Set(units.map((unit) => unit.formula));
  const moreFormulas = formulas.filter((f) => !unitFormulas.has(f.detail));
  const cited = chapter.concepts.flatMap((c) => c.refs);

  const [all, expand] = useState(false);
  const [exceptions, override] = useState(new Set<string>());
  function toggle(id: string) {
    override((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function sourceLink(ref: Reference) {
    const id = batch.input.sources[ref.source - 1]?.versionId;
    const label = unitName(ref.unit, ref.page);
    return id ? (
      <button
        type="button"
        className="notes-open-source"
        onClick={(e) => openSource(e.currentTarget, id, ref.page)}
      >
        {label}
      </button>
    ) : (
      label
    );
  }
  function formulaBlock(detail: string, name: string, refs: Reference[]) {
    return (
      <div className="notes-formula">
        <b>
          <Text>{name}</Text>
        </b>
        <Text>{detail}</Text>
        {refs.map((r, j) => (
          <div className="exam-refs notes-source" key={j}>
            <span>
              {text("资料", "Source")} {r.source}
              {!cited.some((c) => c.source === r.source) &&
                " · " + batch.sources[r.source - 1].title}
              {" · "}
              {sourceLink(r)}
            </span>
            <Reveal label={text("原文", "Excerpt")}>“{r.excerpt}”</Reveal>
          </div>
        ))}
      </div>
    );
  }

  return (
    <RevealContext.Provider value={{ all, exceptions, toggle }}>
      <div className="notes-reader">
        <div className="exam-row">
          <h3>{text("本章复习要点", "Chapter essentials")}</h3>
          <button
            className="notes-open-source print:hidden"
            type="button"
            onClick={() => {
              expand(!all);
              override(new Set());
            }}
          >
            {all
              ? text("收起全部", "Collapse all")
              : text("展开全部答案与原文", "Show all answers and excerpts")}
          </button>
        </div>
        <nav className="exam-outline" aria-label="章节导航">
          {units.map((unit, i) => (
            <a key={i} href={"#exam-heading-" + i}>
              <b>{String(i + 1).padStart(2, "0")}</b>
              <span>
                <strong>
                  <Text>{unit.heading}</Text>
                </strong>
                {unit.focus !== unit.heading && (
                  <span className="notes-focus">
                    <Text>{unit.focus}</Text>
                  </span>
                )}
              </span>
            </a>
          ))}
        </nav>
        {units.map((unit, i) => {
          const formula = formulas.find((f) => f.detail === unit.formula);
          // A formula may cite another page even if the expression is repeated.
          const extraRefs =
            formula?.refs.filter(
              (r) =>
                !chapter.concepts[i].refs.some(
                  (c) =>
                    c.source === r.source &&
                    c.page === r.page &&
                    c.unit === r.unit &&
                    c.excerpt === r.excerpt,
                ),
            ) ?? [];
          return (
            <section key={i}>
              <h3 tabIndex={-1} id={"exam-heading-" + i}>
                {i + 1}　<Text>{unit.heading}</Text>
              </h3>
              {!!unit.terms?.length && (
                <p className="notes-terms">
                  <b>{text("关键词", "Key terms")}</b>　
                  <Text>{unit.terms.join(" · ")}</Text>
                </p>
              )}
              {unit.condition && (
                <p>
                  <b>{text("适用条件", "When to use it")}</b>　
                  <Text>{unit.condition}</Text>
                </p>
              )}
              {unit.body && unit.body !== unit.focus && (
                <p>
                  <Text>{unit.body}</Text>
                </p>
              )}
              {unit.formula &&
                formulaBlock(
                  unit.formula,
                  formula?.name || text("公式", "Formula"),
                  extraRefs,
                )}
              {unit.chart && <Figure chart={unit.chart} />}
              {!!unit.example.length && (
                <>
                  <h4>{text("例题", "Worked example")}</h4>
                  <ol className="notes-steps">
                    {unit.example.map((step, j) => (
                      <li key={j}>
                        <Text>{step}</Text>
                      </li>
                    ))}
                  </ol>
                </>
              )}
              {unit.transfer && (
                <>
                  <h4>{text("变式例题", "Example variation")}</h4>
                  <p>
                    <Text>{unit.transfer.prompt}</Text>
                  </p>
                  <Answer
                    label={text("变式解法", "Worked solution")}
                    item={unit.transfer}
                  />
                </>
              )}
              {unit.pitfall && (
                <p className="notes-pitfall">
                  <b>{text("易错点", "Common mistake")}</b>　
                  <Text>{unit.pitfall}</Text>
                </p>
              )}
              {references?.[i]?.map((r, j) => (
                <div className="exam-refs notes-source" key={j}>
                  <span>
                    {r.first ? (
                      <span id={r.id} tabIndex={-1}>
                        {r.label}
                      </span>
                    ) : (
                      <a href={"#" + r.id}>{r.label}</a>
                    )}{" "}
                    · {sourceLink(chapter.concepts[i].refs[j])}
                  </span>
                  <Reveal label={text("原文", "Excerpt")}>“{r.excerpt}”</Reveal>
                </div>
              ))}
            </section>
          );
        })}
        {!!moreFormulas.length && (
          <section>
            <h3>{text("常用公式", "Formula reference")}</h3>
            {moreFormulas.map((formula, i) => (
              <div key={i}>
                {formulaBlock(formula.detail, formula.name, formula.refs)}
              </div>
            ))}
          </section>
        )}
        {warnings.map(([label, value]) => (
          <p key={label}>
            <b>{label}　</b>
            <Text>{value}</Text>
          </p>
        ))}
        {excluded && (
          <p>
            <b>不在范围内　</b>
            <Text>{excluded}</Text>
          </p>
        )}
        <section>
          <h3>{text("即时自测", "Self-check")}</h3>
          <ol className="notes-questions">
            {checks.map((quiz, i) => (
              <li key={i}>
                <Text>{quiz.prompt}</Text>
                <Answer
                  label={text("第 " + (i + 1) + " 题答案", "Answer " + (i + 1))}
                  item={quiz}
                />
              </li>
            ))}
          </ol>
        </section>
      </div>
    </RevealContext.Provider>
  );
}
