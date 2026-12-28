"use client";

import { Check, ChevronDown, RefreshCw, Search, Trash2 } from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { z } from "zod";
import { adminBodySchema, CONTRACT_VERSION } from "../../lib/stage2-contracts";
import "./body-view.css";

export type AdminBodyInput = z.infer<typeof adminBodySchema>;
export type AdminBodyTarget = { accountId: string; username: string };
export type AdminBodyResource = {
  kind: AdminBodyInput["kind"];
  resourceId: string;
  page: number | null;
  label: string;
};
export type AdminBodyDirectory = {
  lookup: (username: string) => Promise<AdminBodyTarget | null>;
  list: (
    accountId: string,
    cursor?: string,
  ) => Promise<{ resources: AdminBodyResource[]; nextCursor: string | null }>;
};
export type AdminBodyViewProps = {
  readBody: (input: AdminBodyInput) => Promise<Response>;
  // UI affordance only. The injected transport must use the guarded audit API.
  enabled?: boolean;
  // Change on account or grant revision changes, even if enabled stays true.
  accessKey?: string;
  directory?: AdminBodyDirectory;
  suggestedUsername?: string;
};

const failureMessage = "读取未完成，请检查目标与权限后重新确认。";
const kinds: ReadonlyArray<[AdminBodyInput["kind"], string]> = [
  ["task_body", "待办正文"],
  ["material_original", "课件原件"],
  ["practice_body", "练习正文"],
];
const purposes: ReadonlyArray<[AdminBodyInput["purpose"], string]> = [
  ["support", "用户支持"],
  ["moderation", "内容管理"],
  ["integrity_review", "完整性核查"],
];
type Selection = {
  kind: string;
  resourceId: string;
  page: string;
  purpose: string;
};
type Body =
  { kind: "text"; value: string } | { kind: "pdf" | "image"; url: string };

function selectedInput(selection: Selection): AdminBodyInput | null {
  const parsed = adminBodySchema.safeParse({
    contractVersion: CONTRACT_VERSION,
    kind: selection.kind,
    resourceId: selection.resourceId.trim(),
    page: null,
    purpose: selection.purpose,
  });
  return parsed.success ? parsed.data : null;
}

// A changed permission context or transport replaces the entire memory scope.
// No request is made by render, effects, mounting, or prop changes.
export function AdminBodyView({
  readBody,
  enabled = false,
  accessKey = "",
  directory,
  suggestedUsername,
}: AdminBodyViewProps) {
  const [transport, setTransport] = useState({
    readBody,
    directory,
    generation: 0,
  });
  const transportChanged =
    transport.readBody !== readBody || transport.directory !== directory;
  const generation = transport.generation + (transportChanged ? 1 : 0);
  if (transportChanged) setTransport({ readBody, directory, generation });
  return (
    <AdminBodyPanel
      key={JSON.stringify([enabled, accessKey, generation])}
      readBody={readBody}
      enabled={enabled}
      directory={directory}
      suggestedUsername={suggestedUsername}
    />
  );
}

