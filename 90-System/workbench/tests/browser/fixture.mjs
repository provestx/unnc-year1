// Isolated local Worker/D1 only. Never uses remote bindings, study documents,
// user passwords, Notion, routine triggers or real model credentials.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
export async function testWorker(options = {}) {
  const app = path.resolve(import.meta.dirname, "../.."),
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-browser-"));
  const env = {
    ...process.env,
    WRANGLER_SEND_METRICS: "false",
    WRANGLER_WRITE_LOGS: "false",
    CLOUDFLARE_CF_FETCH_ENABLED: "false",
    WRANGLER_LOG_PATH: path.join(temp, "logs"),
    XDG_CONFIG_HOME: path.join(temp, "config"),
    WRANGLER_REGISTRY_PATH: path.join(temp, "registry"),
    MINIFLARE_REGISTRY_PATH: path.join(temp, "miniflare"),
  };
  // Do not inherit credentials even if the calling shell has them configured.
  for (const name of [
    "CLOUDFLARE_API_TOKEN",
    "CLOUDFLARE_API_KEY",
    "CLOUDFLARE_EMAIL",
    "GRADER_API_KEY",
    "IMPORT_ROUTINE_TOKEN",
    "NOTION_TOKEN",
  ])
    delete env[name];
  const assets = path.join(temp, "assets");
  fs.cpSync(path.join(app, "dist/client"), assets, { recursive: true });
  fs.mkdirSync(path.join(assets, "__private/files"), { recursive: true });
  fs.mkdirSync(path.join(assets, "__private/preview"), { recursive: true });
  fs.writeFileSync(
    path.join(assets, "__private/files/revision.md"),
    "# Synthetic revision\n\nBrowser fixture only.\n\nADMIN_PRIVATE_REVISION_MARKER\n",
  );
  const publicRevision = "# Synthetic revision\n\nBrowser fixture only.\n";
  fs.writeFileSync(
    path.join(assets, "__private/preview/revision.md"),
    publicRevision,
  );
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 5 0 R 7 0 R] /Count 3 >>",
  ];
  for (let n = 0; n < 3; n++) {
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 500] /Resources << /Font << /F1 9 0 R >> >> /Contents ${4 + n * 2} 0 R >>`,
    );
    const text = `BT /F1 24 Tf 40 400 Td (Synthetic page ${n + 1}) Tj ET`;
    objects.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
  }
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((o, n) => {
    offsets.push(pdf.length);
    pdf += `${n + 1} 0 obj\n${o}\nendobj\n`;
  });
  const start = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  offsets
    .slice(1)
    .forEach((o) => (pdf += `${String(o).padStart(10, "0")} 00000 n \n`));
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
  fs.writeFileSync(path.join(assets, "__private/files/lecture.pdf"), pdf);
  const files = [
    {
      path: "synthetic/Week03/week03-lecture-01-intro.pdf",
      name: "week03-lecture-01-intro.pdf",
      week: "Week03",
      size: pdf.length,
    },
    {
      path: "synthetic/Week03/revision.md",
      name: "revision.md",
      week: "Week03",
      size: 50,
    },
    {
      path: "synthetic/Week04/week04-transcript-01-class.md",
      name: "week04-transcript-01-class.md",
      week: "Week04",
      size: 50,
    },
  ];
  const today = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const due =
    new Date(Date.parse(today + "T12:00:00+08:00") + 4 * 86400000)
      .toISOString()
      .slice(0, 10) + " 23:59";
  const questions = Array.from({ length: 6 }, (_, n) => ({
    id: `CALC-W03-RQ0${n + 1}`,
    course: "CALC",
    week: "Week03",
    short: "Synthetic",
    question: `Explain synthetic concept ${n + 1}.`,
    originalQuestion: `Explain synthetic concept ${n + 1}.`,
    hasReliableOriginal: true,
    mastery: "未作答",
    streak: 0,
    last: "",
    next: today,
    active: true,
    due: true,
  }));
  const snapshot = {
    today,
    courses: [
      {
        id: "CALC",
        name: "Synthetic calculus",
        code: "TEST",
        semester: "1",
        dir: "synthetic",
        notion: null,
        files,
        questions: 6,
        due: 6,
        mastery: { 未作答: 6 },
      },
    ],
    questions,
    tasks: [
      {
        id: "T-TEST",
        title: "第5天合成截止任务",
        type: "作业",
        due,
        next: "",
        notion: "https://app.notion.com/p/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        course: "CALC",
        optional: false,
        completed: false,
        verified: true,
        overdue: false,
        withinWeek: true,
        changed: false,
      },
    ],
    sessions: [],
    feedback: [],
    sync: {
      notionReadAt: null,
      notionComplete: true,
      notionTotal: 1,
      localAlignedAt: null,
      recordingsCheckedAt: null,
      liveConfigured: false,
      differences: 0,
    },
    fileAssets: Object.fromEntries(
      files.map((f) => [
        f.path,
        {
          url:
            "/__private/files/" +
            (f.name.endsWith(".pdf") ? "lecture.pdf" : "revision.md"),
          type: f.name.endsWith(".pdf") ? "application/pdf" : "text/markdown",
        },
      ]),
    ),
    previewAssets: Object.fromEntries(
      files.map((f) => [
        f.path,
        {
          url: f.name.endsWith(".pdf")
            ? "/__private/files/lecture.pdf"
            : "/__private/preview/revision.md",
          type: f.name.endsWith(".pdf") ? "application/pdf" : "text/markdown",
          version: crypto
            .createHash("sha256")
            .update(f.name.endsWith(".pdf") ? pdf : publicRevision)
            .digest("hex"),
        },
      ]),
    ),
    reviewCoverage: {},
    formalEvents: {},
  };
  const quote = (s) => "'" + s.replaceAll("'", "''") + "'";
  fs.writeFileSync(
    path.join(temp, "seed.sql"),
    fs.readFileSync(path.join(app, "cloud/schema.sql"), "utf8") +
      [
        "0002-isolated-account-preview.sql",
        "0003-owner-task-content.sql",
        "0004-student-email.sql",
        "0005-password-reset.sql",
      ]
        .map(
          (name) =>
            "\n" +
            fs.readFileSync(path.join(app, "cloud/migrations", name), "utf8"),
        )
        .join("") +
      `\nINSERT INTO workbench_snapshot(id,payload) VALUES('personal',${quote(JSON.stringify(snapshot))});`,
  );
  const config = JSON.parse(
    fs.readFileSync(path.join(app, "dist/server/wrangler.json"), "utf8"),
  );
  // A local wrapper logs entry/headers without reading or changing bodies.
  // This never modifies the production bundle or logs cookies/answers.
  const localServer = path.join(temp, "worker");
  fs.cpSync(path.join(app, "dist/server"), localServer, { recursive: true });
  const builtMain = path.basename(config.main || "index.js");
  if (builtMain !== config.main)
    throw new Error("Browser fixture requires a relative built entry");
  const builtImport = JSON.stringify("./" + builtMain);
  const entry = path.join(localServer, "fixture-worker.mjs");
  fs.writeFileSync(
    entry,
    `import worker from ${builtImport};\nexport * from ${builtImport};\nexport default {...worker,async fetch(request,env,ctx){const path=new URL(request.url).pathname,method=request.method;console.log('ISOLATED_REQUEST_ENTER '+JSON.stringify({at:new Date().toISOString(),method,path}));try{const response=await worker.fetch(request,env,ctx);console.log('ISOLATED_REQUEST_HEADERS '+JSON.stringify({at:new Date().toISOString(),method,path,status:response.status,contentType:response.headers.get('content-type'),contentLength:response.headers.get('content-length')}));return response;}catch(error){console.error('ISOLATED_REQUEST_ERROR '+JSON.stringify({method,path,error:error.message}));throw error;}}};\n`,
  );
  Object.assign(config, {
    name: "unnc-browser-local-only",
    main: entry,
    assets: { binding: "ASSETS", run_worker_first: true, directory: assets },
    d1_databases: [
      {
        binding: "DB",
        database_name: "synthetic-only",
        database_id: "00000000-0000-4000-8000-000000000088",
      },
    ],
    vars: {
      // These historical UI fixtures deliberately exercise the retained local
      // compatibility path. Configured native-account acceptance is separate.
      ACCOUNT_PREVIEW: "isolated-local",
      SESSION_SECRET: "synthetic-test-only",
      LOGIN_PASSWORD_HASH: crypto
        .createHash("sha256")
        .update("synthetic-admin-only")
        .digest("hex"),
      PREVIEW_PASSWORD_HASH: crypto
        .createHash("sha256")
        .update("synthetic-preview-only")
        .digest("hex"),
    },
  });
  const configPath = path.join(temp, "wrangler.json");
  await options.configure?.({
    temp,
    config,
    snapshot,
    files,
    pdf,
    publicRevision,
    seedPath: path.join(temp, "seed.sql"),
  });
  fs.writeFileSync(configPath, JSON.stringify(config));
  const wrangler = path.join(app, "node_modules/wrangler/bin/wrangler.js"),
    persist = path.join(temp, "state");
  const seed = spawnSync(
    process.execPath,
    [
      wrangler,
      "d1",
      "execute",
      "DB",
      "--local",
      "--config",
      configPath,
      "--persist-to",
      persist,
      "--file",
      path.join(temp, "seed.sql"),
    ],
    { cwd: temp, env, encoding: "utf8" },
  );
  if (seed.status !== 0)
    throw new Error("Local fixture setup failed: " + seed.stderr);
  const log = fs.openSync(path.join(temp, "worker.log"), "w");
  // Let the runtime bind atomically. Reserving and closing an ephemeral port
  // before Miniflare starts leaves a race with other local/browser processes.
  const port = Number(process.env.TEST_PORT ?? 0);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error("TEST_PORT must be 0 or a valid local TCP port");
  const server = spawn(
    process.execPath,
    [
      options.runtime ?? path.join(app, "tests/browser/worker-runtime.mjs"),
      configPath,
      persist,
      String(port),
    ],
    { cwd: temp, env, detached: true, stdio: ["ignore", log, log] },
  );
  let url = "";
  const logs = () => fs.readFileSync(path.join(temp, "worker.log"), "utf8");
  const retain = () => {
    const output = path.join(os.tmpdir(), "unnc-browser-failures");
    fs.mkdirSync(output, { recursive: true });
    const retained = path.join(output, path.basename(temp) + "-worker.log");
    fs.copyFileSync(path.join(temp, "worker.log"), retained);
    return retained;
  };
  const stop = async () => {
    const kill = (signal) => {
      try {
        process.kill(-server.pid, signal);
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    };
    await new Promise((resolve) => {
      if (server.exitCode !== null || server.signalCode !== null) {
        kill("SIGTERM");
        resolve();
        return;
      }
      let timer;
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      server.once("exit", done);
      kill("SIGTERM");
      timer = setTimeout(() => {
        kill("SIGKILL");
        done();
      }, 3000);
    });
  };
  try {
    const deadline = Date.now() + 30000;
    let ready = false,
      lastError;
    while (Date.now() < deadline) {
      if (server.exitCode !== null || server.signalCode !== null)
        throw new Error("Worker exited before readiness: " + logs());
      try {
        if (!url) {
          const announced = logs().match(
            /^ISOLATED_FIXED_RUNTIME_READY (http:\/\/\S+)$/m,
          );
          if (!announced)
            throw new Error("Waiting for the runtime's bound port");
          const bound = new URL(announced[1]);
          if (bound.hostname !== "127.0.0.1" || !bound.port)
            throw new Error("Runtime did not announce a local bound port");
          url = `http://localhost:${bound.port}`;
        }
        const response = await fetch(url + "/auth/login", {
            signal: AbortSignal.timeout(1500),
          }),
          html = await response.text();
        if (
          response.status !== 200 ||
          !response.headers.get("X-Workbench-Version") ||
          !html.includes("进入工作台")
        )
          throw new Error("Worker login is not ready");
        ready = true;
        break;
      } catch (error) {
        lastError = error;
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    if (!ready)
      throw new Error(
        "Local Worker did not start: " + lastError?.message + "\n" + logs(),
      );
  } catch (error) {
    await stop();
    fs.closeSync(log);
    console.error("Retained isolated Worker log: " + retain());
    fs.rmSync(temp, { recursive: true, force: true });
    throw error;
  }
  return {
    url,
    temp,
    files,
    async diagnostics() {
      console.error(
        JSON.stringify({
          event: "isolated-worker-process",
          pid: server.pid,
          exitCode: server.exitCode,
          signalCode: server.signalCode,
        }),
      );
      console.error("ISOLATED_WORKER_LOG\n" + logs());
      for (const path of [
        "/auth/login",
        "/api/local/history/session?id=synthetic-only",
      ]) {
        try {
          const response = await fetch(url + path, {
            signal: AbortSignal.timeout(3000),
          });
          const text = await response.text();
          console.error(
            JSON.stringify({
              event: "isolated-worker-probe",
              path,
              status: response.status,
              bytes: Buffer.byteLength(text),
            }),
          );
        } catch (error) {
          console.error(
            JSON.stringify({
              event: "isolated-worker-probe",
              path,
              error: error.message,
            }),
          );
        }
      }
    },
    async close({ failed = false } = {}) {
      await stop();
      fs.closeSync(log);
      const retained = retain();
      if (failed) console.error("Retained isolated Worker log: " + retained);
      fs.rmSync(temp, { recursive: true, force: true });
    },
  };
}
