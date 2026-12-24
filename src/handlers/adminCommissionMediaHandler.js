"use strict";

const { randomUUID } = require("node:crypto");
const sharp = require("sharp");
const { env } = require("../config/env");
const { productImageParams } = require("../config/productImageParams");
const { parseMultipartForm, withStatusError } = require("../lib/multipart");
const { processProductImage } = require("../lib/imageProcessing");
const { getWatermarkSvgBuffer } = require("./adminProductImageHandler");
const storage = require("../lib/storageClient");

const BUCKET = "soggy-commission-requests";
const MAX_IMAGES = 12;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function imageResponse(row) {
  return { id: row.id, alt: row.alt, width: row.width, height: row.height };
}

async function prepareImage(file) {
  if (!file || file.fieldName !== "image" || !file.buffer?.length) {
    throw withStatusError("An image file is required", 400);
  }
  let normalized;
  try {
    normalized = await sharp(file.buffer, { limitInputPixels: 40000000 })
      .rotate().resize(2000, 2000, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 88 }).toBuffer();
  } catch {
    throw withStatusError("Upload a valid image of at most 40 megapixels", 400);
  }
  const processed = await processProductImage({
    imageBuffer: normalized, sourceMimeType: "image/jpeg", preferredOutputExtension: "jpg",
    watermarkSvg: await getWatermarkSvgBuffer(),
    watermarkConfig: productImageParams.watermark,
    thumbnailConfig: productImageParams.thumbnail
  });
  const email = await sharp(processed.watermarkedBuffer)
    .resize(800, 800, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 75 }).toBuffer();
  if (email.length > 512 * 1024) throw withStatusError("Image is too complex to include in email", 400);
  return { display: processed.watermarkedBuffer, email, width: processed.sourceWidth, height: processed.sourceHeight };
}

