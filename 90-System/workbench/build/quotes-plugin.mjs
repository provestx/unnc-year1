import fs from 'node:fs';
import path from 'node:path';

export function parseQuotes(text) {
  if (typeof text !== 'string') return [];
  const clean = text.replace(/<!--[\s\S]*?-->/g, '');
  const quotes = [];
  for (const rawLine of clean.split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = line.match(/^(?:[-*+]|\d+\.)\s+(.*)$/);
    if (!match) continue;
    const content = match[1].replace(/[*`]/g, '').trim();
    if (content) {
      quotes.push(content);
    }
  }
  return [...new Set(quotes)];
}

export default function quotesPlugin() {
  const virtualId = 'virtual:study-quotes';
  const resolvedVirtualId = '\0' + virtualId;

  return {
    name: 'study-quotes',
    resolveId(id) {
      if (id === virtualId) {
        return resolvedVirtualId;
      }
    },
    load(id) {
      if (id === resolvedVirtualId) {
        const file = path.resolve(process.env.STUDY_ROOT || path.join(process.cwd(), '../..'), '金句.md');
        try {
          this.addWatchFile(file);
        } catch {}
        let quotes = [];
        try {
          if (fs.existsSync(file)) {
            const text = fs.readFileSync(file, 'utf8');
            quotes = parseQuotes(text);
          }
        } catch {
          quotes = [];
        }
        return `export default ${JSON.stringify(quotes)};\n`;
      }
    },
    handleHotUpdate({ file, server }) {
      const target = path.resolve(process.env.STUDY_ROOT || path.join(process.cwd(), '../..'), '金句.md');
      if (path.resolve(file) === target) {
        const invalidate = (mg) => {
          if (!mg) return;
          const mod = mg.getModuleById(resolvedVirtualId);
          if (mod) mg.invalidateModule(mod);
        };
        invalidate(server.moduleGraph);
        if (server.environments) {
          for (const env of Object.values(server.environments)) {
            invalidate(env.moduleGraph);
          }
        }
        server.ws.send({ type: 'full-reload' });
        return [];
      }
    }
  };
}
