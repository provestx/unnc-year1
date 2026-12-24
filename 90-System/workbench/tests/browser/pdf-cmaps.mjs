import { pdfjsCmapsPlugin } from "../../build/pdfjs-cmaps-plugin.mjs";
export const browserCmaps = {
  name: "pdfjs-cmaps",
  setup(build) {
    const plugin = pdfjsCmapsPlugin();
    build.onResolve({ filter: /pdfjs-cmaps$/ }, () => ({
      path: "pdfjs-cmaps",
      namespace: "cmaps",
    }));
    build.onLoad({ filter: /.*/, namespace: "cmaps" }, () => ({
      contents: plugin.load(plugin.resolveId("./pdfjs-cmaps")),
    }));
  },
};
