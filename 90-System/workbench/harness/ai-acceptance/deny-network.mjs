// A regression tripwire, not a sandbox for hostile code. No live transport is
// implemented by this harness, and no credentials or model URLs are accepted.
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import dns from "node:dns";
import dgram from "node:dgram";
export function denyNetwork() {
  const state = { policy: "disabled", attempted: 0, completed: 0 };
  const denied = () => { state.attempted++; const error = new Error("OUTBOUND_DISABLED"); error.code = "OUTBOUND_DISABLED"; throw error; };
  globalThis.fetch = denied;
  for (const transport of [http, https]) { transport.request = denied; transport.get = denied; }
  net.connect = denied; net.createConnection = denied; tls.connect = denied;
  dns.lookup = denied; dns.resolve = denied; dns.promises.lookup = denied; dns.promises.resolve = denied;
  dgram.createSocket = denied;
  return state;
}
