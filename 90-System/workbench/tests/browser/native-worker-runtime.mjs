// Real configured built Worker/D1/R2. Model traffic is synthetic except the
// explicitly gated, loopback-only exam acceptance fixture.
import path from "node:path";
import fs from "node:fs";
import { Miniflare, Log, LogLevel } from "miniflare";
import { unstable_getMiniflareWorkerOptions } from "wrangler";
const [configPath, persist, port] = process.argv.slice(2);
const { workerOptions, externalWorkers, main } =
  unstable_getMiniflareWorkerOptions(configPath);
const root = path.dirname(main),
  modules = [{ type: "ESModule", path: main }];
function collect(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) collect(file);
    else if (file !== main && /\.(js|mjs)$/.test(file))
      modules.push({ type: "ESModule", path: file });
    else if (file.endsWith(".frontend-data"))
      modules.push({ type: "Data", path: file });
  }
}
collect(root);
const runtime = new Miniflare({
  host: "127.0.0.1",
  // Optional local TLS for WebKit's secure session cookies.
  ...(process.env.TEST_TLS_CERT && process.env.TEST_TLS_KEY
    ? {
        httpsCertPath: process.env.TEST_TLS_CERT,
        httpsKeyPath: process.env.TEST_TLS_KEY,
      }
    : {}),
  port: Number(port),
  inspectorPort: 0,
  cf: false,
  log: new Log(LogLevel.INFO),
  d1Persist: path.join(persist, "v3", "d1"),
  r2Persist: path.join(persist, "v3", "r2"),
  durableObjectsPersist: path.join(persist, "v3", "do"),
  workers: [
    {
      ...workerOptions,
      modules,
      modulesRoot: root,
      async outboundService(request) {
        if (
          request.url !== "https://api.deepseek.com/chat/completions" ||
          request.method !== "POST"
        )
          throw Error("External egress forbidden in native browser fixture");
        const body = await request.json();
        const input = JSON.parse(JSON.parse(body.messages[1].content).source);
        const binding = workerOptions.bindings;
        if (input.domain === "unnc-exams-v1" && binding?.EXAM_LIVE === "1") {
          const port = Number(binding.EXAM_LIVE_PORT);
          if (
            process.env.EXAM_LIVE !== "1" ||
            !Number.isSafeInteger(port) ||
            port < 1024 ||
            port > 65535 ||
            !binding.EXAM_LIVE_TOKEN
          )
            throw Error("Live exam acceptance disabled");
          const result = await fetch("http://127.0.0.1:" + port + "/exam", {
            method: "POST",
            redirect: "error",
            headers: {
              "Content-Type": "application/json",
              "X-Exam-Fixture": binding.EXAM_LIVE_TOKEN,
            },
            body: JSON.stringify(body),
            signal: request.signal,
          });
          const bytes = await result.arrayBuffer();
          const { model, usage } = JSON.parse(new TextDecoder().decode(bytes));
          console.log(
            "EXAM_PROVIDER_USAGE " +
              JSON.stringify({
                provider: "deepseek",
                model: model ?? body.model,
                status: result.status,
                usage: usage ?? null,
              }),
          );
          return new Response(bytes, {
            status: result.status,
            headers: { "Content-Type": "application/json" },
          });
        }
        console.log(
          "SYNTHETIC_MODEL_SEND " +
            (input.understanding ? "understanding" : input.domain),
        );
        if (input.understanding) {
          const delay = Number(
            workerOptions.bindings?.SYNTHETIC_LEARNING_DELAY_MS ?? 0,
          );
          if (delay > 0 && delay <= 10000)
            await new Promise((resolve) => setTimeout(resolve, delay));
        }
        const exam = input.domain === "unnc-exams-v1";
        if (exam && input.plan?.difficulty === "模拟服务中断")
          return new Response("Offline", { status: 503 });
        const output =
          input.domain === "unnc-intake-model-v1"
            ? {
                schemaVersion: "unnc-stage2-v1",
                // A request for questions on an archived source deliberately
                // contains no course candidates and requires no classification.
                classification:
                  input.generationIntent === "recall_questions"
                    ? undefined
                    : {
                        courseId: input.courses[0].courseId,
                        academicYear: input.courses[0].academicYear,
                        term: input.courses[0].term,
                        officialWeek: 1,
                        materialType: "lecture",
                        title: "Synthetic native learning source",
                        confidence: "high",
                        evidence: [
                          {
                            page: 1,
                            unit: input.document?.sourceUnit ?? "page",
                            excerpt: input.extractedPages[0].text,
                          },
                        ],
                      },
                tasks: [],
                warnings: [],
                recallQuestions: [
                  {
                    prompt: "Explain opportunity cost using this source.",
                    sources: [
                      {
                        page: 1,
                        unit: input.document?.sourceUnit ?? "page",
                        excerpt: input.extractedPages[0].text,
                      },
                    ],
                  },
                  {
                    prompt: "How does scarcity require choices?",
                    sources: [
                      {
                        page: 1,
                        unit: input.document?.sourceUnit ?? "page",
                        excerpt: input.extractedPages[0].text,
                      },
                    ],
                  },
                ],
              }
            : exam
              ? await (await import("./exam-fixture.mjs")).examResponse(input)
              : {
                  schemaVersion: "unnc-private-grade-v1",
                  items: input.answers.map((answer) => ({
                    answerId: answer.answerId,
                    questionId: answer.questionId,
                    verdict: "correct",
                    errorKind: "none",
                    feedback: "Synthetic fixture feedback",
                    nextPrompt: "Apply the concept to another choice.",
                    sources: input.source.questions.find(
                      (question) => question.questionId === answer.questionId,
                    ).sources,
                  })),
                };
        if (
          input.domain === "unnc-intake-model-v1" &&
          input.generateExercises === false
        )
          delete output.recallQuestions;
        if (output.recallQuestions) {
          const count = Number(
            workerOptions.bindings?.SYNTHETIC_QUESTION_COUNT ?? 2,
          );
          output.recallQuestions = Array.from(
            { length: count },
            (_, index) => ({
              ...output.recallQuestions[index % 2],
              prompt:
                output.recallQuestions[index % 2].prompt +
                ` (synthetic item ${index + 1})`,
            }),
          );
        }
        if (
          input.domain === "unnc-intake-model-v1" &&
          input.generationIntent === "recall_questions"
        ) {
          delete output.classification;
          delete output.tasks;
          delete output.warnings;
        }
        if (
          !input.understanding &&
          workerOptions.bindings?.SYNTHETIC_REVIEW_SUGGESTIONS === "true" &&
          output.items
        ) {
          for (const item of output.items) {
            // The server binds trusted sources. A model-supplied sources field
            // is a format issue and intentionally cannot drive scheduling.
            delete item.sources;
            item.report = {
              missingPoints: [],
              allPoints: ["Synthetic source concept"],
              review: {
                options: [
                  {
                    afterDays: 1,
                    localTime: "18:00",
                    durationMinutes: 10,
                    reason: "Synthetic next day review",
                  },
                  {
                    afterDays: 3,
                    localTime: "18:00",
                    durationMinutes: 10,
                    reason: "Synthetic spaced review",
                  },
                ],
              },
            };
          }
        }
        if (input.understanding && !input.understanding.checkPrompt) {
          output.items[0].nextPrompt = "Which condition must stay fixed?";
          output.items[0].understanding = {
            explanation:
              "Synthetic explanation: only change one condition in this comparison.",
            example:
              "Hypothetical example: compare two choices while keeping the available time fixed.",
            limitation: "Only the supplied synthetic source is confirmed.",
          };
        }
        // Explicit test-only fault, after otherwise valid IDs and sources are
        // preserved. Defaults and guided/understanding model fixtures stay intact.
        if (
          !input.understanding &&
          !input.guided &&
          output.items?.length >= 2 &&
          workerOptions.bindings?.SYNTHETIC_GRADE_FAULT ===
            "second-feedback-bounds"
        )
          output.items[1].feedback = "X".repeat(2001);
        return Response.json({
          model: "deepseek-flash",
          choices: [
            {
              finish_reason: "stop",
              message: {
                role: "assistant",
                content:
                  exam && typeof output === "string"
                    ? output
                    : JSON.stringify(output),
              },
            },
          ],
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 10,
            total_tokens: 1010,
          },
        });
      },
    },
    ...externalWorkers,
  ],
});
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await runtime.dispose();
  process.exit(0);
}
process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());
console.log("ISOLATED_FIXED_RUNTIME_READY " + (await runtime.ready));