function AdminBodyPanel({
  readBody,
  enabled,
  directory,
  suggestedUsername,
}: {
  readBody: AdminBodyViewProps["readBody"];
  enabled: boolean;
  directory?: AdminBodyDirectory;
  suggestedUsername?: string;
}) {
  const [username, setUsername] = useState("");
  const [target, setTarget] = useState<AdminBodyTarget | null>(null);
  const [resources, setResources] = useState<AdminBodyResource[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [directoryBusy, setDirectoryBusy] = useState(false);
  const [directoryMessage, setDirectoryMessage] = useState("");
  const directoryGeneration = useRef(0);
  const [selection, setSelection] = useState<Selection>({
    kind: "",
    resourceId: "",
    page: "",
    purpose: "",
  });
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [body, setBody] = useState<Body | null>(null);
  const [message, setMessage] = useState("");
  const requestGeneration = useRef(0);
  const requestActive = useRef(false);
  const blobUrl = useRef<string | null>(null);
  const selectedResource = resources.find(
    (resource) =>
      resource.kind === selection.kind &&
      resource.resourceId === selection.resourceId &&
      String(resource.page ?? "") === selection.page,
  );
  const parsedInput = selectedInput(selection);
  const input = directory
    ? target && selectedResource && parsedInput && !directoryBusy
      ? { ...parsedInput, expectedOwnerId: target.accountId }
      : null
    : parsedInput;
  const id = useId();

  const discard = () => {
    requestGeneration.current += 1;
    requestActive.current = false;
    if (blobUrl.current) URL.revokeObjectURL(blobUrl.current);
    blobUrl.current = null;
  };

  useLayoutEffect(() => {
    return () => {
      requestGeneration.current += 1;
      directoryGeneration.current += 1;
      requestActive.current = false;
      if (blobUrl.current) URL.revokeObjectURL(blobUrl.current);
      blobUrl.current = null;
    };
  }, []);

  const clear = () => {
    discard();
    setBody(null);
    setMessage("");
    setBusy(false);
    setConfirmed(false);
  };
  const change = (field: keyof Selection, value: string) => {
    clear();
    setSelection((previous) => ({
      ...previous,
      [field]: value,
      ...(field === "kind"
        ? { page: "", ...(directory ? { resourceId: "" } : {}) }
        : {}),
    }));
  };
  const resetTarget = (sameUser = false) => {
    directoryGeneration.current += 1;
    clear();
    setTarget(null);
    setResources([]);
    setNextCursor(null);
    setSelection((prev) => ({
      kind: "",
      resourceId: "",
      page: "",
      purpose: sameUser ? prev.purpose : "",
    }));
    setDirectoryMessage("");
    setDirectoryBusy(false);
  };
  const loadResources = async (
    selected: AdminBodyTarget,
    generation: number,
    cursor?: string,
  ) => {
    if (!directory) return;
    const result = await directory.list(selected.accountId, cursor);
    if (directoryGeneration.current !== generation) return;
    setResources((previous) => {
      const all = cursor
        ? [...previous, ...result.resources]
        : result.resources;
      return all.filter(
        (resource, index) =>
          all.findIndex(
            (other) =>
              other.kind === resource.kind &&
              other.resourceId === resource.resourceId &&
              other.page === resource.page,
          ) === index,
      );
    });
    setNextCursor(result.nextCursor);
    setDirectoryMessage(
      result.resources.length
        ? "资源目录已核对。请选择具体资源。"
        : result.nextCursor
          ? "本批暂无可读资源，可继续加载更多资源。"
          : cursor
            ? "资源目录已核对，已加载全部资源。"
            : "该账号暂无当前读取接口支持的可读资料。仅列出可核对归属的资源。",
    );
  };
  const lookup = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (
      !enabled ||
      !directory ||
      directoryBusy ||
      !/^[A-Za-z0-9_]{1,32}$/.test(username)
    )
      return;
    resetTarget(true);
    const generation = directoryGeneration.current;
    setDirectoryBusy(true);
    try {
      const selected = await directory.lookup(username);
      if (generation !== directoryGeneration.current) return;
      setTarget(selected);
      if (!selected) {
        setDirectoryMessage("没有匹配的可读账号，请核对完整用户名。");
        return;
      }
      await loadResources(selected, generation);
    } catch {
      if (generation === directoryGeneration.current)
        setDirectoryMessage("账号或资源查询未完成，请重新查询。正文未读取。");
    } finally {
      if (generation === directoryGeneration.current) setDirectoryBusy(false);
    }
  };
  const moreResources = async () => {
    if (!enabled || !directory || !target || directoryBusy) return;
    clear();
    const generation = ++directoryGeneration.current;
    setDirectoryBusy(true);
    try {
      await loadResources(target, generation, nextCursor ?? undefined);
    } catch {
      if (generation === directoryGeneration.current)
        setDirectoryMessage("资源查询未完成，可以重试；正文未读取。");
    } finally {
      if (generation === directoryGeneration.current) setDirectoryBusy(false);
    }
  };
  const chooseResource = (value: string) => {
    clear();
    const resource = resources.find(
      (item) =>
        JSON.stringify([item.kind, item.resourceId, item.page]) === value,
    );
    setSelection((previous) => ({
      ...previous,
      kind: resource?.kind ?? "",
      resourceId: resource?.resourceId ?? "",
      page: String(resource?.page ?? ""),
    }));
  };
  const readyReason = directoryBusy
    ? "正在核对账号与资源，请稍候。"
    : directory && !target
      ? "请先用完整用户名查询并核对账号。"
      : !selection.kind
        ? directory
          ? "请选择具体资源。"
          : "请选择正文类型。"
        : !selection.resourceId
          ? "请选择具体资源。"
          : !selection.purpose
            ? "请选择读取用途。"
            : !input
              ? "目标信息不完整，请重新选择资源。"
              : busy
                ? "正在读取，本次完成后需重新确认。"
                : directory
                  ? "请核对账号、资源和用途。本次读取会留下审计记录。"
                  : !confirmed
                    ? "目标与用途已就绪，请勾选确认后读取。"
                    : "已确认，可以读取一次。";
  const imageFailed = (url: string) => {
    if (blobUrl.current !== url) return;
    clear();
    setMessage(failureMessage);
  };

  const read = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (
      !enabled ||
      requestActive.current ||
      (!directory && !confirmed) ||
      !input
    )
      return;
    discard();
    const generation = requestGeneration.current;
    requestActive.current = true;
    setBody(null);
    setMessage("");
    setConfirmed(false);
    setBusy(true);
    let decodingUrl: string | null = null;
    try {
      const response = await readBody(input);
      if (generation !== requestGeneration.current || !response.ok) {
        // Never read an error payload or a response for a discarded selection.
        await response.body?.cancel().catch(() => undefined);
        if (generation !== requestGeneration.current) return;
        throw new Error();
      }
      const mediaType = (response.headers.get("Content-Type") || "")
        .split(";", 1)[0]
        .trim()
        .toLowerCase();
      if (mediaType === "application/pdf") {
        const blob = await response.blob();
        if (generation !== requestGeneration.current) return;
        const url = URL.createObjectURL(blob);
        blobUrl.current = url;
        setBody({ kind: "pdf", url });
      } else if (
        input.kind === "material_original" &&
        (mediaType === "image/png" || mediaType === "image/jpeg")
      ) {
        const blob = await response.blob();
        if (generation !== requestGeneration.current) return;
        const prefix = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
        if (generation !== requestGeneration.current) return;
        const signature =
          mediaType === "image/png"
            ? [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
            : [0xff, 0xd8, 0xff];
        if (!signature.every((byte, index) => prefix[index] === byte))
          throw new Error();
        const url = URL.createObjectURL(blob);
        decodingUrl = url;
        blobUrl.current = url;
        const image = new Image();
        image.src = url;
        await image.decode();
        if (generation !== requestGeneration.current) return;
        setBody({ kind: "image", url });
      } else if (
        mediaType.startsWith("text/") ||
        mediaType === "application/json" ||
        mediaType.endsWith("+json")
      ) {
        const text = await response.text();
        if (generation !== requestGeneration.current) return;
        const value =
          mediaType === "application/json" || mediaType.endsWith("+json")
            ? JSON.stringify(JSON.parse(text), null, 2)
            : text;
        setBody({ kind: "text", value });
      } else {
        await response.body?.cancel().catch(() => undefined);
        throw new Error();
      }
    } catch {
      if (decodingUrl && blobUrl.current === decodingUrl) {
        URL.revokeObjectURL(decodingUrl);
        blobUrl.current = null;
      }
      if (generation !== requestGeneration.current) return;
      setBody(null);
      setMessage(failureMessage);
    } finally {
      if (generation === requestGeneration.current) {
        requestActive.current = false;
        setBusy(false);
      }
    }
  };

  return (
    <section className="admin-body-view" aria-label="管理正文读取">
      <h2>管理正文读取</h2>
      <p id={id + "-disclosure"} className="admin-body-disclosure">
        读取会记录账号、目标及用途。请选择具体目标和用途，确认后仅读取一次。
      </p>
      {!enabled && <p role="status">当前未开放管理正文读取。</p>}
      {directory && (
        <form
          onSubmit={lookup}
          className="admin-body-lookup"
          aria-label="正文账号查询"
        >
          <div className="admin-body-field">
            <label htmlFor={id + "-username"}>完整用户名（正文读取）</label>
            <input
              id={id + "-username"}
              value={username}
              maxLength={32}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              disabled={!enabled}
              placeholder="输入完整用户名"
              onChange={(event) => {
                resetTarget();
                setUsername(event.target.value);
              }}
            />
            {suggestedUsername && suggestedUsername !== username && (
              <button
                type="button"
                disabled={!enabled || directoryBusy}
                onClick={() => {
                  resetTarget();
                  setUsername(suggestedUsername);
                }}
              >
                使用已查询账号 {suggestedUsername}
              </button>
            )}
          </div>
          <button
            type="submit"
            disabled={
              !enabled ||
              directoryBusy ||
              !/^[A-Za-z0-9_]{1,32}$/.test(username)
            }
          >
            <ControlIcon icon={Search} />
            {directoryBusy ? "正在核对…" : "查询用户与资源"}
          </button>
        </form>
      )}
      {directory && target && (
        <p className="admin-body-target">
          已核对读取账号：<strong>{target.username}</strong>
        </p>
      )}
      {directoryMessage && <p role="status">{directoryMessage}</p>}
      {directory && target && (
        <button
          type="button"
          disabled={!enabled || directoryBusy}
          onClick={() => void moreResources()}
        >
          <ControlIcon icon={nextCursor ? ChevronDown : RefreshCw} />
          {nextCursor ? "加载更多资源" : "重新核对资源"}
        </button>
      )}
      <form onSubmit={read} aria-describedby={id + "-disclosure"}>
        <fieldset disabled={!enabled}>
          <legend>读取目标</legend>
          {!directory && (
            <div className="admin-body-field">
              <label htmlFor={id + "-kind"}>正文类型</label>
              <select
                id={id + "-kind"}
                value={selection.kind}
                onChange={(event) => change("kind", event.target.value)}
                disabled={Boolean(
                  directory && (!target || directoryBusy || !resources.length),
                )}
                required
              >
                <option value="">请选择正文类型</option>
                {kinds
                  .filter(
                    ([kind]) =>
                      !directory ||
                      resources.some((resource) => resource.kind === kind),
                  )
                  .map(([kind, label]) => (
                    <option key={kind} value={kind}>
                      {label}
                    </option>
                  ))}
              </select>
            </div>
          )}
          {directory ? (
            <div className="admin-body-field">
              <label htmlFor={id + "-resource"}>可读取资源</label>
              <select
                id={id + "-resource"}
                required
                disabled={!target || directoryBusy || !resources.length}
                value={
                  selectedResource
                    ? JSON.stringify([
                        selectedResource.kind,
                        selectedResource.resourceId,
                        selectedResource.page,
                      ])
                    : ""
                }
                onChange={(event) => chooseResource(event.target.value)}
              >
                <option value="">请选择具体资源</option>
                {kinds.map(
                  ([kind, label]) =>
                    resources.some((r) => r.kind === kind) && (
                      <optgroup key={kind} label={label}>
                        {resources
                          .filter((resource) => resource.kind === kind)
                          .map((resource) => {
                            const key = JSON.stringify([
                              resource.kind,
                              resource.resourceId,
                              resource.page,
                            ]);
                            return (
                              <option key={key} value={key}>
                                {resource.label}
                                {resource.page === null
                                  ? ""
                                  : ` · 第 ${resource.page} 页`}
                              </option>
                            );
                          })}
                      </optgroup>
                    ),
                )}
              </select>
              <p className="admin-body-hint">
                仅列出该账号当前可读的资料。读取正文前仍须确认用途并记录审计。
              </p>
            </div>
          ) : (
            <div className="admin-body-field">
              <label htmlFor={id + "-resource"}>资源 ID（UUID）</label>
              <input
                id={id + "-resource"}
                value={selection.resourceId}
                onChange={(event) => change("resourceId", event.target.value)}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="输入具体资源的 UUID"
                maxLength={36}
                required
              />
            </div>
          )}
          <div className="admin-body-field">
            <label htmlFor={id + "-purpose"}>读取用途</label>
            <select
              id={id + "-purpose"}
              value={selection.purpose}
              onChange={(event) => change("purpose", event.target.value)}

              required
            >
              <option value="">请选择读取用途</option>
              {purposes.map(([purpose, label]) => (
                <option key={purpose} value={purpose}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <p id={id + "-ready"} role="status" className="admin-body-hint">
            {enabled ? readyReason : "当前没有正文读取权限。"}
          </p>
          {!directory && (
            <label
              className="admin-body-confirmation"
              htmlFor={id + "-confirm"}
            >
              <input
                id={id + "-confirm"}
                type="checkbox"
                checked={confirmed}
                onChange={(event) => setConfirmed(event.target.checked)}
                disabled={busy || !input}
                aria-describedby={id + "-ready"}
                required
              />
              我已确认目标与用途，同意记录此次读取
            </label>
          )}
          <button
            type="submit"
            disabled={busy || (!directory && !confirmed) || !input}
          >
            <ControlIcon icon={Check} />
            {busy
              ? "正在读取…"
              : directory
                ? "确认并审计读取"
                : "确认并读取一次"}
          </button>
        </fieldset>
      </form>
      {busy && <p role="status">正在读取所选目标。</p>}
      {message && <p role="alert">{message}</p>}
      {body && (
        <div className="admin-body-result" aria-label="本次读取正文">
          {body.kind === "text" ? (
            <pre>{body.value}</pre>
          ) : body.kind === "image" ? (
            <>
              <p>图片仅暂存在本页内存。</p>
              {/* Only decoded PNG/JPEG originals enter this audited Blob preview. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={body.url}
                alt="本次审计读取的图片原件"
                onError={() => imageFailed(body.url)}
              />
            </>
          ) : (
            <>
              <p>PDF 仅暂存在本页内存。</p>
              <a href={body.url} download="audited-body.pdf">
                下载本次读取的 PDF
              </a>
            </>
          )}
          <button type="button" onClick={clear}>
            <ControlIcon icon={Trash2} />
            清空本次正文
          </button>
        </div>
      )}
    </section>
  );
}
