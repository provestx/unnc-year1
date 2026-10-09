import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function parseChangelogVersion(content, fallback = 'v0.1') {
  if (typeof content !== 'string' || !content.trim()) return fallback;
  // 忽略 HTML 注释
  const noComments = content.replace(/<!--[\s\S]*?-->/g, '');
  let fence=null;
  for (const line of noComments.split(/\r?\n/)) {
    const fm=line.match(/^\s*(`{3,}|~{3,})/);
    if(fm){if(!fence)fence={char:fm[1][0],length:fm[1].length};else if(fm[1][0]===fence.char&&fm[1].length>=fence.length)fence=null;continue;}
    if(fence)continue;
    const match=line.match(/^##\s+(v?\d+\.\d+(?:\.\d+)?(?:-[a-zA-Z0-9.]+)?)(?=\s|$)/);
    if(match)return match[1].startsWith('v')?match[1]:`v${match[1]}`;
  }
  return fallback;
}

export function getChangelogFilePath() {
  const candidates = [
    path.resolve(process.cwd(), 'CHANGELOG.md'),
    path.resolve(__dirname, '../CHANGELOG.md'),
    path.resolve(process.env.STUDY_ROOT || '', '90-System/workbench/CHANGELOG.md')
  ];
  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate)) return candidate;
    } catch {}
  }
  return path.resolve(process.cwd(), 'CHANGELOG.md');
}

export function readCurrentVersion(fallback = 'v0.1') {
  try {
    const file = getChangelogFilePath();
    if (fs.existsSync(file)) {
      const text = fs.readFileSync(file, 'utf8');
      return parseChangelogVersion(text, fallback);
    }
  } catch {}
  return fallback;
}

export default function versionPlugin() {
  const virtualId = 'virtual:workbench-version';
  const resolvedVirtualId = '\0' + virtualId;

  return {
    name: 'workbench-version',
    resolveId(id) {
      if (id === virtualId) {
        return resolvedVirtualId;
      }
    },
    load(id) {
      if (id === resolvedVirtualId) {
        const file = getChangelogFilePath();
        try {
          this.addWatchFile(file);
        } catch {}
        const version = readCurrentVersion('v0.1');
        return `export default ${JSON.stringify(version)};\n`;
      }
    },
    handleHotUpdate({ file, server }) {
      const target = getChangelogFilePath();
      if (path.resolve(file) === path.resolve(target)) {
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
