import { IntakeError } from "../../lib/intake/errors";

export type OcrStep = "assets" | "context" | "document" | "init" | "page" | "save";

// Persist fixed enums only. Playwright exceptions may contain document text,
// URLs or remote session details and must never enter the record or logs.
function category(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (/integrity failure/.test(message)) return "digest";
  if (/engine size/.test(message)) return "size";
  if (/engine unavailable/.test(message)) return "http";
  if (/Content Security Policy|unsafe-eval/i.test(message)) return "csp";
  if (/not defined|not a function/i.test(message)) return "missing_symbol";
  if (/WebAssembly|wasm|CompileError/i.test(message)) return "wasm";
  if (/timeout|timed out/i.test(message)) return "timeout";
  if (/closed|disconnected/i.test(message)) return "closed";
  if (/subrequest|connections/i.test(message)) return "subrequest";
  if (/illegal invocation/i.test(message)) return "receiver";
  if (/different request|I\/O context/i.test(message)) return "context";
  if (/redirect value|RequestInitializer/i.test(message)) return "options";
  if (/fetch failed/i.test(message)) return "fetch_failed";
  if (/network|fetch|Failed to load/i.test(message)) return "network";
  if (/memory|heap/i.test(message)) return "memory";
  if (/serialization|serialize|structured clone/i.test(message)) return "serialization";
  if (/too large|message size/i.test(message)) return "transport_size";
  if (/RangeError/.test(message)) return "range";
  return "unknown";
}
export class OcrStepError extends IntakeError {
  readonly detail: string;
  constructor(step: OcrStep, error: unknown) {
    super("UNAVAILABLE", 503, true,
      step === "assets" || step === "init" ? "parser_engine" : "parser_render");
    this.detail = step + "." + category(error);
  }
}
