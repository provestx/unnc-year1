// Read bounded coordinator captures from disk; never execute a model request.
import fs from "node:fs";
import { denyNetwork } from "./deny-network.mjs";
import { loadProduction } from "./load-production.mjs";
import { verifyCapture } from "./captures.mjs";
const args = process.argv.slice(2);
if (args.length < 1 || args.length > 2 || args.some((arg) => arg.startsWith("--"))) throw new Error("Usage: node validate-capture.mjs /tmp/capture.json [/tmp/upstream-ocr-capture.json]");
const read = (filename) => {
  if (!fs.statSync(filename).isFile() || fs.statSync(filename).size > 128000) throw new Error("CAPTURE_TOO_LARGE");
  const bytes = fs.readFileSync(filename);
  return { bytes, text: new TextDecoder("utf8", { fatal: true }).decode(bytes) };
};
const outbound = denyNetwork();
let loaded;
try {
  const current = read(args[0]), upstream = args[1] ? read(args[1]) : null;
  loaded = await loadProduction();
  const verdict = await verifyCapture(current.text, loaded.modules, upstream);
  if (outbound.attempted !== 0) throw new Error("OUTBOUND_ATTEMPTED");
  console.log(JSON.stringify({ ...verdict, outbound }));
} catch (error) {
  console.log(JSON.stringify({ schemaVersion: "unnc-ai-capture-verdict-v1", status: "failed", errorCode: /^[A-Z_]{1,120}$/.test(error?.code ?? "") ? error.code : "INVALID_CAPTURE", provenance: "coordinator_capture_unverified", dispatchVerified: false, realModelAcceptance: "not_established", outbound }));
  process.exitCode = 1;
} finally { loaded?.cleanup(); }
