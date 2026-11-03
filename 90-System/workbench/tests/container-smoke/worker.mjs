// Synthetic-only local integration harness. Never deploy this Worker.
export { LargePdfContainer as PdfContainer } from "../../cloud/large-pdf-container.ts";

export default {
  fetch(request, env) {
    return env.PDF.get(env.PDF.idFromName("synthetic-test")).fetch(request);
  },
};
