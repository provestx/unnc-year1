// Synthetic DOCX only; the reported original classroom file is not available.
import test from "node:test";
import assert from "node:assert/strict";
import { zipSync, unzipSync, strToU8 } from "fflate";
import { officeSample } from "./fixtures/stage2-dataset.mjs";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { startParserWorker } from "./fixtures/stage2-workerd.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

const api = await stage2Api(
  { after: test.after },
  {
    additionalExports:
      'export {IntakeRepository} from "./cloud/intake/repository.ts";',
  },
);
const wordNs = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const relNs = "http://schemas.openxmlformats.org/package/2006/relationships";
const officeNs =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const filename = "IBM Seminar 03 Haidilao case for students 2026-27.docx";
const escape = (s) =>
  s.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
function pagination(
  instruction = " PAGE ",
  {
    simple = false,
    footer = false,
    prefix = "w",
    namespace = wordNs,
    extra = "",
  } = {},
) {
  const parts = unzipSync(officeSample("docx"));
  const field = simple
    ? `<${prefix}:fldSimple xmlns:${prefix}="${namespace}" ${prefix}:instr="${escape(instruction)}"><w:r><w:t>7</w:t></w:r>${extra}</${prefix}:fldSimple>`
    : `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><${prefix}:instrText xmlns:${prefix}="${namespace}" xml:space="preserve">${escape(instruction)}</${prefix}:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>7</w:t></w:r>${extra}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
  if (footer) {
    parts["word/footer1.xml"] = strToU8(
      `<w:ftr xmlns:w="${wordNs}"><w:p>${field}</w:p></w:ftr>`,
    );
    parts["word/document.xml"] = strToU8(
      new TextDecoder()
        .decode(parts["word/document.xml"])
        .replace(
          "</w:body>",
          `<w:sectPr><w:footerReference xmlns:r="${officeNs}" w:type="default" r:id="footer"/></w:sectPr></w:body>`,
        ),
    );
    parts["word/_rels/document.xml.rels"] = strToU8(
      `<Relationships xmlns="${relNs}"><Relationship Id="footer" Type="${officeNs}/footer" Target="footer1.xml"/></Relationships>`,
    );
    parts["[Content_Types].xml"] = strToU8(
      new TextDecoder()
        .decode(parts["[Content_Types].xml"])
        .replace(
          "</Types>",
          '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>',
        ),
    );
  } else {
    parts["word/document.xml"] = strToU8(
      new TextDecoder()
        .decode(parts["word/document.xml"])
        .replace("</w:p>", field + "</w:p>"),
    );
  }
  return zipSync(parts);
}

test("pagination fields pass upload inspection and passive extraction without evaluating instructions or inventing pages", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw Error("Unexpected Office egress");
  });
  const base = await api.parseDocument(officeSample("docx"), filename);
  for (const instruction of [
    " PAGE ",
    "NUMPAGES",
    " SECTIONPAGES ",
    "SECTION",
    " PAGE \\* MERGEFORMAT ",
    "PAGE \\* ROMAN",
    "numpages \\* Arabic",
  ]) {
    for (const simple of [false, true])
      for (const footer of [false, true]) {
        const bytes = pagination(instruction, { simple, footer });
        assert.equal(
          api.inspectDocument(bytes, filename).byteLength,
          bytes.length,
        );
        const doc = await api.parseDocument(bytes, filename);
        assert.equal(doc.unitKind, "document");
        assert.equal(doc.pages.length, 1);
        assert.equal(
          doc.pages[0].text,
          base.pages[0].text + (footer ? "" : "7"),
        );
        assert.ok(doc.fidelity.includes("docx_not_paginated"));
      }
  }
  for (const simple of [false, true]) {
    const doc = await api.parseDocument(
      pagination("PAGE", { simple, prefix: "q" }),
      filename,
    );
    assert.equal(doc.pages[0].text, base.pages[0].text + "7");
  }
  assert.equal(fetch.mock.calls.length, 0);
});

test("local reference and date fields return only cached text", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw Error("unexpected network");
  });
  for (const instruction of [
    "DATE",
    'DATE \\@ "dd/MM/yyyy"',
    'DATE \\@ "yyyy年M月d日" \\* MERGEFORMAT',
    "CREATEDATE",
    "TITLE",
    "AUTHOR \\* MERGEFORMAT",
    "FILENAME",
    "REF _Ref123 \\h",
    "REF Chapter_One \\h \\* MERGEFORMAT",
    "PAGEREF Chapter_One \\h",
    "PAGEREF Chapter_One \\h \\* MERGEFORMAT",
    "SEQ 图 \\* ARABIC",
    "CITATION Smith2025 \\l 1033",
    "CITATION Wang2026 \\l 2052",
    'CITATION Smith2025 \\l "1033"',
    "HYPERLINK https://private.invalid/secret",
    'HYPERLINK \\l "Chapter_One"',
  ]) {
    for (const simple of [false, true]) {
      const doc = await api.parseDocument(
        pagination(instruction, { simple }),
        filename,
      );
      assert.match(doc.pages[0].text, /7$/);
    }
  }
  for (const instruction of [
    'DATE \\@ "d" INCLUDETEXT file:///secret',
    "TITLE INCLUDETEXT file:///secret",
    "REF _Ref123 INCLUDETEXT secret",
    "REF ../secret",
    "SEQ 图 \\* ARABIC INCLUDETEXT file:///secret",
    "PAGEREF Chapter_One \\h \\* MERGEFORMAT INCLUDETEXT secret",
    "CITATION Smith2025 \\l 1033 INCLUDETEXT secret",
    "CITATION Smith2025 \\l 123456",
    "CITATION Smith2025 \\x 1033",
    'HYPERLINK \\l "Chapter_One" https://example.invalid',
  ]) {
    await assert.rejects(
      api.parseDocument(pagination(instruction), filename),
      (error) => ["UNSAFE_OUTPUT", "INVALID_INPUT"].includes(error.code),
    );
  }
  assert.equal(fetch.mock.calls.length, 0);
});

test("pagination exception retains denial of other fields and active nested content", async () => {
  for (const instruction of [
    "",
    "INCLUDETEXT https://private.invalid/secret",
    "INCLUDEPICTURE file:///secret",
    "DDEAUTO cmd /c secret",
    "HYPERLINK https://private.invalid/secret INCLUDETEXT secret",
    "PAGE INCLUDETEXT secret",
    "PAGE \\* MERGEFORMAT INCLUDETEXT secret",
    "PAGE \\# secret",
    "PA",
    "GE",
    "PAGE\u0000",
  ]) {
    for (const simple of [false, true]) {
      const bytes = pagination(instruction, { simple });
      assert.throws(
        () => api.inspectDocument(bytes, filename),
        (e) => ["UNSAFE_OUTPUT", "INVALID_INPUT"].includes(e.code),
      );
      await assert.rejects(api.parseDocument(bytes, filename), (e) =>
        ["UNSAFE_OUTPUT", "INVALID_INPUT"].includes(e.code),
      );
    }
  }
  for (const extra of [
    '<w:fldSimple w:instr="INCLUDETEXT secret"/>',
    "<w:r><w:instrText>INCLUDETEXT secret</w:instrText></w:r>",
  ]) {
    await assert.rejects(
      api.parseDocument(pagination("PAGE", { simple: true, extra }), filename),
      { code: "UNSAFE_OUTPUT" },
    );
  }
  // A field exception cannot exempt an unused XML part from validation.
  const parts = unzipSync(pagination());
  parts["docProps/unused.xml"] = strToU8(
    `<w:instrText xmlns:w="${wordNs}">PAGE</w:instrText>`,
  );
  assert.throws(() => api.inspectDocument(zipSync(parts), filename), {
    code: "UNSAFE_OUTPUT",
  });
});

test("standard Word contents field exposes cached text only and still rejects extra instructions", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw Error("Unexpected Office egress");
  });
  const instruction = ' TOC \\o "1-3" \\h \\z \\u ';
  const base = await api.parseDocument(officeSample("docx"), filename);
  for (const simple of [false, true]) {
    const bytes = pagination(instruction, { simple });
    api.inspectDocument(bytes, filename);
    const result = await api.parseDocument(bytes, filename);
    assert.equal(result.pages[0].text, base.pages[0].text + "7");
    const styled = await api.parseDocument(
      pagination(instruction + '\\t "Data: 分析,1"', { simple }),
      filename,
    );
    assert.equal(styled.pages[0].text, result.pages[0].text);
    for (const bad of [
      instruction + " INCLUDETEXT secret",
      ' TOC \\o "1-3" \\h \\z \\u \\t "file:///secret" ',
      instruction + '\\t "data:text/html,secret"',
    ]) {
      await assert.rejects(
        api.parseDocument(pagination(bad, { simple }), filename),
        { code: "UNSAFE_OUTPUT" },
      );
    }
    await assert.rejects(
      api.parseDocument(
        pagination(instruction, {
          simple,
          extra: '<w:fldSimple w:instr="DDEAUTO cmd"/>',
        }),
        filename,
      ),
      { code: "UNSAFE_OUTPUT" },
    );
    const pageRef =
      '<w:r><w:fldChar w:fldCharType="begin"/><w:instrText> PAGEREF _Toc123456 \\h </w:instrText><w:fldChar w:fldCharType="separate"/><w:t>8</w:t><w:fldChar w:fldCharType="end"/></w:r>';
    const nested = await api.parseDocument(
      pagination(instruction, { simple, extra: pageRef }),
      filename,
    );
    assert.equal(nested.pages[0].text, base.pages[0].text + "78");
    for (const bad of [
      "PAGEREF _Toc123456 \\h INCLUDETEXT secret",
      "PAGEREF ../secret \\h",
      "PAGEREF _Toc123 \\h \\t file:///secret",
    ]) {
      await assert.rejects(
        api.parseDocument(
          pagination(instruction, {
            simple,
            extra: `<w:r><w:instrText>${bad}</w:instrText></w:r>`,
          }),
          filename,
        ),
        { code: "UNSAFE_OUTPUT" },
      );
    }
  }
  assert.equal(fetch.mock.calls.length, 0);
});

test("a complex contents field split across Word runs is validated as one bounded instruction", async () => {
  const source = pagination(' TOC \\o "1-3" \\h \\z \\u ');
  const split = (tail, end = true) => {
    const parts = unzipSync(source);
    let xml = new TextDecoder().decode(parts["word/document.xml"]);
    xml = xml.replace(
      " TOC \\o &quot;1-3&quot; \\h \\z \\u ",
      ` TOC \\o &quot;1-3&quot; </w:instrText></w:r><w:r><w:instrText>${tail}`,
    );
    if (!end)
      xml = xml.replace('<w:r><w:fldChar w:fldCharType="end"/></w:r>', "");
    parts["word/document.xml"] = strToU8(xml);
    return zipSync(parts);
  };
  const base = await api.parseDocument(officeSample("docx"), filename);
  const accepted = await api.parseDocument(split("\\h \\z \\u "), filename);
  assert.equal(accepted.pages[0].text, base.pages[0].text + "7");
  for (const bad of [
    "\\h \\z \\u INCLUDETEXT file:///secret",
    "\\h \\z \\u " + "x".repeat(256),
  ])
    await assert.rejects(api.parseDocument(split(bad), filename), {
      code: "UNSAFE_OUTPUT",
    });
  await assert.rejects(
    api.parseDocument(split("\\h \\z \\u ", false), filename),
    { code: "UNSAFE_OUTPUT" },
  );
  for (const field of [
    '<w:r><w:fldChar w:fldCharType="begin"/><w:fldChar w:fldCharType="begin"/><w:instrText>PAGE</w:instrText><w:fldChar w:fldCharType="separate"/><w:fldChar w:fldCharType="end"/></w:r>',
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r>',
    '<w:r><w:instrText>PAGE</w:instrText><w:fldChar w:fldCharType="end"/></w:r>',
    '<w:r><w:instrText>PAGE</w:instrText><w:fldChar w:fldCharType="separate"/></w:r>',
    '<w:r><w:fldChar w:fldCharType="begin"/><w:fldChar w:fldCharType="end"/></w:r>',
    '<w:r><w:fldChar w:fldCharType="other"/></w:r>',
    '<w:r><q:fldChar xmlns:q="https://spoof.invalid" q:fldCharType="begin"/></w:r>',
  ])
    await assert.rejects(
      api.parseDocument(
        pagination("PAGE", { simple: true, extra: field }),
        filename,
      ),
      { code: "UNSAFE_OUTPUT" },
    );
});

test("native workerd extracts pagination DOCX with zero outbound requests and recovers after refusal", async (t) => {
  const worker = await startParserWorker(t);
  const splitParts = unzipSync(pagination(' TOC \\o "1-3" \\h \\z \\u '));
  splitParts["word/document.xml"] = strToU8(
    new TextDecoder()
      .decode(splitParts["word/document.xml"])
      .replace(
        " TOC \\o &quot;1-3&quot; \\h \\z \\u ",
        " TOC \\o &quot;1-3&quot; </w:instrText></w:r><w:r><w:instrText>\\h \\z \\u ",
      ),
  );
  const split = await worker.parse(zipSync(splitParts), filename);
  assert.equal(split.status, 200, JSON.stringify(split));
  assert.equal(split.value.outboundRequests, 0);
  for (const simple of [false, true]) {
    const toc = await worker.parse(
      pagination(' TOC \\o "1-3" \\h \\z \\u ', { simple }),
      filename,
    );
    assert.equal(toc.status, 200, JSON.stringify(toc));
    assert.equal(toc.value.unitCount, 1);
    assert.equal(toc.value.outboundRequests, 0);
    const nestedToc = await worker.parse(
      pagination(' TOC \\o "1-3" \\h \\z \\u ', {
        simple,
        extra:
          '<w:r><w:fldChar w:fldCharType="begin"/><w:instrText> PAGEREF _Toc123456 \\h </w:instrText><w:fldChar w:fldCharType="separate"/><w:t>8</w:t><w:fldChar w:fldCharType="end"/></w:r>',
      }),
      filename,
    );
    assert.equal(nestedToc.status, 200, JSON.stringify(nestedToc));
    assert.equal(nestedToc.value.outboundRequests, 0);
    const good = await worker.parse(
      pagination("PAGE \\* MERGEFORMAT", { simple, footer: true }),
      filename,
    );
    assert.equal(good.status, 200, JSON.stringify(good));
    assert.equal(good.value.unitCount, 1);
    assert.equal(good.value.outboundRequests, 0);
    const bad = await worker.parse(
      pagination("INCLUDETEXT secret", { simple }),
      filename,
    );
    assert.equal(bad.status, 422);
    assert.equal(bad.value.code, "UNSAFE_OUTPUT");
  }
  assert.equal((await worker.parse(pagination(), filename)).status, 200);
});

test("D1 upload with practice disabled admits pagination DOCX, retains original bytes and replay/ownership boundaries before any AI", async (t) => {
  let models = 0;
  const f = await runtimeFixture(t, {
    api,
    runtime: "D1",
    runtimeOptions: { requestDrivenIntake: true },
    provider: {
      provider: "deepseek",
      mode: "synthetic",
      async classify() {
        models++;
        throw Error("AI forbidden");
      },
    },
    async beforeRuntime({ DB, run }) {
      for (const sql of stage3SchemaPlan("0010-owner-material-lifecycle.sql")
        .statements)
        await run(sql);
      api.bindAccountLifecycle(DB, []);
    },
    extendModules(ports, options, { DB }) {
      return api.createStage2Modules(DB, ports, {
        ...options,
        requestDrivenIntake: true,
      });
    },
  });
  const courseResponse = await f.call(ALICE, "/courses", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      name: "Synthetic IBM",
      code: "BUSIF034",
      academicYear: "2026-2027",
      term: "other",
    },
  });
  assert.equal(courseResponse.status, 200);
  const { course } = await courseResponse.json();
  const bytes = pagination("PAGE", { footer: true });
  async function upload({
    actor = ALICE,
    operationId = crypto.randomUUID(),
    file = bytes,
  } = {}) {
    const form = new FormData();
    for (const [key, value] of Object.entries({
      contractVersion: "unnc-stage2-v1",
      operationId,
      filename,
      processingMode: "automatic",
      courseId: course.courseId,
      generateExercises: "false",
    }))
      form.set(key, value);
    form.set("file", new Blob([file]), filename);
    return f.call(actor, "/intake/upload", { method: "POST", form });
  }
  const unsafe = await upload({ file: pagination("INCLUDETEXT secret") });
  assert.equal(unsafe.status, 422);
  assert.equal((await unsafe.json()).error.code, "UNSAFE_OUTPUT");
  assert.equal(f.objects.size, 0);
  assert.equal(
    (await f.DB.prepare("SELECT count(*) n FROM material_intakes").first()).n,
    0,
  );
  const operationId = crypto.randomUUID();
  const response = await upload({ operationId });
  assert.equal(response.status, 200);
  const status = await response.json();
  const record = await new api.IntakeRepository(f.DB).load(status.intakeId);
  assert.equal(record.autoProcess.generateExercises, false);
  assert.equal(record.ownerId, ALICE);
  assert.deepEqual(f.objects.get(record.original.privateStorageKey), bytes);
  assert.deepEqual(await (await upload({ operationId })).json(), status);
  assert.equal((await upload({ actor: BOB })).status, 403);
  assert.equal(
    (await f.call(BOB, `/intake/status?intakeId=${status.intakeId}`)).status,
    404,
  );
  assert.equal(f.objects.size, 1);
  assert.equal(models, 0);
});

test("local caption sequence fields preserve cached text only", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw Error("unexpected network");
  });
  for (const instruction of ["SEQ Figure", "SEQ Table \\* ARABIC"]) {
    for (const simple of [false, true]) {
      const doc = await api.parseDocument(
        pagination(instruction, { simple }),
        filename,
      );
      assert.match(doc.pages[0].text, /7$/);
    }
  }
  await assert.rejects(
    api.parseDocument(
      pagination("SEQ Figure INCLUDETEXT file:///secret"),
      filename,
    ),
  );
  assert.equal(fetch.mock.calls.length, 0);
});
