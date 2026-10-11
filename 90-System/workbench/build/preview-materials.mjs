import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
const hash = (content) =>
  crypto.createHash("sha256").update(content).digest("hex");

// Explicit reviewed versions only. A newly named lecture/revision cannot gain
// preview access, and a changed source must be reviewed before it is shared.
export function collectPreviewMaterials({
  app,
  files,
  fileAssets,
  contents,
  manifest,
}) {
  if (manifest?.version !== 1 || !Array.isArray(manifest.materials))
    throw new Error("预览资料清单无效");
  const known = new Set(files.map((f) => f.path)),
    previewAssets = {};
  for (const entry of manifest.materials) {
    if (
      !known.has(entry.path) ||
      !/^[a-f0-9]{64}$/.test(entry.sourceSha256 || "")
    )
      continue;
    const original = fileAssets[entry.path],
      source = contents[original?.url];
    if (!source || hash(source) !== entry.sourceSha256) continue;
    if (!entry.knowledgeFile) {
      previewAssets[entry.path] = {
        ...original,
        version: entry.sourceSha256,
        size: source.length,
      };
      continue;
    }
    if (
      !/^data\/preview-knowledge\/[A-Z0-9-]+\.md$/.test(entry.knowledgeFile) ||
      !/^[a-f0-9]{64}$/.test(entry.knowledgeSha256 || "")
    )
      throw new Error("预览知识资料清单无效");
    const content = fs.readFileSync(path.join(app, entry.knowledgeFile));
    if (hash(content) !== entry.knowledgeSha256)
      throw new Error("预览知识资料版本未核对");
    const url = "/__private/preview/" + entry.knowledgeSha256 + ".md";
    contents[url] = content;
    previewAssets[entry.path] = {
      url,
      type: "text/plain;charset=utf-8",
      version: entry.knowledgeSha256,
      size: content.length,
    };
  }
  return previewAssets;
}
