// No external requests: synthetic R2, local configuration and fixed public URLs.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  invitationOrigin,
  fileEntryRedirect,
  isStudyOrigin,
  primaryOrigin,
  legacyOrigin,
} from "../lib/study-sites.mjs";
import { DEFAULT_ORIGIN } from "../scripts/password-reset.mjs";
import { productionOrigin } from "../scripts/release-backup.mjs";
import { patchConfig } from "../scripts/patch-production-config.mjs";
import fileService from "../../inscpvp/worker.mjs";

const hosts = ["salistudy.com", "unncstudy.online"];
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const filePath = "/public/inscpvp";
test("invites stay on the issuing site and reset CLI uses the primary domain", () => {
  assert.equal(DEFAULT_ORIGIN, "https://salistudy.com");
  assert.equal(productionOrigin, DEFAULT_ORIGIN);
  for (const domain of [...hosts, "an.unncstudy.online"]) {
    const origin = "https://" + domain;
    assert.equal(isStudyOrigin(origin), hosts.includes(domain));
    assert.equal(invitationOrigin(origin, false), origin);
  }
  for (const other of [
    "https://salistudy.com.invalid",
    "https://salistudy.com:8000",
    "http://salistudy.com",
    "https://www.salistudy.com",
    "https://unncstudy.online.invalid",
  ]) {
    assert.equal(isStudyOrigin(other), false);
    assert.equal(invitationOrigin(other, false), primaryOrigin);
  }
  assert.equal(
    invitationOrigin("http://localhost:5432", true),
    "http://localhost:5432",
  );
});
test("full deployment retains the two apex domains and an zone route with no scheduled triggers", (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "study-site-config-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const configPath = path.join(directory, "worker.json");
  const settingsPath = path.join(directory, "settings.json");
  const base = {
    assets: { directory: "../client" },
    d1_databases: [{ binding: "DB", database_id: "fixture" }],
    r2_buckets: [{ binding: "MATERIAL_ORIGINALS", bucket_name: "fixture" }],
    durable_objects: {
      bindings: [{ name: "ROUTINE_FIRE", class_name: "RoutineFire" }],
    },
    vars: {
      MODEL_PROVIDER: "deepseek",
      EMAIL_FROM: "noreply@unncstudy.online",
      EMAIL_VERIFICATION_ENABLED: "true",
    },
    send_email: [
      { name: "EMAIL", allowed_sender_addresses: ["noreply@unncstudy.online"] },
    ],
  };
  const actual = read(new URL("../data/cloud-settings.json", import.meta.url));
  assert.equal(actual.domain, hosts[0]);
  assert.equal(actual.legacy_domain, hosts[1]);
  const patch = (settings, extra = {}) => {
    writeFileSync(configPath, JSON.stringify({ ...base, ...extra }));
    writeFileSync(
      settingsPath,
      JSON.stringify({ ...settings, database_id: "fixture" }),
    );
    patchConfig({ configPath, settingsPath });
    return read(configPath);
  };
  for (const settings of [actual, { domain: hosts[1] }]) {
    const config = patch(settings);
    assert.equal(config.name, "unncstudy-workbench");
    assert.deepEqual(config.routes, [
      { pattern: "salistudy.com", custom_domain: true },
      { pattern: "unncstudy.online", custom_domain: true },
      { pattern: "an.unncstudy.online/*", zone_name: "unncstudy.online" },
    ]);
    assert.deepEqual(config.triggers, { crons: [] });
    assert.equal(config.queues, undefined);
    assert.deepEqual(config.d1_databases, base.d1_databases);
    assert.deepEqual(config.r2_buckets, base.r2_buckets);
    assert.deepEqual(config.durable_objects, base.durable_objects);
    assert.deepEqual(config.send_email, base.send_email);
    assert.deepEqual(config.vars, { ...base.vars, ACCOUNTS_ENABLED: "true" });
    assert.equal(config.keep_vars, true);
    for (const crons of [
      [],
      ["30,50 14 * * *", "10 15 * * *"],
      ["* * * * *"],
    ]) {
      const repaired = patch(settings, {
        route: "stale.invalid/*",
        triggers: { crons },
      });
      assert.deepEqual(repaired, config);
      patchConfig({ configPath, settingsPath });
      assert.deepEqual(read(configPath), config);
    }
  }
  const empty = { producers: [], consumers: [] };
  assert.deepEqual(patch(actual, { queues: empty }).queues, empty);
  const producer = { binding: "OLD_QUEUE", queue: "old" };
  const consumer = { queue: "old" };
  for (const stale of [
    { queues: { producers: [producer] } },
    { queues: { consumers: [consumer] } },
    { queues: { producers: {}, consumers: [] } },
    { queues: [producer] },
    { queues: null },
    { env: { production: { queues: { consumers: [consumer] } } } },
    { unsafe: { bindings: [{ type: "queue", name: "OLD_QUEUE" }] } },
  ]) {
    const original = { ...base, ...stale };
    for (const approve1_0Bindings of [false, true]) {
      writeFileSync(configPath, JSON.stringify(original));
      assert.throws(
        () => patchConfig({ configPath, settingsPath, approve1_0Bindings }),
        /Queues must remain empty/,
      );
      assert.deepEqual(read(configPath), original);
    }
  }
  assert.deepEqual(patch({ domain: "candidate.invalid" }).routes, [
    { pattern: "candidate.invalid", custom_domain: true },
  ]);
  for (const domain of [
    "an.unncstudy.online",
    "www.salistudy.com",
    "an.salistudy.com",
    "*.salistudy.com",
  ]) {
    assert.throws(() => patch({ domain }), /domain pair/);
    assert.deepEqual(read(configPath), base);
  }
  for (const legacy_domain of [undefined, "untrusted.invalid", hosts[0]])
    assert.throws(
      () => patch({ domain: hosts[0], legacy_domain }),
      /domain pair/,
    );
});
test("file Worker uses an exact path and descendants on both sites without sharing device secrets", async () => {
  const cfg = read(new URL("../../inscpvp/wrangler.json", import.meta.url));
  assert.equal(cfg.name, "unncstudy-inscpvp");
  assert.deepEqual(
    cfg.routes,
    hosts.flatMap((zone_name) =>
      ["", "/*"].map((suffix) => ({
        pattern: "https://" + zone_name + filePath + suffix,
        zone_name,
      })),
    ),
  );
  assert.deepEqual(cfg.r2_buckets, [
    { binding: "FILES", bucket_name: "unncstudy-inscpvp" },
  ]);
  const device = crypto.randomUUID();
  const owner = btoa(
    String.fromCharCode(
      ...new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(device)),
      ),
    ),
  );
  const object = {
    key: "0001",
    customMetadata: { owner, name: "fixture.bin" },
    size: 1,
  };
  const env = {
    FILES: {
      head: async (k) => (k === object.key ? object : null),
      get: async (k) => (k === object.key ? { ...object, body: "x" } : null),
      list: async () => ({ objects: [object], truncated: false }),
    },
  };
  for (const origin of [primaryOrigin, legacyOrigin]) {
    const call = (suffix, init) =>
      fileService.fetch(new Request(origin + filePath + suffix, init), env);
    for (const suffix of ["", "/"]) {
      const page = await call(suffix);
      assert.equal(page.status, 200);
      assert.match(await page.text(), /inscpvp-device/);
    }
    assert.equal((await call("/0001")).status, 200);
    assert.equal((await (await call("/files")).json())[0].canDelete, false);
    assert.equal(
      (
        await (await call("/files", { headers: { "X-Device": device } })).json()
      )[0].canDelete,
      true,
    );
    for (const [suffix, method] of [
      ["/files", "POST"],
      ["/0001", "DELETE"],
    ]) {
      const denied = await call(suffix, {
        method,
        headers: {
          Origin: origin === primaryOrigin ? legacyOrigin : primaryOrigin,
          "X-Device": device,
        },
      });
      assert.equal(denied.status, 403);
      assert.equal(denied.headers.has("access-control-allow-origin"), false);
    }
    assert.equal(
      (
        await call("/0001", {
          method: "DELETE",
          headers: { Origin: origin, "X-Device": crypto.randomUUID() },
        })
      ).status,
      403,
    );
  }
});

