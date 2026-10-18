import { reloadVirtualModuleOn } from "./reload-virtual-module.mjs";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

// Public UI copy belongs to the checked-out application, independently of the
// empty/private study root used by cloud builds.
const quotesFile = fileURLToPath(new URL("../../../金句.md", import.meta.url));

export function parseQuotes(text) {
  if (typeof text !== "string") return [];
  const clean = text.replace(/<!--[\s\S]*?-->/g, "");
  const quotes = [];
  for (const rawLine of clean.split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = line.match(/^(?:[-*+]|\d+\.)\s+(.*)$/);
    if (!match) continue;
    const content = match[1].replace(/[*`]/g, "").trim();
    if (content) {
      quotes.push(content);
    }
  }
  return [...new Set(quotes)];
}

export default function quotesPlugin() {
  const virtualId = "virtual:study-quotes";
  const resolvedVirtualId = "\0" + virtualId;

  return {
    name: "study-quotes",
    resolveId(id) {
      if (id === virtualId) {
        return resolvedVirtualId;
      }
    },
    load(id) {
      if (id === resolvedVirtualId) {
        const file = quotesFile;
        try {
          this.addWatchFile(file);
        } catch {}
        let quotes = [];
        try {
          if (fs.existsSync(file)) {
            const text = fs.readFileSync(file, "utf8");
            quotes = parseQuotes(text);
          }
        } catch {
          quotes = [];
        }
        return `export default ${JSON.stringify(quotes)};\n`;
      }
    },
    handleHotUpdate({ file, server }) {
      return reloadVirtualModuleOn(file, server, quotesFile, resolvedVirtualId);
    },
  };
}
