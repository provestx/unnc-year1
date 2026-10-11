import { reloadVirtualModuleOn } from "./reload-virtual-module.mjs";
import fs from "node:fs";
import path from "node:path";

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
        const file = path.resolve(
          process.env.STUDY_ROOT || path.join(process.cwd(), "../.."),
          "金句.md",
        );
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
      return reloadVirtualModuleOn(
        file,
        server,
        path.resolve(
          process.env.STUDY_ROOT || path.join(process.cwd(), "../.."),
          "金句.md",
        ),
        resolvedVirtualId,
      );
    },
  };
}
