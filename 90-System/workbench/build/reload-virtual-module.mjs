// Dev-server helper shared by the quotes and version plugins: when a watched
// source file changes, invalidate the virtual module and reload the page.
import path from "node:path";

export function reloadVirtualModuleOn(file, server, target, resolvedVirtualId) {
  if (path.resolve(file) !== path.resolve(target)) return undefined;
  const invalidate = (graph) => {
    const mod = graph?.getModuleById(resolvedVirtualId);
    if (mod) graph.invalidateModule(mod);
  };
  invalidate(server.moduleGraph);
  for (const env of Object.values(server.environments || {}))
    invalidate(env.moduleGraph);
  server.ws.send({ type: "full-reload" });
  return [];
}
