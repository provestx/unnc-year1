import { useState } from "react";
import { Button } from "@/components/ui/button";
import { FileTypeEmblem } from "@/components/ui/studio";
import type { OwnedMaterial } from "../../lib/materials/display";
import type { Client } from "./client";
import { PageChoice, type Coverage, type SetPageTotal } from "./PageChoice";
import { pageIssue, type Source, type Draft } from "./drafts";

const roles = { mock: "参考模考题", course: "课程资料", syllabus: "考纲" };
const goals = {
  quick: "15 分钟快练",
  reference: "按参考卷组卷",
  custom: "自定义",
};
const title = (m: OwnedMaterial) => m.displayName ?? m.filename;

export function Selection({
  client,
  input,
  files,
  provider,
  search,
  filter,
  totals,
  setPageTotal,
  coverage,
  scan,
  change,
  choosePages,
  preview,
  onCourses,
  onPractice,
  analyze,
  disabled,
  reuse,
}: {
  client: Client;
  input: Draft;
  files: OwnedMaterial[];
  provider: string;
  search: string;
  filter: (text: string) => void;
  totals: Record<string, number | undefined>;
  setPageTotal: SetPageTotal;
  coverage: Record<string, Coverage | undefined>;
  scan: (indexes: number[]) => void;
  change: (next: Draft) => void;
  choosePages: (s: Source, total?: number) => void;
  preview: (button: HTMLButtonElement, id: string) => void;
  onCourses: () => void;
  onPractice?: (mid: string) => void;
  analyze: () => void;
  disabled: boolean;
  reuse?: () => void;
}) {
  const { sources: selected, mode, goal } = input;
  const required = mode === "mock" ? "mock" : "course";
  const matches = (m: OwnedMaterial) =>
    title(m).toLowerCase().includes(search.trim().toLowerCase());
  const visible = files.filter(matches);
  const outside = selected.filter(
    (s) => !visible.some((m) => m.materialVersionId === s.versionId),
  ).length;
  const [undo, restore] = useState<Source[]>();
  const unread = (id: string) => {
    const status = coverage[id];
    return totals[id] &&
      status &&
      files.some(
        (m) => m.materialVersionId === id && /\.pdf$/i.test(m.filename),
      )
      ? status.total - status.checked
      : 0;
  };
  const toScan = selected.flatMap((s, i) =>
    unread(s.versionId) && !s.readableOnly ? [i] : [],
  );
  const warnings = selected.map((s) => pageIssue(s, totals[s.versionId]));
  const invalid = warnings.findIndex(Boolean);
  const unknown = selected.some((s) => !(s.to ?? totals[s.versionId]));
  const pending = selected.some(
    (s) =>
      totals[s.versionId] === undefined &&
      (s.from !== undefined || s.to !== undefined),
  );
  const pages = selected.reduce(
    (n, s) => n + (s.to ?? totals[s.versionId] ?? 0) - (s.from ?? 1) + 1,
    0,
  );
  const reason = !selected.some((s) => s.role === required)
    ? "至少选一份" + roles[required]
    : invalid >= 0
      ? "请调整第 " + (invalid + 1) + " 份已选资料的页码"
      : pending
        ? "正在核对页码…"
        : "";
  const practiceMaterial =
    mode === "mock" &&
    !selected.some((s) => s.role === "mock") &&
    selected
      .filter((s) => s.role === "course")
      .map((s) =>
        files.find(
          (m) =>
            m.materialVersionId === s.versionId &&
            m.sourceReady === "questions",
        ),
      )
      .find(Boolean);
  const summary =
    "已选 " +
    selected.length +
    " / 12 份" +
    (selected.length && invalid < 0 && !unknown ? " · " + pages + " 页" : "");
  function edit(sources: Source[]) {
    restore(undefined);
    change({ ...input, sources });
  }
  function update(id: string, patch: Partial<Source>) {
    edit(
      selected.map((s) =>
        s.versionId === id ? { ...s, readableOnly: undefined, ...patch } : s,
      ),
    );
  }
  function go(id: string) {
    filter("");
    requestAnimationFrame(() => {
      const el =
        document.getElementById("exam-range-" + id) ??
        document.getElementById("exam-role-" + id);
      el?.focus({ preventScroll: true });
      el?.scrollIntoView({ block: "center" });
    });
  }
  function showSelected() {
    const list = document.getElementById("exam-chosen");
    list?.focus({ preventScroll: true });
    list?.scrollIntoView({ block: "center" });
  }
  return (
    <section className="exam-picker" aria-label="选择考试资料">
      <div className="exam-sources">
        <h2>{mode === "mock" ? "选择参考模考题" : "选择课程资料"}</h2>
        <p>
          {mode === "mock"
            ? "至少选一份样题作参考，题型和分值可调整。"
            : "至少选一份课程资料，每个选中的主题生成一章。"}
          可另选考纲限定范围。
        </p>
        {files.length > 4 && (
          <input
            type="search"
            placeholder="按文件名筛选"
            aria-label="搜索本课程资料"
            value={search}
            onChange={(e) => filter(e.target.value)}
          />
        )}
        <div className="exam-row exam-tally">
          <small role="status" aria-atomic="true">
            {summary}
            {!!outside && <strong> · 筛选外 {outside} 份</strong>}
          </small>
          <Button
            type="button"
            variant="ghost"
            disabled={!selected.length}
            onClick={showSelected}
          >
            查看已选
          </Button>
        </div>
        <div className="exam-scroll">
          {files.map((m) => {
            const id = m.materialVersionId,
              s = selected.find((x) => x.versionId === id);
            // Keep a selected row mounted through filtering, including its
            // coverage read and inline validation.
            if (!s && !matches(m)) return null;
            const total = totals[id];
            const warning = s && pageIssue(s, total);
            const errorId = "exam-pages-error-" + id;
            return (
              <div key={id} className="exam-item" hidden={!matches(m)}>
                <div className="exam-row">
                  <label className="exam-check">
                    <input
                      type="checkbox"
                      checked={!!s}
                      disabled={!s && selected.length >= 12}
                      onChange={(e) =>
                        edit(
                          e.target.checked
                            ? [...selected, { versionId: id, role: required }]
                            : selected.filter((x) => x.versionId !== id),
                        )
                      }
                    />
                    <FileTypeEmblem filename={m.filename} size="sm" />
                    <span>{title(m)}</span>
                  </label>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={(e) => preview(e.currentTarget, id)}
                  >
                    预览
                  </Button>
                </div>
                {s && (
                  <div
                    className="exam-range"
                    role="group"
                    aria-label={title(m)}
                  >
                    <label>
                      资料用途
                      <select
                        id={"exam-role-" + id}
                        aria-label="资料用途"
                        value={s.role}
                        onChange={(e) =>
                          update(id, { role: e.target.value as Source["role"] })
                        }
                      >
                        {Object.entries(roles).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                      </select>
                    </label>
                    {!s.allPages &&
                      (["from", "to"] as const).map((k) => {
                        const start = k === "from";
                        const label = start ? "起始页" : "末页";
                        return (
                          <label key={k}>
                            {label}
                            <input
                              type="number"
                              inputMode="numeric"
                              id={start ? "exam-range-" + id : undefined}
                              aria-label={label}
                              aria-invalid={!!warning}
                              aria-describedby={warning ? errorId : undefined}
                              placeholder={start ? "首页" : "末页"}
                              min={1}
                              max={total || 2000}
                              value={s[k] ?? ""}
                              onChange={(e) =>
                                update(id, {
                                  [k]: e.target.validity.badInput
                                    ? 0
                                    : e.target.value === ""
                                      ? undefined
                                      : e.target.valueAsNumber,
                                })
                              }
                            />
                          </label>
                        );
                      })}
                    {!s.allPages && (
                      <small
                        id={errorId}
                        role={warning ? "alert" : undefined}
                        className={
                          warning ? "exam-field-error" : "exam-range-hint"
                        }
                      >
                        {warning || "留空使用已有文字"}
                      </small>
                    )}
                    <PageChoice
                      client={client}
                      courseId={input.courseId}
                      source={s}
                      total={total}
                      unread={unread(id)}
                      setPageTotal={setPageTotal}
                      choose={(n) => choosePages(s, n)}
                    />
                  </div>
                )}
              </div>
            );
          })}
          {!visible.length && (
            <p>
              {files.length
                ? "没有匹配的资料，筛选不会改变已选内容。"
                : "请先上传资料并保存到课程。"}
            </p>
          )}
        </div>
        <div className="exam-row">
          <Button type="button" variant="ghost" onClick={onCourses}>
            {files.length ? "前往课程与资料" : "去上传资料"}
          </Button>
          {undo ? (
            <Button type="button" variant="outline" onClick={() => edit(undo)}>
              撤销清空
            </Button>
          ) : (
            !!selected.length && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  restore(selected);
                  change({ ...input, sources: [] });
                }}
              >
                清空已选
              </Button>
            )
          )}
        </div>
      </div>
      <div className="exam-next">
        <div className="exam-chosen" id="exam-chosen" tabIndex={-1}>
          {!!selected.length && <h3>将用于分析的资料</h3>}
          {selected.map((s, i) => {
            const file = files.find((m) => m.materialVersionId === s.versionId);
            const end = s.to ?? totals[s.versionId];
            const id = s.versionId;
            const name = file ? title(file) : "资料已变更";
            return (
              <div key={id} className="exam-row">
                <button
                  type="button"
                  className="exam-chosen-name"
                  onClick={() => go(id)}
                >
                  {name}
                  <small>
                    {roles[s.role]} ·{" "}
                    {warnings[i] ||
                      "第 " +
                        (s.from ?? 1) +
                        " 至 " +
                        (end || "末") +
                        " 页" +
                        (s.allPages
                          ? " · 全选"
                          : s.from || s.to
                            ? ""
                            : " · 已有文字")}
                  </small>
                </button>
                <Button
                  type="button"
                  variant="ghost"
                  aria-label={"预览已选资料 " + (i + 1)}
                  onClick={(e) => preview(e.currentTarget, id)}
                >
                  预览
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  aria-label={"移除 " + name}
                  onClick={() => edit(selected.filter((x) => x !== s))}
                >
                  移除
                </Button>
              </div>
            );
          })}
        </div>
        {mode === "mock" && (
          <fieldset className="exam-goals">
            <legend>这次想怎么练？</legend>
            <div className="exam-presets">
              {(Object.keys(goals) as Draft["goal"][]).map((k) => (
                <button
                  type="button"
                  key={k}
                  aria-pressed={goal === k}
                  onClick={() => change({ ...input, goal: k })}
                >
                  {goals[k]}
                </button>
              ))}
            </div>
            <p>
              {goal === "quick"
                ? "仅单选 · 2 题 × 2 分 · 15 分钟，可在下一步调整。"
                : goal === "reference"
                  ? "参考样题估算题量、分值与时长，确认后再生成。"
                  : "分析后可编辑题型、分问、难度、语言和套数。"}
            </p>
          </fieldset>
        )}
        {practiceMaterial && onPractice && (
          <div className="exam-recall-alternative">
            <p>
              没有参考卷？可以先练这份资料里的题。
              <strong>{title(practiceMaterial)}</strong>
            </p>
            <Button
              type="button"
              variant="outline"
              disabled={disabled}
              onClick={() => onPractice(practiceMaterial.materialVersionId)}
            >
              用现有题练习
            </Button>
          </div>
        )}
        <small>
          试卷和讲义的选材按课程分开暂存。分析会把所选页的正文交给 {provider}
          ，长资料可能只取节选。
        </small>
        {!!toScan.length && (
          <small>
            OCR
            仅识别所选范围内尚未处理的页面。页码留空时识别整份资料。识别完成后将自动交给
            AI 分析。
          </small>
        )}
        <div className="exam-actions">
          <small role="status">
            {reason ||
              (reuse
                ? "可沿用上次的分析。重新分析会再次向 AI 发送资料。"
                : "确认" +
                  (mode === "mock" ? "考点和题型" : "章节") +
                  "后再生成。")}
          </small>
          {reuse && (
            <Button
              type="button"
              disabled={disabled || !!reason}
              onClick={reuse}
            >
              沿用上次分析
            </Button>
          )}
          <Button
            type="button"
            variant={reuse || toScan.length ? "outline" : "default"}
            disabled={disabled || !!reason}
            onClick={analyze}
          >
            {reuse ? "重新分析资料" : "分析所选资料"}
          </Button>
          {!!toScan.length && (
            <Button
              type="button"
              variant={reuse ? "outline" : "default"}
              disabled={disabled || !!reason}
              onClick={() => scan(toScan)}
            >
              识别并分析资料
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
