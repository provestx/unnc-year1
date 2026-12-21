import { reloadVirtualModuleOn } from "./reload-virtual-module.mjs";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

// Public UI copy belongs to the checked-out application, independently of the
// empty/private study root used by cloud builds. Prefer workbench-local
// data/quotes.md so the website package is self-contained, falling back to the
// legacy repo-root 金句.md if present.
const localQuotesFile = fileURLToPath(
  new URL("../data/quotes.md", import.meta.url),
);
const legacyQuotesFile = fileURLToPath(
  new URL("../../../金句.md", import.meta.url),
);
const quotesFile = fs.existsSync(localQuotesFile)
  ? localQuotesFile
  : legacyQuotesFile;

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
