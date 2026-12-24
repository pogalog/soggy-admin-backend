"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { PDFDocument } = require("pdf-lib");
const { inspectPdf } = require("../src/handlers/adminDigitalAssetsHandler");

test("accepts a readable PDF with at least one page", async () => {
  const document = await PDFDocument.create();
  document.addPage([400, 600]);
  const bytes = Buffer.from(await document.save());

  assert.deepEqual(await inspectPdf(bytes), { pageCount: 1 });
});

test("rejects bytes that are not a readable PDF", async () => {
  await assert.rejects(
    () => inspectPdf(Buffer.from("not a pdf")),
    /Unable to read PDF/
  );
});
