// Runs in the test parent. Worker and browser never receive a provider key.
// Only the opt-in fixture may submit a prepared exam request on this socket.
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";

export async function startExamProvider({ languageSteps = false } = {}) {
  const key =
    process.env.GRADER_API_KEY ||
    process.env.DEEPSEEK_API_KEY ||
    process.env.DEEPSEEK_API_TOKEN;
  if (process.env.EXAM_LIVE !== "1" || !key)
    throw Error("Missing authorized DeepSeek credential for live exams");
  const token = randomUUID();
  let available = 8;
  const server = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    const fail = (status) => {
      res.writeHead(status);
      res.end("{}");
    };
    try {
      if (
        req.method !== "POST" ||
        req.url !== "/exam" ||
        req.headers["x-exam-fixture"] !== token
      )
        return fail(403);
      const parts = [];
      let bytes = 0;
      for await (const part of req) {
        if ((bytes += part.length) > 256000) return fail(413);
        parts.push(part);
      }
      const body = Buffer.concat(parts);
      const request = JSON.parse(body.toString("utf8"));
      const data = JSON.parse(JSON.parse(request.messages[1].content).source);
      const translation =
        languageSteps &&
        request.messages[0].content.startsWith(
          "UNNCStudy | document translation v1",
        ) &&
        Object.keys(data).sort().join(",") === "domain,mode,snippets" &&
        Array.isArray(data.snippets) &&
        data.snippets.length > 0 &&
        data.snippets.every((s) => typeof s === "string" && s.length <= 3000);
      if (
        data.domain !== "unnc-exams-v1" ||
        request.messages.length !== 2 ||
        !request.messages[0].content.includes("UNNCStudy") ||
        !["mock", "notes"].includes(data.mode) ||
        (!translation && !Array.isArray(data.pages)) ||
        request.stream !== false ||
        !Number.isInteger(request.max_tokens) ||
        request.max_tokens > 8192
      )
        return fail(400);
      if (available-- <= 0) return fail(429);
      // No redirects, fallback, status retry, or authentication propagation to logs.
      const upstream = await fetch(
        "https://api.deepseek.com/chat/completions",
        {
          method: "POST",
          redirect: "error",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + key,
          },
          signal: AbortSignal.timeout(89000),
          body,
        },
      );
      if (!upstream.ok) return fail(upstream.status);
      const raw = new Uint8Array(await upstream.arrayBuffer());
      if (raw.byteLength > 256000) return fail(502);
      res.end(raw);
    } catch {
      fail(502);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    token,
    port: server.address().port,
    async close() {
      const closed = once(server, "close");
      server.close();
      await closed;
    },
  };
}
