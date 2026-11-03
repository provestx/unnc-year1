// Prepare a container-capable Wrangler configuration locally. This does not
// deploy, change a production binding, enable uploads or inspect credentials.
import fs from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { patchConfig } from "./patch-production-config.mjs";
import { prepareLargeOfficeContext } from "./prepare-large-office-context.mjs";
import { prepareLargeImageContext } from "./prepare-large-image-context.mjs";

const names = ["LARGE_PDF_CONTAINER", "LARGE_OFFICE_CONTAINER", "LARGE_IMAGE_CONTAINER"];
const classes = ["LargePdfContainer", "LargeOfficeContainer", "LargeImageContainer"];
const tags = ["v2-large-pdf", "v3-large-office", "v4-large-image"];
const stop = () => { throw Error("Container release preparation failed closed"); };
const parse = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

// Compare the full normalized configuration, not just selected private fields.
// An independent production observation is still required before deployment.
export function verifyContainerPreparation(before, after) {
  if (!before || !after || !Array.isArray(before.durable_objects?.bindings) ||
      !Array.isArray(after.durable_objects?.bindings) || !Array.isArray(before.migrations) ||
      !Array.isArray(after.migrations) || !Array.isArray(after.containers) ||
      (before.containers?.length ?? 0) !== 0 ||
      before.durable_objects.bindings.some((b) => names.includes(b.name) || classes.includes(b.class_name)) ||
      before.migrations.some((m) => tags.includes(m.tag) || m.new_sqlite_classes?.some((c) => classes.includes(c))) ||
      ["LARGE_UPLOADS_ENABLED", "LARGE_OFFICE_UPLOADS_ENABLED", "LARGE_IMAGE_UPLOADS_ENABLED"].some((key) => before.vars?.[key] === "true" || after.vars?.[key] === "true")) stop();
  const stripped = structuredClone(after);
  const addedBindings = stripped.durable_objects.bindings.filter((b) => names.includes(b.name) || classes.includes(b.class_name));
  const addedMigrations = stripped.migrations.filter((m) => tags.includes(m.tag) || m.new_sqlite_classes?.some((c) => classes.includes(c)));
  if (addedBindings.length !== 3 || addedMigrations.length !== 3 || stripped.containers.length !== 3) stop();
  for (let i = 0; i < 3; i++) {
    if (!isDeepStrictEqual(addedBindings[i], { name: names[i], class_name: classes[i] }) ||
        !isDeepStrictEqual(addedMigrations[i], { tag: tags[i], new_sqlite_classes: [classes[i]] }) ||
        Object.keys(stripped.containers[i] ?? {}).sort().join(",") !== "class_name,image,image_build_context,instance_type,max_instances" ||
        stripped.containers[i]?.class_name !== classes[i] || stripped.containers[i]?.instance_type !== "basic" ||
        stripped.containers[i]?.max_instances !== 1 || typeof stripped.containers[i]?.image !== "string" ||
        typeof stripped.containers[i]?.image_build_context !== "string") stop();
  }
  stripped.durable_objects.bindings = stripped.durable_objects.bindings.filter((b) => !addedBindings.includes(b));
  stripped.migrations = stripped.migrations.filter((m) => !addedMigrations.includes(m));
  if (Object.hasOwn(before, "containers")) stripped.containers = [];
  else delete stripped.containers;
  if (!isDeepStrictEqual(stripped, before)) stop();
  return true;
}

export async function prepareContainerRelease({
  file = "dist/server/wrangler.json",
  patch = patchConfig,
  office = prepareLargeOfficeContext,
  image = prepareLargeImageContext,
} = {}) {
  // The first patch is the existing release baseline; compare it separately to
  // observed production resources before considering any actual deployment.
  patch();
  const baselineText = fs.readFileSync(file, "utf8");
  const baseline = JSON.parse(baselineText);
  let officeContext, imageContext;
  try {
    officeContext = await office();
    imageContext = await image();
    patch({ prepareLargePdfContainer: true, largeOfficeContext: officeContext, largeImageContext: imageContext });
    verifyContainerPreparation(baseline, parse(file));
    return { officeContext, imageContext, cleanup() { fs.rmSync(officeContext.directory, { recursive: true, force: true }); fs.rmSync(imageContext.directory, { recursive: true, force: true }); } };
  } catch (error) {
    fs.writeFileSync(file, baselineText);
    if (officeContext?.directory) fs.rmSync(officeContext.directory, { recursive: true, force: true });
    if (imageContext?.directory) fs.rmSync(imageContext.directory, { recursive: true, force: true });
    throw error;
  }
}
