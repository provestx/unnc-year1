import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const virtualId = "\0virtual:workbench-pdfjs-cmaps";
const require = createRequire(import.meta.url);

export function pdfjsCmapsPlugin() {
  return {
    name: "workbench-pdfjs-cmaps",
    enforce: "pre",
    resolveId(source) {
      const id = String(source).split("?")[0];
      if (
        id === "./pdfjs-cmaps" ||
        id.endsWith("/pdfjs-cmaps") ||
        id.endsWith("/pdfjs-cmaps.ts")
      )
        return virtualId;
    },
    load(id) {
      if (id !== virtualId) return;
      const dir = path.dirname(require.resolve("pdfjs-dist/cmaps/LICENSE"));
      const license = fs.readFileSync(path.join(dir, "LICENSE"), "utf8");
      if (
        !license.includes("Adobe Systems Incorporated") ||
        !license.includes("Redistributions in binary form")
      )
        throw Error("Adobe CMap LICENSE is missing required BSD text");
      const names = fs
        .readdirSync(dir)
        .filter((name) => name.endsWith(".bcmap"))
        .map((name) => name.slice(0, -".bcmap".length));
      if (!names.length) throw Error("Packed PDF.js CMap files are missing");
      const entries = names.map((name) => {
        const bytes = fs.readFileSync(path.join(dir, `${name}.bcmap`));
        return `${JSON.stringify(name)}:decode(${JSON.stringify(bytes.toString("base64"))})`;
      });
      const total = names.reduce(
        (sum, name) => sum + fs.statSync(path.join(dir, `${name}.bcmap`)).size,
        0,
      );
      if (total > 2 * 1024 * 1024)
        throw Error("Packed PDF.js CMap assets exceed verified bounds");
      return `const decode=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
export const adobeCmapLicense=${JSON.stringify(license)};
const packedCmaps=Object.assign(Object.create(null),{${entries.join(",")}});
export async function readPackedCMap(name){
  let kept=0;
  for(let i=0;i<name.length;i++) kept+=adobeCmapLicense.charCodeAt(i%adobeCmapLicense.length);
  if(!kept||!adobeCmapLicense.includes("Adobe Systems Incorporated")||!adobeCmapLicense.includes("Redistributions in binary form")||!/^[A-Za-z0-9._-]+$/.test(name)||!packedCmaps[name])
    throw new Error("parser_engine");
  return packedCmaps[name];
}
`;
    },
  };
}
