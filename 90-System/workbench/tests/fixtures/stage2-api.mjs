import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

export async function stage2Api(
  t,
  { additionalExports = "", syntheticParallelEnabled = false } = {},
) {
  const app = path.resolve(import.meta.dirname, "../..");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage2-api-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const require = createRequire(path.join(app, "package.json"));
  const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  );
  await build({
    stdin: {
      contents:
        additionalExports +
        'export {cloudRequest} from "./cloud/handler.ts"; export * from "./cloud/stage2-runtime.ts"; export * from "./cloud/stage2-modules.ts"; export * from "./lib/intake/parsing.ts"; export {bytesHash,requestHash} from "./lib/intake/primitives.ts"; export {D1DraftAttemptLedger} from "./cloud/intake/ledger.ts"; export {validateCleanManifest} from "./lib/materials/cleaning.ts"; export {emptyAccountData,tokenHash,hashPassword,resolveAccountIdentity} from "./cloud/accounts.ts"; export {createLearningModel} from "./cloud/learning/model.ts"; export {strictGradeValidator} from "./lib/learning/validation.ts"; export {createSyntheticLearningBudget} from "./cloud/learning/budget-bridge.ts"; export {createIdentityNamePolicy} from "./lib/access/identity-names.ts"; export {bindAccountNamePolicy} from "./cloud/access/account-names.ts"; export {createIdentityPort} from "./cloud/access/identity.ts"; export * from "./cloud/intake/budget.ts"; export * from "./cloud/access/legacy-owner.ts"; export * from "./cloud/access/account-lifecycle.ts"; export * from "./cloud/access/release-maintenance.ts"; export * from "./cloud/access/owner-rollback.ts"; export * from "./lib/access/owner-rollback.ts";',
      resolveDir: app,
      loader: "ts",
    },
    outfile: path.join(temp, "api.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    plugins: [
      {
        name: "unregistered-routine",
        setup(b) {
          // Only the disposable bundled fixture enables the experimental path.
          // Production source remains fail-closed until cutover is proven.
          if (syntheticParallelEnabled)
            b.onLoad({ filter: /automatic-runner-lease\.ts$/ }, (args) => {
              const original = fs.readFileSync(args.path, "utf8");
              const closed =
                "export function parallelIntakeRolloutReady(): boolean {\n  return false;\n}";
              if (!original.includes(closed))
                throw Error("Missing fail-closed guard");
              return {
                contents: original.replace(
                  closed,
                  closed.replace("return false", "return true"),
                ),
                loader: "ts",
              };
            });
          b.onResolve({ filter: /^pdfjs-dist\// }, (args) => ({
            path: require.resolve(args.path),
            external: true,
          }));
          b.onResolve({ filter: /^cloudflare:workers$/ }, () => ({
            path: "worker-base",
            namespace: "synthetic",
          }));
          b.onLoad({ filter: /.*/, namespace: "synthetic" }, () => ({
            contents: "export class DurableObject {}",
          }));
        },
      },
    ],
  });
  return import(pathToFileURL(path.join(temp, "api.mjs")));
}