function createAdminCommissionMediaHandler({ getPool, objectStorage = storage, prepare = prepareImage }) {
  return async function adminCommissionMediaHandler(req, res) {
    let client;
    let uploadedPaths = [];
    try {
      if (!["GET", "POST", "DELETE"].includes(req.method)) {
        res.set("Allow", "GET, POST, DELETE");
        return res.status(405).json({ error: "Method not allowed" });
      }
      const commissionId = typeof req.query?.commissionId === "string" ? req.query.commissionId.trim() : "";
      const imageId = typeof req.query?.imageId === "string" ? req.query.imageId : "";
      if (!commissionId || (imageId && !UUID.test(imageId)) || (req.method === "DELETE" && !imageId)) {
        throw withStatusError("A commission ID and valid image ID (when applicable) are required", 400);
      }
      const pool = getPool();
      if (req.method === "GET") {
        const result = await pool.query(`SELECT i.* FROM commission_product_images i
          JOIN commissions c ON c.id = i.commission_id
          WHERE i.commission_id = $1 ${imageId ? "AND i.id = $2" : ""}
          ORDER BY i.created_at, i.id`, imageId ? [commissionId, imageId] : [commissionId]);
        res.set("Cache-Control", "private, no-store");
        res.set("X-Content-Type-Options", "nosniff");
        if (!imageId) return res.status(200).json({ images: result.rows.map(imageResponse) });
        if (!result.rows[0]) throw withStatusError("Image not found", 404);
        const { buffer } = await objectStorage.downloadBuffer({ bucketName: BUCKET, objectPath: result.rows[0].display_path });
        return res.status(200).type("image/jpeg").send(buffer);
      }

      // Parse and process before taking a row lock; all mutations serialize per commission.
      let file;
      let prepared;
      if (req.method === "POST") {
        const form = await parseMultipartForm(req, { maxFileSizeBytes: env.productImageMaxUploadBytes, maxFiles: 1 });
        file = form.files[0];
        prepared = await prepare(file);
      }
      client = await pool.connect();
      await client.query("BEGIN");
      const { rows: commissions } = await client.query("SELECT id, upload_directory, meta_path, storage_bucket, item_name FROM commissions WHERE id = $1 FOR UPDATE", [commissionId]);
      const commission = commissions[0];
      if (!commission) throw withStatusError("Commission not found", 404);
      if (req.method === "DELETE") {
        const { rows } = await client.query("DELETE FROM commission_product_images WHERE commission_id = $1 AND id = $2 RETURNING *", [commissionId, imageId]);
        if (!rows[0]) throw withStatusError("Image not found", 404);
        await client.query("COMMIT");
        // Revoke access first. A failed storage cleanup cannot expose the deleted image.
        const cleanup = await Promise.allSettled([rows[0].display_path, rows[0].email_path, rows[0].original_path]
          .map((objectPath) => objectStorage.deleteObject({ bucketName: BUCKET, objectPath })));
        if (cleanup.some((result) => result.status === "rejected")) console.error("Commission media storage cleanup failed", { commissionId, imageId });
        return res.status(200).json({ ok: true });
      }
      const metaDirectory = typeof commission.meta_path === "string" && commission.meta_path.includes("/")
        ? commission.meta_path.slice(0, commission.meta_path.lastIndexOf("/")) : "";
      const directory = String(commission.upload_directory || metaDirectory || `commissions/${encodeURIComponent(commissionId)}`).replace(/\/+$/, "");
      if (!directory || directory.startsWith("/") || directory.split("/").some((part) => !part || part === "." || part === "..") || commission.storage_bucket !== BUCKET) {
        throw withStatusError("Commission is missing a valid upload folder in soggy-commission-requests", 422);
      }
      const count = await client.query("SELECT count(*)::integer AS count FROM commission_product_images WHERE commission_id = $1", [commissionId]);
      if (count.rows[0].count >= MAX_IMAGES) throw withStatusError(`A commission can have at most ${MAX_IMAGES} finished photos`, 409);
      const id = randomUUID();
      const prefix = `${directory}/finished/${id}`;
      const paths = { display: `${prefix}/display.jpg`, email: `${prefix}/email.jpg`, original: `${prefix}/original` };
      // Record every attempted path so partial upload failures are cleaned up too.
      uploadedPaths = Object.values(paths);
      const results = await Promise.allSettled([
        [paths.display, prepared.display, "image/jpeg"], [paths.email, prepared.email, "image/jpeg"],
        [paths.original, file.buffer, "application/octet-stream"]
      ].map(([objectPath, buffer, contentType]) => objectStorage.uploadBuffer({ bucketName: BUCKET, objectPath, buffer, contentType, cacheControl: "private, no-store" })));
      const failure = results.find((result) => result.status === "rejected");
      if (failure) throw failure.reason;
      const { rows } = await client.query(`INSERT INTO commission_product_images
        (id, commission_id, display_path, email_path, original_path, alt, width, height)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [id, commissionId, paths.display, paths.email, paths.original, `Finished ${commission.item_name}`, prepared.width, prepared.height]);
      if (!commission.upload_directory) await client.query("UPDATE commissions SET upload_directory = $2 WHERE id = $1", [commissionId, directory]);
      await client.query("COMMIT");
      uploadedPaths = [];
      return res.status(201).json({ image: imageResponse(rows[0]) });
    } catch (error) {
      if (client) await client.query("ROLLBACK").catch(() => {});
      await Promise.allSettled(uploadedPaths.map((objectPath) => objectStorage.deleteObject({ bucketName: BUCKET, objectPath })));
      const status = error.statusCode || (Number(error.code) === 404 ? 404 : 500);
      console.error("Commission media request failed", { message: error.message });
      return res.status(status).json({ error: status === 500 ? "Unable to manage commission photos" : error.message });
    } finally {
      client?.release();
    }
  };
}

module.exports = { createAdminCommissionMediaHandler, prepareImage };
