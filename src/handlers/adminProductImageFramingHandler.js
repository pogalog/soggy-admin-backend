"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { env } = require("../config/env");
const { productImageParams } = require("../config/productImageParams");
const {
  backfillProductImageOriginalPath,
  getProductImageById,
  updateProductImageFraming
} = require("../models/productImageModel");
const {
  buildEditorPreview,
  buildFramedRendition,
  buildSquareThumbnail
} = require("../lib/imageProcessing");
const {
  deleteObject,
  downloadBuffer,
  uploadBuffer
} = require("../lib/storageClient");
const { resolveProductImageOriginal } = require("../lib/productImageObjectPaths");

const CROP_PRESETS = Object.freeze({
  portrait_4_5: Object.freeze({ width: 1200, height: 1500, aspect: 4 / 5 }),
  square_1_1: Object.freeze({ width: 1200, height: 1200, aspect: 1 }),
  landscape_16_9: Object.freeze({ width: 1600, height: 900, aspect: 16 / 9 })
});

let watermarkSvgPromise;

function getWatermarkSvgBuffer() {
  if (!watermarkSvgPromise) watermarkSvgPromise = fs.readFile(env.watermarkSvgPath);
  return watermarkSvgPromise;
}

function withStatusError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function parseJsonBody(req) {
  if (req.body === undefined || req.body === null || req.body === "") return {};
  try {
    if (Buffer.isBuffer(req.body)) return JSON.parse(req.body.toString("utf8"));
    if (typeof req.body === "string") return JSON.parse(req.body);
  } catch (error) {
    throw withStatusError(`Invalid JSON body: ${error.message}`, 400);
  }
  if (typeof req.body === "object") return req.body;
  throw withStatusError("Unsupported request body format", 400);
}

function readImageId(value) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw withStatusError("image_id must be a positive integer", 400);
  }
  return parsed;
}

function readRevision(value) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw withStatusError("expected_revision must be a non-negative integer", 400);
  }
  return parsed;
}

function readUnitNumber(value, fieldName) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    throw withStatusError(`${fieldName} must be between 0 and 1`, 400);
  }
  return parsed;
}

function readCrop(value, fieldName) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw withStatusError(`${fieldName} is required`, 400);
  }
  const crop = {
    x: readUnitNumber(value.x, `${fieldName}.x`),
    y: readUnitNumber(value.y, `${fieldName}.y`),
    width: readUnitNumber(value.width, `${fieldName}.width`),
    height: readUnitNumber(value.height, `${fieldName}.height`)
  };
  if (crop.width <= 0 || crop.height <= 0) {
    throw withStatusError(`${fieldName} dimensions must be greater than zero`, 400);
  }
  if (crop.x + crop.width > 1.000001 || crop.y + crop.height > 1.000001) {
    throw withStatusError(`${fieldName} must remain inside the source image`, 400);
  }
  return crop;
}

function readFraming(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw withStatusError("framing is required", 400);
  }
  const focalValue = value.focal_point || value.focalPoint || {};
  const cropsValue = value.crops || {};
  return {
    version: 1,
    focal_point: {
      x: readUnitNumber(focalValue.x ?? 0.5, "framing.focal_point.x"),
      y: readUnitNumber(focalValue.y ?? 0.5, "framing.focal_point.y")
    },
    crops: {
      portrait_4_5: readCrop(cropsValue.portrait_4_5, "framing.crops.portrait_4_5"),
      square_1_1: readCrop(cropsValue.square_1_1, "framing.crops.square_1_1"),
      landscape_16_9: readCrop(
        cropsValue.landscape_16_9,
        "framing.crops.landscape_16_9"
      )
    }
  };
}

function validateCropAspects(framing, sourceWidth, sourceHeight) {
  for (const [key, preset] of Object.entries(CROP_PRESETS)) {
    const crop = framing.crops[key];
    const actualAspect = (crop.width * sourceWidth) / (crop.height * sourceHeight);
    if (Math.abs(actualAspect - preset.aspect) > 0.025) {
      throw withStatusError(`${key} crop does not match its required aspect ratio`, 400);
    }
  }
}

