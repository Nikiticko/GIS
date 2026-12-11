import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import sharp from "sharp";
import { attachmentDerivativePaths, processAttachmentDerivatives, removeAttachmentDerivatives } from "../server/attachment-processing.ts";

test("image processing preserves the original and creates idempotent thumbnail and preview", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "gis-attachment-processing-"));
  const sourcePath = resolve(root, "original.jpg");
  const id = "11111111-1111-4111-8111-111111111111";
  try {
    await sharp({ create: { width: 2400, height: 1200, channels: 3, background: "#336699" } }).jpeg({ quality: 94 }).toFile(sourcePath);
    const originalHash = createHash("sha256").update(await readFile(sourcePath)).digest("hex");
    await processAttachmentDerivatives(root, { id, contentType: "image/jpeg", sourcePath });
    const paths = attachmentDerivativePaths(root, id);
    const thumbnail = await sharp(paths.thumbnail).metadata();
    const preview = await sharp(paths.imagePreview).metadata();
    assert.ok((thumbnail.width ?? 0) <= 480 && (thumbnail.height ?? 0) <= 360);
    assert.equal(preview.width, 1920);
    assert.equal(createHash("sha256").update(await readFile(sourcePath)).digest("hex"), originalHash);

    const previewMtime = (await stat(paths.imagePreview)).mtimeMs;
    await processAttachmentDerivatives(root, { id, contentType: "image/jpeg", sourcePath });
    assert.equal((await stat(paths.imagePreview)).mtimeMs, previewMtime);

    await removeAttachmentDerivatives(root, id);
    await assert.rejects(stat(paths.thumbnail));
    await assert.rejects(stat(paths.imagePreview));
  } finally { await rm(root, { recursive: true, force: true }); }
});
