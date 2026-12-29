import { pdfjsCmapsPlugin } from "../../build/pdfjs-cmaps-plugin.mjs";
// Bundle the same packed CMaps as production. The Node fallback needs
// filesystem access that the isolated Worker does not have.
const cmaps = pdfjsCmapsPlugin();
export const workerCmaps = {
  name: cmaps.name,
  setup(builder) {
    builder.onLoad({ filter: /[/\\]pdfjs-cmaps\.ts$/ }, () => ({
      contents: cmaps.load(cmaps.resolveId("./pdfjs-cmaps")),
    }));
  },
};
