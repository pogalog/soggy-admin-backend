"use strict";

const { createHash, randomUUID } = require("node:crypto");
const { PDFDocument } = require("pdf-lib");
const { env } = require("../config/env");
const { parseMultipartForm, withStatusError } = require("../lib/multipart");
const { deleteObject, uploadBuffer } = require("../lib/storageClient");
const {
  archiveProductDigitalAsset,
  createProductDigitalAsset,
  listProductDigitalAssets
} = require("../models/digitalAssetModel");

function readSingleFieldValue(value) {
  if (Array.isArray(value)) {
    return readSingleFieldValue(value[0]);
  }
  return typeof value === "string" ? value.trim() : "";
}

function normalizePathSegment(value, fallback) {
  const normalized = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return normalized || fallback;
}

function ensurePdf(file) {
  if (!file || !file.buffer || file.buffer.length === 0) {
    throw withStatusError("Uploaded PDF is empty", 400);
  }
  const contentType = String(file.mimeType || "").toLowerCase();
  const fileName = String(file.fileName || "");
  const hasPdfSignature = file.buffer.subarray(0, 5).toString("ascii") === "%PDF-";
  if (
    contentType !== "application/pdf" ||
    !fileName.toLowerCase().endsWith(".pdf") ||
    !hasPdfSignature
  ) {
    throw withStatusError("Digital assets must be valid PDF files", 415);
  }
}

async function inspectPdf(buffer) {
  try {
    const document = await PDFDocument.load(buffer, {
      updateMetadata: false
    });
    const pageCount = document.getPageCount();
    if (pageCount < 1) {
      throw new Error("PDF does not contain any pages");
    }
    return { pageCount };
  } catch (error) {
    const message =
      error && error.name === "EncryptedPDFError"
        ? "Password-protected or encrypted PDFs cannot be personalized"
        : `Unable to read PDF: ${error.message}`;
    throw withStatusError(message, 422);
  }
}

function defaultPersonalizationConfig(fields) {
  const requestedMode = readSingleFieldValue(fields.personalizationMode);
  const mode = ["license_page_footer", "license_page", "footer"].includes(requestedMode)
    ? requestedMode
    : "license_page_footer";

  return {
    mode,
    customer_label: "masked_email",
    copyright_notice: true,
    website: "www.soggystitches.com"
  };
}

function createAdminDigitalAssetsHandler({ getPool }) {
  return async function adminDigitalAssetsHandler(req, res) {
    try {
      if (req.method === "GET") {
        const productId =
          req.query && typeof req.query.productId === "string"
            ? req.query.productId.trim()
            : "";
        if (!productId) {
          throw withStatusError("productId is required", 400);
        }
        const assets = await listProductDigitalAssets(getPool(), productId);
        return res.status(200).json({ assets });
      }

      if (req.method === "POST") {
        const multipart = await parseMultipartForm(req, {
          maxFileSizeBytes: env.digitalAssetMaxUploadBytes,
          maxFiles: 1,
          maxFields: 10
        });
        const file = multipart.files.find((entry) => entry.fieldName === "asset");
        if (!file) {
          throw withStatusError("Expected a PDF file field named `asset`", 400);
        }
        ensurePdf(file);

        const productId = readSingleFieldValue(multipart.fields.productId);
        const label = readSingleFieldValue(multipart.fields.label) || "Primary download";
        if (!productId) {
          throw withStatusError("productId is required", 400);
        }

        const pool = getPool();
        const productResult = await pool.query(
          `SELECT id, product_kind FROM products WHERE id = $1 LIMIT 1`,
          [productId]
        );
        if (productResult.rowCount === 0) {
          throw withStatusError("Product not found", 404);
        }
        if (productResult.rows[0].product_kind !== "digital") {
          throw withStatusError(
            "Save the product as Digital before uploading its PDF",
            422
          );
        }

        const { pageCount } = await inspectPdf(file.buffer);
        const uploadId = `dga_${randomUUID()}`;
        const safeProductId = normalizePathSegment(productId, "product");
        const objectPath = `digital-assets/${safeProductId}/${uploadId}/master.pdf`;
        const storageBucket = env.digitalAssetsBucket;
        const sha256 = createHash("sha256").update(file.buffer).digest("hex");

        await uploadBuffer({
          bucketName: storageBucket,
          objectPath,
          buffer: file.buffer,
          contentType: "application/pdf",
          cacheControl: "private, no-store, max-age=0"
        });

        try {
          const asset = await createProductDigitalAsset(pool, {
            productId,
            label,
            storageBucket,
            objectPath,
            originalFilename: file.fileName,
            contentType: "application/pdf",
            byteSize: file.buffer.length,
            sha256,
            pageCount,
            personalizationConfig: defaultPersonalizationConfig(multipart.fields)
          });
          return res.status(201).json({ asset });
        } catch (error) {
          await deleteObject({
            bucketName: storageBucket,
            objectPath,
            ignoreNotFound: true
          }).catch(() => undefined);
          throw error;
        }
      }

      if (req.method === "DELETE") {
        const assetId =
          req.query && typeof req.query.assetId === "string"
            ? req.query.assetId.trim()
            : "";
        if (!assetId) {
          throw withStatusError("assetId is required", 400);
        }
        const asset = await archiveProductDigitalAsset(getPool(), assetId);
        if (!asset) {
          throw withStatusError("Digital asset not found", 404);
        }
        return res.status(200).json({ asset });
      }

      res.set("Allow", "GET, POST, DELETE");
      return res.status(405).json({ error: "Method not allowed" });
    } catch (error) {
      const statusCode = typeof error.statusCode === "number" ? error.statusCode : 500;
      console.error("Digital asset admin request failed", {
        method: req.method,
        message: error.message
      });
      return res
        .status(statusCode)
        .json({ error: statusCode >= 500 ? "Internal server error" : error.message });
    }
  };
}

module.exports = {
  createAdminDigitalAssetsHandler,
  inspectPdf
};