function readExtension(objectPath) {
  const extension = path.extname(String(objectPath || "")).slice(1).toLowerCase();
  if (extension === "jpeg") return "jpg";
  return ["jpg", "png", "webp", "avif"].includes(extension) ? extension : "webp";
}

function buildRenditionPaths(productImage, revision, extension) {
  const folder = path.posix.dirname(productImage.path);
  const currentName = path.posix.basename(productImage.path, path.posix.extname(productImage.path));
  const stem = currentName.replace(/-watermarked$/i, "");
  const prefix = folder === "." ? stem : `${folder}/${stem}`;
  return {
    portrait_4_5: `${prefix}-portrait-4x5-r${revision}.${extension}`,
    square_1_1: `${prefix}-square-1x1-r${revision}.${extension}`,
    landscape_16_9: `${prefix}-landscape-16x9-r${revision}.${extension}`,
    thumbnail: `${prefix}-thumbnail-r${revision}.${extension}`
  };
}

function mapImage(image) {
  return {
    id: String(image.id),
    product_id: image.product_id,
    path: image.path,
    original_path: image.original_path || null,
    thumbnail_path: image.thumbnail_path || null,
    source_width: image.source_width === null || image.source_width === undefined ? null : Number(image.source_width),
    source_height: image.source_height === null || image.source_height === undefined ? null : Number(image.source_height),
    framing: image.framing || {},
    renditions: image.renditions || {},
    framing_revision: Number(image.framing_revision || 0),
    framing_updated_at: image.framing_updated_at || null,
    alt: image.alt || null,
    sort_order: Number(image.sort_order || 0)
  };
}

async function cleanupTargets(targets) {
  await Promise.allSettled(targets.map((target) => deleteObject(target)));
}

