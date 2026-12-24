"use strict";

const ORIGINAL_EXTENSION_CANDIDATES = Object.freeze([
  "jpg",
  "jpeg",
  "png",
  "webp",
  "avif",
  "gif",
  "bmp",
  "tif",
  "tiff",
  "heic",
  "heif",
  "svg"
]);

function parseWatermarkedObjectPath(objectPath) {
  const normalizedPath = String(objectPath || "").trim().replace(/^\/+/, "");
  if (!normalizedPath) return null;

  const slashIndex = normalizedPath.lastIndexOf("/");
  const folderPrefix = slashIndex >= 0 ? normalizedPath.slice(0, slashIndex + 1) : "";
  const fileName = slashIndex >= 0 ? normalizedPath.slice(slashIndex + 1) : normalizedPath;
  const match = fileName.match(/^(.*)-watermarked\.([a-z0-9]+)$/i);
  if (!match) return null;

  return {
    stemPath: `${folderPrefix}${match[1]}`,
    processedExt: String(match[2] || "").toLowerCase()
  };
}

function deriveLegacyThumbnailPath(productImage) {
  if (productImage.thumbnail_path) return productImage.thumbnail_path;

  const parsed = parseWatermarkedObjectPath(productImage.path);
  return parsed ? `${parsed.stemPath}-thumbnail.${parsed.processedExt}` : null;
}

function deriveOriginalPathCandidates(productImage) {
  const candidates = [];
  if (productImage.original_path) candidates.push(productImage.original_path);

  const parsed = parseWatermarkedObjectPath(productImage.path);
  if (parsed) {
    const extensions = [
      parsed.processedExt,
      ...ORIGINAL_EXTENSION_CANDIDATES
    ];
    for (const extension of extensions) {
      if (extension) candidates.push(`${parsed.stemPath}.${extension}`);
    }
  }

  return Array.from(new Set(candidates));
}

function isNotFoundError(error) {
  return Boolean(error && Number(error.code) === 404);
}

async function resolveProductImageOriginal({ productImage, downloadCandidate }) {
  for (const objectPath of deriveOriginalPathCandidates(productImage)) {
    try {
      return {
        objectPath,
        original: await downloadCandidate(objectPath)
      };
    } catch (error) {
      if (!isNotFoundError(error)) throw error;
    }
  }

  return null;
}

module.exports = {
  deriveLegacyThumbnailPath,
  deriveOriginalPathCandidates,
  parseWatermarkedObjectPath,
  resolveProductImageOriginal
};
