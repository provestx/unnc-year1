// Generates only synthetic inputs and private local image contexts.
import fs from "node:fs";
import path from "node:path";
import { randomFillSync, createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import sharp from "sharp";
import { unzipSync, zipSync } from "fflate";
import { officeSample } from "../fixtures/stage2-dataset.mjs";
import { prepareLargeOfficeContext } from "../../scripts/prepare-large-office-context.mjs";
import { prepareLargeImageContext } from "../../scripts/prepare-large-image-context.mjs";
const out = path.resolve(process.argv[2]);
if (!fs.statSync(out).isDirectory())
  throw Error("synthetic output directory required");
const office = await prepareLargeOfficeContext(),
  image = await prepareLargeImageContext();
const parts = unzipSync(officeSample("docx")),
  target = 100_000_000;
parts["word/media/synthetic.jpg"] = new Uint8Array(target - 10_000).fill(31);
let docx = zipSync(parts, { level: 0 });
parts["word/media/synthetic.jpg"] = new Uint8Array(
  parts["word/media/synthetic.jpg"].length + target - docx.length,
).fill(31);
docx = zipSync(parts, { level: 0 });
if (docx.length !== target) throw Error("synthetic Office size");
fs.writeFileSync(path.join(out, "synthetic.docx"), docx);
const pixels = randomFillSync(Buffer.allocUnsafe(6000 * 5500 * 3));
const raw = await sharp(pixels, {
  raw: { width: 6000, height: 5500, channels: 3 },
})
  .png({ compressionLevel: 0 })
  .toBuffer();
const extra = target - raw.length,
  end = raw.length - 12;
if (extra < 12 || extra >= 8 * 1024 * 1024) throw Error("synthetic image size");
const png = Buffer.alloc(target);
raw.copy(png, 0, 0, end);
png.writeUInt32BE(extra - 12, end);
png.write("aaAa", end + 4, "ascii");
png.writeUInt32BE(
  crc32(png.subarray(end + 4, end + extra - 4)),
  end + extra - 4,
);
raw.copy(png, end + extra, end);
fs.writeFileSync(path.join(out, "synthetic.png"), png);
const config = {
  name: "unnc-synthetic-formats",
  main: path.resolve("tests/container-smoke/format-worker.mjs"),
  compatibility_date: "2026-05-15",
  containers: [
    {
      class_name: "OfficeContainer",
      image: path.join(office.directory, "Dockerfile"),
      image_build_context: office.directory,
      max_instances: 1,
    },
    {
      class_name: "ImageContainer",
      image: path.join(image.directory, "Dockerfile"),
      image_build_context: image.directory,
      max_instances: 1,
    },
  ],
  durable_objects: {
    bindings: [
      { name: "OFFICE", class_name: "OfficeContainer" },
      { name: "IMAGE", class_name: "ImageContainer" },
    ],
  },
  migrations: [
    { tag: "v1", new_sqlite_classes: ["OfficeContainer", "ImageContainer"] },
  ],
};
fs.writeFileSync(path.join(out, "wrangler.json"), JSON.stringify(config));
fs.writeFileSync(
  path.join(out, "hashes.json"),
  JSON.stringify({
    docx: createHash("sha256").update(docx).digest("hex"),
    png: createHash("sha256").update(png).digest("hex"),
    officeContext: office.directory,
    imageContext: image.directory,
  }),
);
