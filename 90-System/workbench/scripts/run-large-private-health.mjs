// Launches only a local Wrangler dev proxy; the fixed remote service binding
// targets the active Worker. There is no deploy command or public route.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { largeHealthProbeConfig } from "./large-health-probe-config.mjs";
import {
  createLoopbackHealthProbe,
  verifyPrivateContainerReadiness,
} from "./large-container-application-candidate.mjs";

async function startLoopbackProxy() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-health-proxy-"));
  const configPath = path.join(temp, "wrangler.json");
  fs.writeFileSync(configPath, JSON.stringify(largeHealthProbeConfig()), {
    mode: 0o600,
    flag: "wx",
  });
  const keys = [
    "PATH",
    "HOME",
    "TMPDIR",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "SSL_CERT_FILE",
    "NODE_EXTRA_CA_CERTS",
    "CLOUDFLARE_API_TOKEN",
    "CLOUDFLARE_ACCOUNT_ID",
  ];
  const env = Object.fromEntries(
    keys
      .filter((key) => process.env[key])
      .map((key) => [key, process.env[key]]),
  );
  Object.assign(env, {
    CI: "true",
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    WRANGLER_SEND_METRICS: "false",
    WRANGLER_WRITE_LOGS: "false",
    WRANGLER_SEND_ERROR_REPORTS: "false",
  });
  const child = spawn(
    process.execPath,
    [
      "node_modules/wrangler/bin/wrangler.js",
      "dev",
      "--config",
      configPath,
      "--env-file",
      "/dev/null",
      "--ip",
      "127.0.0.1",
      "--port",
      "0",
      "--inspector-port",
      "0",
      "--show-interactive-dev-session=false",
    ],
    {
      cwd: path.resolve(import.meta.dirname, ".."),
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    },
  );
  let stopCalled = false;
  const stop = async () => {
    if (stopCalled) return;
    stopCalled = true;
    if (child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
      await Promise.race([
        new Promise((resolve) => child.once("exit", resolve)),
        new Promise((resolve) => setTimeout(resolve, 1000)),
      ]);
      if (child.exitCode === null && child.signalCode === null) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }
    }
    fs.rmSync(temp, { recursive: true, force: true });
  };
  try {
    const port = await new Promise((resolve, reject) => {
      let output = "";
      const timer = setTimeout(
        () => reject(Error("Private health proxy startup timed out")),
        60000,
      );
      const finish = (failure, value) => {
        clearTimeout(timer);
        failure ? reject(failure) : resolve(value);
      };
      const onData = (chunk) => {
        output = (output + chunk.toString("utf8")).slice(-8192);
        const match = output.match(
          /Ready on http:\/\/127\.0\.0\.1:([0-9]{1,5})\b/,
        );
        if (match) {
          child.stdout.off("data", onData);
          child.stderr.off("data", onData);
          finish(null, Number(match[1]));
        }
      };
      child.stdout.on("data", onData);
      child.stderr.on("data", onData);
      child.once("error", () =>
        finish(Error("Private health proxy unavailable")),
      );
      child.once("exit", () => finish(Error("Private health proxy exited")));
    });
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535)
      throw Error("Private health proxy port unavailable");
    // Keep draining provider output without logging it or risking pipe backpressure.
    child.stdout.resume();
    child.stderr.resume();
    return { port, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

export async function runLargePrivateHealth({
  start = startLoopbackProxy,
  request = fetch,
} = {}) {
  const proxy = await start();
  try {
    if (!proxy || typeof proxy.stop !== "function")
      throw Error("Private health proxy unavailable");
    return await verifyPrivateContainerReadiness({
      probe: createLoopbackHealthProbe({ port: proxy.port, request }),
    });
  } finally {
    await proxy?.stop?.();
  }
}
