"use strict";

const { randomUUID } = require("node:crypto");
const sharp = require("sharp");
const { env } = require("../config/env");
const storage = require("./storageClient");
const { withStatusError } = require("./multipart");

// The photo travels to the email service inside a JSON body capped at 2 MB.
const MAX_EMAIL_BYTES = 1024 * 1024;

// Re-encoding also drops the EXIF block, which on a phone photo includes GPS coordinates.
async function prepareDeliveryPhoto(buffer) {
  for (const { size, quality } of [
    { size: 1400, quality: 80 },
    { size: 1000, quality: 70 },
    { size: 800, quality: 60 }
  ]) {
    let output;
    try {
      output = await sharp(buffer, { limitInputPixels: 60000000 })
        .rotate()
        .resize(size, size, { fit: "inside", withoutEnlargement: true })
        .jpeg({ quality, mozjpeg: true })
        .toBuffer();
    } catch {
      throw withStatusError("Upload a valid JPEG, PNG or WebP photo", 400);
    }
    if (output.length <= MAX_EMAIL_BYTES) {
      return output;
    }
  }
  throw withStatusError("This photo is too detailed to email. Try another one.", 400);
}

async function storeDeliveryPhoto({ orderId, buffer, objectStorage = storage }) {
  const objectPath = `delivery-photos/${encodeURIComponent(orderId)}/${randomUUID()}.jpg`;
  await objectStorage.uploadBuffer({
    bucketName: env.productsPrivateBucket,
    objectPath,
    buffer,
    contentType: "image/jpeg",
    cacheControl: "private, no-store"
  });
  return objectPath;
}

async function loadDeliveryPhoto(objectPath, objectStorage = storage) {
  const { buffer } = await objectStorage.downloadBuffer({
    bucketName: env.productsPrivateBucket,
    objectPath
  });
  return buffer;
}

async function removeDeliveryPhoto(objectPath, objectStorage = storage) {
  if (!objectPath) {
    return;
  }
  try {
    await objectStorage.deleteObject({ bucketName: env.productsPrivateBucket, objectPath });
  } catch (error) {
    console.error("Delivery photo cleanup failed", { message: error.message });
  }
}

module.exports = {
  loadDeliveryPhoto,
  prepareDeliveryPhoto,
  removeDeliveryPhoto,
  storeDeliveryPhoto
};
