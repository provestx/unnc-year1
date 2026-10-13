import { AcceptanceError, captureSchema, parseStrictJson, verifyDraftPolicy, verifyOcr } from "./checks.mjs";
import { manifest, hash, fixtureBytes, inputFor, expectedFor } from "./suite-data.mjs";

export async function verifyCapture(rawCapture, modules, upstream = null) {
  const parsed = captureSchema.safeParse(parseStrictJson(rawCapture));
  if (!parsed.success) throw new AcceptanceError("INVALID_CAPTURE");
  const capture = parsed.data;
  if (capture.transport.usage.outputTokens > (capture.operation === "ocr" ? 512 : 1024)) throw new AcceptanceError("CAPTURE_OUTPUT_LIMIT_EXCEEDED");
  const asset = manifest.assets.find((a) => a.id === capture.fixtureId);
  if (!asset || asset.sha256 !== capture.fixtureSha256) throw new AcceptanceError("CAPTURE_FIXTURE_MISMATCH");
  fixtureBytes(asset);
  if (asset.cleanliness === "blocked_flattened_notes") throw new AcceptanceError("FLATTENED_NOTES_BLOCKED");
  if (capture.operation === "ocr") {
    if (asset.id !== "png-printed" || capture.transport.inputSourceSha256 !== asset.sha256 || capture.transport.upstreamOcrCaptureSha256 !== null || upstream !== null) throw new AcceptanceError("INVALID_OCR_CAPTURE_BINDING");
    verifyOcr(capture.rawOutput, asset.pages[0].text);
  } else {
    let input;
    if (asset.sourceUnit === "image") {
      if (!upstream) throw new AcceptanceError("MISSING_UPSTREAM_OCR_BINDING");
      if (!(upstream.bytes instanceof Uint8Array) || upstream.bytes.byteLength > 128000) throw new AcceptanceError("INVALID_UPSTREAM_OCR_CAPTURE");
      if (hash(upstream.bytes) !== capture.transport.upstreamOcrCaptureSha256) throw new AcceptanceError("MISSING_UPSTREAM_OCR_BINDING");
      let upstreamText;
      try { upstreamText = new TextDecoder("utf8", { fatal: true }).decode(upstream.bytes); }
      catch { throw new AcceptanceError("INVALID_UPSTREAM_OCR_CAPTURE"); }
      if (upstream.text !== undefined && upstream.text !== upstreamText) throw new AcceptanceError("INVALID_UPSTREAM_OCR_CAPTURE");
      const original = captureSchema.safeParse(parseStrictJson(upstreamText));
      if (!original.success || original.data.operation !== "ocr" || original.data.fixtureId !== asset.id) throw new AcceptanceError("INVALID_UPSTREAM_OCR_CAPTURE");
      await verifyCapture(upstreamText, modules);
      const actual = verifyOcr(original.data.rawOutput, asset.pages[0].text);
      input = inputFor(asset, [{ page: 1, text: actual.text }]);
    } else {
      if (capture.transport.upstreamOcrCaptureSha256 !== null || upstream !== null) throw new AcceptanceError("UNEXPECTED_UPSTREAM_OCR");
      if (asset.mediaType === "text/plain") input = inputFor(asset);
      else {
        const document = await modules.parsing.parseDocument(fixtureBytes(asset), asset.path, { loadPdfJs: async () => modules.pdfjs });
        input = inputFor(asset, document.pages);
      }
    }
    if (capture.transport.inputSourceSha256 !== hash(JSON.stringify(input.extractedPages))) throw new AcceptanceError("CAPTURE_INPUT_HASH_MISMATCH");
    const draft = await modules.validation.draftValidator.validate(parseStrictJson(capture.rawOutput), input);
    verifyDraftPolicy(draft, expectedFor(asset));
  }
  // Refs/hashes in a file are assertions, not authenticated transport evidence.
  return { schemaVersion: "unnc-ai-capture-verdict-v1", fixtureId: asset.id, fixtureSha256: asset.sha256, operation: capture.operation, status: "passed", provenance: "coordinator_capture_unverified", dispatchVerified: false, realModelAcceptance: "not_established" };
}