test("bare file links preserve duplicate parameters and never reflect Host, redirect twice or replay writes", async () => {
  const query = "?download=1&name=x%2Fy&name=a+b&empty=";
  const origin = primaryOrigin;
  assert.equal(fileEntryRedirect(new URL(origin + filePath), "GET"), null);
  for (const method of ["GET", "HEAD"]) {
    for (const protocol of ["http", "https"]) {
      const url = new URL(origin.replace("https", protocol) + filePath + query);
      const response = fileEntryRedirect(url, method);
      assert.equal(response.status, protocol === "http" ? 308 : 302);
      assert.equal(
        response.headers.get("Location"),
        primaryOrigin + filePath + "/" + query,
      );
      assert.match(response.headers.get("Cache-Control"), /no-store/);
      const next = new URL(response.headers.get("Location"));
      assert.equal(fileEntryRedirect(next, method), null);
      const page = await fileService.fetch(new Request(next), {});
      assert.equal(page.status, 200);
      assert.match(await page.text(), /inscpvp-device/);
    }
  }
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
    assert.equal(
      fileEntryRedirect(new URL(origin + filePath + query), method),
      null,
    );
  for (const path of ["/files", "/verify", "/0123", "extra", "/"])
    assert.equal(
      fileEntryRedirect(new URL(origin + filePath + path + query), "GET"),
      null,
    );
  for (const origin of [
    legacyOrigin,
    "https://an.unncstudy.online",
    "http://an.unncstudy.online",
    "http://unncstudy.online",
    "https://unknown.invalid",
    "https://salistudy.com.invalid",
    "https://salistudy.com:8443",
    "http://localhost",
  ])
    assert.equal(
      fileEntryRedirect(new URL(origin + filePath + query), "GET"),
      null,
    );
});
