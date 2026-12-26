// Exercise owned, archived Office sources through the local native Worker.
// No external model dispatch. The chart and all text are synthetic.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { startNativeFixture } from "./native-fixture.mjs";
import { examMaterials } from "./exam-live-materials.mjs";

async function largeCourse(page, course) {
  const image = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 1450;
    c.height = 1024;
    const g = c.getContext("2d");
    const pixels = g.createImageData(c.width, c.height);
    for (let y = 0; y < c.height; y++)
      for (let x = 0; x < c.width; x++) {
        const index = 4 * (x + c.width * y);
        // A fine-grained synthetic field with three distinct scales.
        const z = Math.sin((x * x - y * y) / 203) + Math.sin((x + y) / 11);
        pixels.data[index] = 128 + 60 * z;
        pixels.data[index + 1] = 128 + 100 * Math.sin((x * y) / 303);
        pixels.data[index + 2] = 128 + 100 * Math.cos(z + x / 27);
        pixels.data[index + 3] = 255;
      }
    g.putImageData(pixels, 0, 0);
    return c.toDataURL("image/png").split(",")[1];
  });
  const parts = unzipSync(course.bytes);
  const slide = "ppt/slides/slide2.xml";
  const text =
    course.slides[1] +
    " " +
    Array.from(
      { length: 150 },
      (_, i) =>
        "Case " + (i + 1) + ": slope 2 with an intercept of " + (i + 1) + ".",
    ).join(" ") +
    " 最后一行。";
  course.slides[1] = text;
  parts[slide] = strToU8(
    strFromU8(parts[slide])
      .replace("</a:t>", text.slice(text.indexOf(" Case 1:")) + "</a:t>")
      .replace(
        "</p:sld>",
        '<p:pic><p:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="field"/></p:blipFill></p:pic></p:sld>',
      ),
  );
  parts["ppt/media/field.png"] = Buffer.from(image, "base64");
  parts["ppt/slides/_rels/slide2.xml.rels"] = strToU8(
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="field" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/field.png"/></Relationships>',
  );
  parts["[Content_Types].xml"] = strToU8(
    strFromU8(parts["[Content_Types].xml"]).replace(
      "</Types>",
      '<Default Extension="png" ContentType="image/png"/></Types>',
    ),
  );
  course.bytes = zipSync(parts);
  assert.ok(course.bytes.length > 2 * 1024 * 1024);
}
const f = await startNativeFixture({ exams: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
});
let failed = true;
try {
  const page = await browser.newPage({ viewport: { width: 320, height: 810 } });
  const { files, code, name } = examMaterials("math", "mock");
  await largeCourse(page, files[1]);
  await f.login(page, "native_alice");
  const context = page.context();
  const other = await browser.newPage();
  await f.login(other, "native_bob");
  const selected = [];
  let courseId;
  for (const [i, file] of files.entries()) {
    const result = await f.seedLearning(context, {
      ...file,
      code,
      name,
      reuseCourse: i > 0,
    });
    courseId = result.confirmationInput.classification.courseId;
    const id = result.materialVersionId;
    console.log(file.filename, file.bytes.length, "bytes");
    selected.push({ role: file.role, versionId: id });
    for (const [j, slide] of file.slides.entries()) {
      const url =
        "/api/local/v2/exams?" +
        new URLSearchParams({ preview: id, courseId, page: j + 1 });
      const r = await f.api(context, url);
      assert.equal(r.status(), 200);
      const { preview } = await r.json();
      assert.equal(preview.title, file.filename);
      assert.equal(preview.unit, "slide");
      assert.equal(preview.page, j + 1);
      assert.equal(preview.text.length, slide.length);
      assert.equal(preview.text, slide);
      const denied = await f.api(other.context(), url);
      assert.ok([403, 404].includes(denied.status()));
      assert.ok(!(await denied.text()).includes(file.filename));
    }
  }
  await page.goto(f.url + "/exams");
  for (const file of files) {
    const row = page.locator(".exam-item").filter({ hasText: file.filename });
    await row.getByRole("checkbox").check();
    await row.getByLabel("资料用途").selectOption(file.role);
  }
  const row = page.locator(".exam-item").filter({ hasText: files[1].filename });
  await row.getByRole("button", { name: "预览" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "下一页" }).click();
  await dialog.getByText(/最后一行。/).waitFor();
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  const [r] = await Promise.all([
    page.waitForResponse(
      (r) =>
        r.url().endsWith("/v2/exams") &&
        r.request().method() === "POST" &&
        r.request().postDataJSON().action === "create",
    ),
    page.getByRole("button", { name: "分析范围与蓝图" }).click(),
  ]);
  const { batch } = await r.json();
  assert.deepEqual(batch.input.sources, selected);
  assert.ok(
    batch.sources.every(
      (s) => s.total === 3 && s.used === 3 && !s.partial && !s.missing,
    ),
  );
  await page.getByRole("button", { name: "确认生成 1 套" }).waitFor();
  await page.locator(".exam-citations summary").first().click();
  await page.getByText(/Case 150: slope 2/).waitFor();
  console.log(
    "Verified",
    files[1].slides[1].length,
    "characters, including the last cited sentence in the confirmed scope.",
  );
  assert.ok(
    fs
      .readFileSync(path.join(f.temp, "worker.log"), "utf8")
      .includes("SYNTHETIC_MODEL_SEND unnc-exams-v1"),
  );
  console.log(
    "6 verified slides, 6 foreign reads denied, selected roles and full excerpts preserved.",
  );
  failed = false;
} finally {
  await browser.close();
  await f.close({ failed });
}