function createAdminProductImageFramingHandler({ getPool }) {
  return async function adminProductImageFramingHandler(req, res) {
    const uploadedTargets = [];
    try {
      if (req.method !== "GET" && req.method !== "POST") {
        res.set("Allow", "GET, POST");
        return res.status(405).json({ error: "Method not allowed" });
      }

      if (req.method === "GET" && String(req.query?.asset || "") === "watermark") {
        res.set("Content-Type", "image/svg+xml");
        res.set("Cache-Control", "private, max-age=3600");
        return res.status(200).send(await getWatermarkSvgBuffer());
      }

      const body = req.method === "POST" ? parseJsonBody(req) : {};
      const imageId = readImageId(
        req.method === "GET"
          ? req.query?.image_id ?? req.query?.imageId
          : body.image_id ?? body.imageId
      );
      const productImage = await getProductImageById(getPool(), imageId);
      if (!productImage) throw withStatusError("Product image not found", 404);
      const resolvedOriginal = await resolveProductImageOriginal({
        productImage,
        downloadCandidate: (objectPath) =>
          downloadBuffer({
            bucketName: env.productsPrivateBucket,
            objectPath
          })
      });
      if (!resolvedOriginal) {
        throw withStatusError("This image does not have a private original to reframe", 422);
      }

      const original = resolvedOriginal.original;
      if (!productImage.original_path) {
        const originalPath = await backfillProductImageOriginalPath(
          getPool(),
          imageId,
          resolvedOriginal.objectPath
        );
        productImage.original_path = originalPath || resolvedOriginal.objectPath;
      }

      if (req.method === "GET") {
        const previewBuffer = await buildEditorPreview(original.buffer);
        res.set("Content-Type", "image/webp");
        res.set("Cache-Control", "private, no-store");
        return res.status(200).send(previewBuffer);
      }

      const expectedRevision = readRevision(body.expected_revision ?? body.expectedRevision);
      if (expectedRevision !== Number(productImage.framing_revision || 0)) {
        throw withStatusError("Image framing changed since this editor was opened", 409);
      }
      const framing = readFraming(body.framing);
      const watermarkSvg = await getWatermarkSvgBuffer();
      const preferredExtension = readExtension(productImage.path);
      const renditionEntries = await Promise.all(
        Object.entries(CROP_PRESETS).map(async ([key, preset]) => [
          key,
          await buildFramedRendition({
            imageBuffer: original.buffer,
            sourceMimeType: original.contentType,
            preferredOutputExtension: preferredExtension,
            crop: framing.crops[key],
            targetWidth: preset.width,
            targetHeight: preset.height,
            watermarkSvg,
            watermarkConfig: productImageParams.watermark
          })
        ])
      );
      const generated = Object.fromEntries(renditionEntries);
      const portrait = generated.portrait_4_5;
      const square = generated.square_1_1;
      validateCropAspects(framing, portrait.sourceWidth, portrait.sourceHeight);

      const nextRevision = expectedRevision + 1;
      const objectPaths = buildRenditionPaths(productImage, nextRevision, portrait.extension);
      const thumbnailBuffer = await buildSquareThumbnail(square.buffer, square.format, 640);
      const uploads = [
        ...Object.keys(CROP_PRESETS).map((key) => ({
          bucketName: env.productsPublicBucket,
          objectPath: objectPaths[key],
          buffer: generated[key].buffer,
          contentType: generated[key].contentType,
          cacheControl: productImageParams.cacheControl.watermarked
        })),
        {
          bucketName: env.productsThumbnailBucket,
          objectPath: objectPaths.thumbnail,
          buffer: thumbnailBuffer,
          contentType: square.contentType,
          cacheControl: productImageParams.cacheControl.thumbnail
        }
      ];
      const uploadResults = await Promise.allSettled(
        uploads.map(async (upload) => {
          await uploadBuffer(upload);
          uploadedTargets.push({
            bucketName: upload.bucketName,
            objectPath: upload.objectPath
          });
        })
      );
      const failedUpload = uploadResults.find((result) => result.status === "rejected");
      if (failedUpload && failedUpload.status === "rejected") throw failedUpload.reason;

      const renditions = {
        full: productImage.path,
        portrait_4_5: objectPaths.portrait_4_5,
        square_1_1: objectPaths.square_1_1,
        landscape_16_9: objectPaths.landscape_16_9
      };
      const updated = await updateProductImageFraming(getPool(), {
        imageId,
        expectedRevision,
        framing,
        renditions,
        thumbnailPath: objectPaths.thumbnail,
        sourceWidth: portrait.sourceWidth,
        sourceHeight: portrait.sourceHeight
      });
      if (!updated) {
        await cleanupTargets(uploadedTargets);
        throw withStatusError("Image framing changed while renditions were being generated", 409);
      }

      const previousPublicRenditions = Object.values(productImage.renditions || {})
        .filter((value) => typeof value === "string" && value !== productImage.path)
        .map((objectPath) => ({ bucketName: env.productsPublicBucket, objectPath }));
      const previousThumbnail = productImage.thumbnail_path
        ? [{ bucketName: env.productsThumbnailBucket, objectPath: productImage.thumbnail_path }]
        : [];
      void cleanupTargets([...previousPublicRenditions, ...previousThumbnail]);

      return res.status(200).json({ product_image: mapImage(updated) });
    } catch (error) {
      if (uploadedTargets.length > 0) await cleanupTargets(uploadedTargets);
      const statusCode = Number.isInteger(error.statusCode) ? error.statusCode : 500;
      console.error("adminProductImageFramingHandler error", {
        message: error.message,
        statusCode
      });
      return res.status(statusCode).json({
        error: statusCode === 500 ? "Unable to update image framing" : error.message
      });
    }
  };
}

module.exports = { createAdminProductImageFramingHandler };
