// Local synthetic harness only. Do not deploy.
export {
  LargeOfficeContainer as OfficeContainer,
  LargeImageContainer as ImageContainer,
} from "../../cloud/large-pdf-container.ts";
export default {
  fetch(request, env) {
    const kind =
      request.headers.get("x-source-kind") ??
      new URL(request.url).searchParams.get("kind");
    const namespace =
      kind === "docx" || kind === "pptx"
        ? env.OFFICE
        : kind === "png" || kind === "jpeg"
          ? env.IMAGE
          : null;
    return namespace
      ? namespace.get(namespace.idFromName("synthetic-only")).fetch(request)
      : new Response("invalid", { status: 400 });
  },
};
