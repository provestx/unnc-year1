import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const state = path.join(app, ".sites-runtime");
const pidFile = path.join(state, "launcher.pid");
const url = "http://127.0.0.1:5173/";
fs.mkdirSync(state, { recursive: true });
if (process.argv.includes("--stop")) {
  if (!fs.existsSync(pidFile)) {
    console.log(
      "没有通过启动入口开启的服务。当前 Codex 预览可由学习助手停止。",
    );
    process.exit(0);
  }
  const pid = Number(fs.readFileSync(pidFile, "utf8"));
  if (!Number.isSafeInteger(pid) || pid < 2) throw new Error("启动记录无效");
  try {
    process.kill(-pid, "SIGTERM");
    console.log("工作台已停止。");
  } catch (e) {
    if (e.code !== "ESRCH") throw e;
    console.log("工作台已经停止。");
  }
  fs.unlinkSync(pidFile);
  process.exit(0);
}
if (fs.existsSync(path.join(app, ".env.local")))
  process.loadEnvFile(path.join(app, ".env.local"));
async function ready() {
  try {
    const r = await fetch(url + "api/local/data", {
      signal: AbortSignal.timeout(1000),
    });
    if (!r.ok) return false;
    const d = await r.json();
    return (
      d.project ===
        path.resolve(process.env.STUDY_ROOT || path.join(app, "../..")) &&
      Array.isArray(d.courses)
    );
  } catch {
    return false;
  }
}
if (!(await ready())) {
  const log = fs.openSync(path.join(state, "server.log"), "a");
  const child = spawn(
    process.execPath,
    ["scripts/run-framework.mjs", "dev", "--port", "5173", "--strictPort"],
    { cwd: app, env: process.env, detached: true, stdio: ["ignore", log, log] },
  );
  fs.writeFileSync(pidFile, String(child.pid));
  child.unref();
  fs.closeSync(log);
  let started = false;
  for (let tries = 0; tries < 30; tries++) {
    await new Promise((r) => setTimeout(r, 500));
    if (await ready()) {
      started = true;
      break;
    }
  }
  if (!started) {
    console.error("工作台未能启动，请查看 .sites-runtime/server.log。");
    process.exit(1);
  }
}
console.log("学习工作台已打开：" + url);
if (!process.argv.includes("--no-open"))
  spawn("open", [url], { stdio: "ignore" }).unref();
