"use strict";

const { Storage } = require("@google-cloud/storage");
const { env } = require("../config/env");

let storageClient;

function getStorageClient() {
  if (!storageClient) {
    storageClient = env.gcpProjectId
      ? new Storage({ projectId: env.gcpProjectId })
      : new Storage();
  }

  return storageClient;
}

async function uploadBuffer({
  bucketName,
  objectPath,
  buffer,
  contentType,
  cacheControl
}) {
  const bucket = getStorageClient().bucket(bucketName);
  const file = bucket.file(objectPath);

  await file.save(buffer, {
    resumable: false,
    contentType,
    metadata: cacheControl ? { cacheControl } : undefined
  });
}

async function deleteObject({ bucketName, objectPath, ignoreNotFound = true }) {
  const bucket = getStorageClient().bucket(bucketName);
  const file = bucket.file(objectPath);

  try {
    await file.delete();
    return {
      deleted: true,
      notFound: false
    };
  } catch (error) {
    if (
      ignoreNotFound &&
      error &&
      (error.code === 404 || Number(error.code) === 404)
    ) {
      return {
        deleted: false,
        notFound: true
      };
    }

    throw error;
  }
}

function toPublicUrl(bucketName, objectPath) {
  const escapedPath = String(objectPath)
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `https://storage.googleapis.com/${bucketName}/${escapedPath}`;
}

module.exports = {
  deleteObject,
  uploadBuffer,
  toPublicUrl
};
