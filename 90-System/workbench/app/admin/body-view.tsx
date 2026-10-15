"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { z } from "zod";
import { adminBodySchema, CONTRACT_VERSION } from "../../lib/stage2-contracts";
import "./body-view.css";

export type AdminBodyInput = z.infer<typeof adminBodySchema>;
export type AdminBodyViewProps = {
  readBody: (input: AdminBodyInput) => Promise<Response>;
  // UI affordance only. The injected transport must use the guarded audit API.
  enabled?: boolean;
  // Change on account or grant revision changes, even if enabled stays true.
  accessKey?: string;
};

const failureMessage = "读取未完成，请检查目标与权限后重新确认。";
const kinds: ReadonlyArray<[AdminBodyInput["kind"], string]> = [
  ["task_body", "待办正文"],
  ["material_original", "课件原件"],
  ["material_clean_page", "课件净化页"],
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
  const cleanPage = selection.kind === "material_clean_page";
  if (cleanPage && !/^\d+$/.test(selection.page)) return null;
  const parsed = adminBodySchema.safeParse({
    contractVersion: CONTRACT_VERSION,
    kind: selection.kind,
    resourceId: selection.resourceId.trim(),
    page: cleanPage ? Number(selection.page) : null,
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
}: AdminBodyViewProps) {
  const [transport, setTransport] = useState({ readBody, generation: 0 });
  const transportChanged = transport.readBody !== readBody;
  const generation = transport.generation + (transportChanged ? 1 : 0);
  if (transportChanged) setTransport({ readBody, generation });
  return (
    <AdminBodyPanel
      key={JSON.stringify([enabled, accessKey, generation])}
      readBody={readBody}
      enabled={enabled}
    />
  );
}

function AdminBodyPanel({
  readBody,
  enabled,
}: {
  readBody: AdminBodyViewProps["readBody"];
  enabled: boolean;
}) {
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
  const input = selectedInput(selection);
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
      ...(field === "kind" ? { page: "" } : {}),
    }));
  };
  const imageFailed = (url: string) => {
    if (blobUrl.current !== url) return;
    clear();
    setMessage(failureMessage);
  };

  const read = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!enabled || requestActive.current || !confirmed || !input) return;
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
        input.kind === "material_clean_page" &&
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
      <form onSubmit={read} aria-describedby={id + "-disclosure"}>
        <fieldset disabled={!enabled}>
          <legend>读取目标</legend>
          <div className="admin-body-field">
            <label htmlFor={id + "-kind"}>正文类型</label>
            <select
              id={id + "-kind"}
              value={selection.kind}
              onChange={(event) => change("kind", event.target.value)}
              required
            >
              <option value="">请选择正文类型</option>
              {kinds.map(([kind, label]) => (
                <option key={kind} value={kind}>
                  {label}
                </option>
              ))}
            </select>
          </div>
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
          {selection.kind === "material_clean_page" && (
            <div className="admin-body-field">
              <label htmlFor={id + "-page"}>页码（1–2000）</label>
              <input
                id={id + "-page"}
                type="number"
                min={1}
                max={2000}
                step={1}
                value={selection.page}
                onChange={(event) => change("page", event.target.value)}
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
          <label className="admin-body-confirmation">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
              disabled={busy || !input}
              required
            />
            我已确认目标与用途，同意记录此次读取
          </label>
          <button type="submit" disabled={busy || !confirmed || !input}>
            {busy ? "正在读取…" : "确认并读取一次"}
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
              {/* Only decoded PNG/JPEG clean pages enter this Blob preview. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={body.url}
                alt="本次审计读取的课件净化页"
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
            清空本次正文
          </button>
        </div>
      )}
    </section>
  );
}
