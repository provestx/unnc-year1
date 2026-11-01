// Independent one-shot connectivity check; never used by the production app.
import { mkdir, open } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const endpoint = "https://api.openai.com/v1/chat/completions";
const priceExpires = Date.parse("2026-11-02T00:00:00Z");
const marker = join(homedir(), ".unncstudy", "luna-first-connection.attempted");
const body = JSON.stringify({
  model: "gpt-6-luna",
  messages: [{ role: "user", content: "Synthetic test: reply OK." }],
  reasoning_effort: "none",
  max_completion_tokens: 64,
  service_tier: "default",
  stream: false,
  store: false,
});

function assertCurrentPrice(now) {
  if (now() >= priceExpires || now() < Date.parse("2026-11-01T00:00:00Z"))
    throw Error("PRICE_REVIEW_EXPIRED");
}

async function markAttempt(path) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const file = await open(path, "wx", 0o600);
  try {
    await file.writeFile("luna-first-connection-attempted-v1\n");
    await file.sync();
  } finally {
    await file.close();
  }
  const directory = await open(dirname(path), "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

async function readLimited(response) {
  if (!response.body) throw Error("NO_BODY");
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 64_000) throw Error("RESPONSE_TOO_LARGE");
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

// Injected dependencies exist for offline tests. The command below supplies
// the fixed real endpoint, marker and system clock, never a caller URL.
export async function runOnce({ key, fetch, markerPath, now }) {
  assertCurrentPrice(now);
  if (typeof key !== "string" || !/^[\x21-\x7e]{1,1024}$/.test(key))
    throw Error("INVALID_KEY");
  await markAttempt(markerPath);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body,
      signal: AbortSignal.timeout(60_000),
      redirect: "manual",
      credentials: "omit",
      cache: "no-store",
    });
    if (
      !response.ok ||
      response.status !== 200 ||
      response.redirected ||
      (response.url && response.url !== endpoint)
    )
      throw Error("BAD_HTTP");
    const value = await readLimited(response);
    const choice = value.choices?.[0];
    const usage = value.usage;
    if (
      value.model !== "gpt-6-luna" ||
      value.service_tier !== "default" ||
      !Array.isArray(value.choices) ||
      value.choices.length !== 1 ||
      choice?.finish_reason !== "stop" ||
      choice.message?.refusal ||
      typeof choice.message?.content !== "string" ||
      !choice.message.content.trim() ||
      !Number.isSafeInteger(usage?.prompt_tokens) ||
      usage.prompt_tokens < 0 ||
      !Number.isSafeInteger(usage?.completion_tokens) ||
      usage.completion_tokens < 0 ||
      usage.completion_tokens > 64 ||
      usage.total_tokens !== usage.prompt_tokens + usage.completion_tokens
    )
      throw Error("INVALID_RESPONSE");
    return {
      promptTokens: usage.prompt_tokens,
      completionTokens: usage.completion_tokens,
    };
  } catch {
    // A failure after marking may have incurred a charge. Do not retry.
    throw Error("ATTEMPT_STOPPED_DO_NOT_RETRY");
  }
}

async function readHiddenKey() {
  if (!process.stdin.isTTY || !process.stdin.setRawMode)
    throw Error("INTERACTIVE_TERMINAL_REQUIRED");
  process.stderr.write(
    "Paste the project API key (input hidden), then press Enter: ",
  );
  process.stdin.setRawMode(true);
  process.stdin.resume();
  try {
    return await new Promise((resolveKey, reject) => {
      let key = "";
      const onData = (data) => {
        for (const byte of data) {
          if (byte === 3) {
            cleanup();
            reject(Error("CANCELLED"));
            return;
          }
          if (byte === 13 || byte === 10) {
            cleanup();
            resolveKey(key);
            return;
          }
          if (byte === 127 || byte === 8) key = key.slice(0, -1);
          else if (byte >= 33 && byte <= 126 && key.length < 1024)
            key += String.fromCharCode(byte);
          else {
            cleanup();
            reject(Error("INVALID_KEY"));
            return;
          }
        }
      };
      const cleanup = () => process.stdin.off("data", onData);
      process.stdin.on("data", onData);
    });
  } finally {
    process.stdin.setRawMode(false);
    process.stdin.pause();
    process.stderr.write("\n");
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    assertCurrentPrice(Date.now);
    const key = await readHiddenKey();
    const result = await runOnce({
      key,
      fetch: globalThis.fetch,
      markerPath: marker,
      now: Date.now,
    });
    process.stdout.write(
      `Connection protocol succeeded. Input tokens: ${result.promptTokens}; output tokens: ${result.completionTokens}.\n`,
    );
  } catch (error) {
    const label =
      error?.code === "EEXIST"
        ? "ALREADY_ATTEMPTED_DO_NOT_RETRY"
        : [
              "PRICE_REVIEW_EXPIRED",
              "INVALID_KEY",
              "INTERACTIVE_TERMINAL_REQUIRED",
              "CANCELLED",
              "ATTEMPT_STOPPED_DO_NOT_RETRY",
            ].includes(error?.message)
          ? error.message
          : "STOPPED_DO_NOT_RETRY";
    process.stderr.write(`${label}\n`);
    process.exitCode = 1;
  }
}
