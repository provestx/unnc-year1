// Fixed local Miniflare/workerd instance, with the built Worker's actual
// Wrangler bindings/assets. No development proxy, watcher or hot reload.
import path from "node:path";
import fs from "node:fs";
import { Miniflare, Log, LogLevel } from "miniflare";
import { unstable_getMiniflareWorkerOptions } from "wrangler";

const [configPath, persist, port] = process.argv.slice(2);
const { workerOptions, externalWorkers, main } =
  unstable_getMiniflareWorkerOptions(configPath);
// The production RSC build contains computed dynamic imports. Supply its
// complete module tree, as Wrangler's find_additional_modules build does,
// instead of asking Miniflare to infer a static import graph.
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
  port: Number(port),
  inspectorPort: 0,
  cf: false,
  log: new Log(LogLevel.INFO),
  d1Persist: path.join(persist, "v3", "d1"),
  durableObjectsPersist: path.join(persist, "v3", "do"),
  workers: [
    { ...workerOptions, modules, modulesRoot: root },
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
