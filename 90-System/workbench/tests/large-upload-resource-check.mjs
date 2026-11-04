import test from "node:test";
import assert from "node:assert/strict";
import {
  inspectLargeUploadResourceBindings,
  compareLargeUploadBindingTransition,
} from "../scripts/large-upload-resource-check.mjs";

const configured = () => ({
  resources: {
    bindings: [
      {
        name: "LARGE_PDF_CONTAINER",
        type: "durable_object_namespace",
        class_name: "LargePdfContainer",
        namespace_id: "synthetic-pdf",
      },
      {
        name: "LARGE_OFFICE_CONTAINER",
        type: "durable_object_namespace",
        class_name: "LargeOfficeContainer",
        namespace_id: "synthetic-office",
      },
      {
        name: "LARGE_IMAGE_CONTAINER",
        type: "durable_object_namespace",
        class_name: "LargeImageContainer",
        namespace_id: "synthetic-image",
      },
      { name: "LARGE_UPLOADS_ENABLED", type: "plain_text", text: "true" },
      {
        name: "LARGE_OFFICE_UPLOADS_ENABLED",
        type: "plain_text",
        text: "true",
      },
      { name: "LARGE_IMAGE_UPLOADS_ENABLED", type: "plain_text", text: "true" },
      {
        name: "UNRELATED_SECRET",
        type: "secret_text",
        text: "SYNTHETIC_PRIVATE_VALUE",
      },
    ],
  },
});

test("reports missing resources without reading or exposing unrelated values", () => {
  const result = inspectLargeUploadResourceBindings({
    resources: { bindings: [configured().resources.bindings.at(-1)] },
  });
  assert.equal(result.workerMetadataReady, false);
  assert.equal(result.provesContainerHealth, false);
  assert.deepEqual(
    result.bindings.map((item) => item.present),
    [false, false, false],
  );
  assert.doesNotMatch(JSON.stringify(result), /SYNTHETIC_PRIVATE_VALUE/);
});

test("requires exact classes, namespaces and all three switches", () => {
  const version = configured(),
    result = inspectLargeUploadResourceBindings(version);
  assert.equal(result.bindingsReady, true);
  assert.equal(result.switchesDisabled, false);
  assert.equal(result.workerMetadataReady, true);
  assert.equal(result.provesContainerHealth, false);
  version.resources.bindings[1].class_name = "OtherContainer";
  version.resources.bindings[2].namespace_id = "";
  version.resources.bindings[5].text = "false";
  const changed = inspectLargeUploadResourceBindings(version);
  assert.equal(changed.workerMetadataReady, false);
  assert.deepEqual(
    changed.bindings.map((item) => item.matches),
    [true, false, false],
  );
  assert.deepEqual(
    changed.flags.map((item) => item.enabled),
    [true, true, false],
  );
  const aliased = configured();
  aliased.resources.bindings[1].namespace_id =
    aliased.resources.bindings[0].namespace_id;
  assert.equal(
    inspectLargeUploadResourceBindings(aliased).workerMetadataReady,
    false,
  );
  const otherWorker = configured();
  otherWorker.resources.bindings[0].script_name = "unrelated-worker";
  assert.equal(
    inspectLargeUploadResourceBindings(otherWorker).workerMetadataReady,
    false,
  );
});

test("separately reports verified bindings with switches safely off", () => {
  const version = configured();
  version.resources.bindings = version.resources.bindings.filter(
    (item) => item.name !== "LARGE_IMAGE_UPLOADS_ENABLED",
  );
  for (const item of version.resources.bindings)
    if (item.name.endsWith("UPLOADS_ENABLED")) item.text = "false";
  let result = inspectLargeUploadResourceBindings(version);
  assert.equal(result.bindingsReady, true);
  assert.equal(result.switchesDisabled, true);
  assert.equal(result.workerMetadataReady, false);
  assert.equal(result.provesContainerHealth, false);
  version.resources.bindings.find(
    (item) => item.name === "LARGE_UPLOADS_ENABLED",
  ).text = "invalid";
  result = inspectLargeUploadResourceBindings(version);
  assert.equal(result.switchesDisabled, false);
  assert.equal(result.workerMetadataReady, false);
  assert.doesNotMatch(JSON.stringify(result), /SYNTHETIC_PRIVATE_VALUE/);
});

test("rejects ambiguous or invalid Worker version metadata", () => {
  const version = configured();
  version.resources.bindings.push({ ...version.resources.bindings[0] });
  assert.throws(() => inspectLargeUploadResourceBindings(version));
  assert.throws(() => inspectLargeUploadResourceBindings({ resources: {} }));
});

test("compares existing bindings and coordinates without exposing values", () => {
  const before = {
    resources: {
      bindings: [
        {
          name: "DB",
          type: "d1",
          database_id: "synthetic-db",
          id: "synthetic-id",
        },
        {
          name: "ORIGINALS",
          type: "r2_bucket",
          bucket_name: "synthetic-bucket",
        },
        {
          name: "SECRET",
          type: "secret_text",
          text: "SYNTHETIC_PRIVATE_VALUE",
        },
      ],
    },
  };
  const after = configured();
  after.resources.bindings = [
    ...structuredClone(before.resources.bindings),
    ...after.resources.bindings.filter(
      (row) => row.name !== "UNRELATED_SECRET",
    ),
  ];
  for (const item of after.resources.bindings)
    if (item.name.endsWith("UPLOADS_ENABLED")) item.text = "false";
  let result = compareLargeUploadBindingTransition(before, after);
  assert.deepEqual(result, {
    noUnexpectedAdditions: true,
    existingNamesAndTypesRetained: true,
    knownResourceCoordinatesRetained: true,
    bindingsReady: true,
    switchesDisabled: true,
    secretValuesVerified: false,
    containerHealthVerified: false,
  });
  assert.doesNotMatch(
    JSON.stringify(result),
    /SYNTHETIC_PRIVATE_VALUE|synthetic-bucket|synthetic-db/,
  );
  after.resources.bindings.find((row) => row.name === "ORIGINALS").bucket_name =
    "wrong";
  after.resources.bindings.push({ name: "UNEXPECTED", type: "service" });
  result = compareLargeUploadBindingTransition(before, after);
  assert.equal(result.knownResourceCoordinatesRetained, false);
  assert.equal(result.noUnexpectedAdditions, false);
  after.resources.bindings = after.resources.bindings.filter(
    (row) => row.name !== "SECRET",
  );
  assert.equal(
    compareLargeUploadBindingTransition(before, after)
      .existingNamesAndTypesRetained,
    false,
  );
});
