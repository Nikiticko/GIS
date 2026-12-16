import { copyFile, mkdir, rename, rm, stat } from "node:fs/promises";
import { spawn } from "node:child_process";
import { basename, dirname, extname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import sharp from "sharp";

export type ProcessableAttachment = { id: string; contentType: string; sourcePath: string; name?: string };

export const isVideoAttachment = (type: string, name?: string) => type.toLowerCase().startsWith("video/") || (Boolean(name && /\.mov$/i.test(name)) && (!type || type === "application/octet-stream"));

export const isOfficeDocument = (type: string) => /^(application\/(msword|vnd\.ms-excel|vnd\.openxmlformats-officedocument\.(wordprocessingml|spreadsheetml|presentationml)\.|vnd\.ms-word\.document\.macroenabled|vnd\.ms-excel\.sheet\.macroenabled))/.test(type.toLowerCase());

const exists = async (path: string) => stat(path).then(() => true, () => false);
const command = (name: string, args: string[]) => new Promise<void>((resolveCommand, reject) => {
  const child = spawn(name, args, { stdio: ["ignore", "ignore", "pipe"] });
  let error = "";
  child.stderr.on("data", (chunk) => { if (error.length < 8_000) error += String(chunk); });
  child.once("error", reject);
  child.once("close", (code) => code === 0 ? resolveCommand() : reject(new Error(`${name} exited with ${code}: ${error.slice(-2_000)}`)));
});

export function attachmentDerivativePaths(root: string, id: string) {
  return {
    thumbnail: resolve(root, ".thumbnails", `${id}.webp`),
    officeThumbnail: resolve(root, ".thumbnails", `${id}.fonts-v2.webp`),
    imagePreview: resolve(root, ".previews", `${id}.webp`),
    videoPreview: resolve(root, ".videos", `${id}.mp4`),
    documentPreview: resolve(root, ".documents", `${id}.fonts-v2.pdf`),
    legacyDocumentPreview: resolve(root, ".documents", `${id}.pdf`),
    spreadsheetPreview: resolve(root, ".documents", `${id}.fonts-v2.html`),
    legacySpreadsheetPreview: resolve(root, ".documents", `${id}.html`),
  };
}

async function atomicSharp(input: string, output: string, width: number, height?: number, quality = 78) {
  if (await exists(output)) return;
  await mkdir(dirname(output), { recursive: true, mode: 0o700 });
  const pending = `${output}.${randomUUID()}.part`;
  try {
    await sharp(input).rotate().resize({ width, ...(height ? { height } : {}), fit: "inside", withoutEnlargement: true }).webp({ quality }).toFile(pending);
    await rename(pending, output);
  } finally { await rm(pending, { force: true }); }
}

async function processImage(root: string, item: ProcessableAttachment) {
  const paths = attachmentDerivativePaths(root, item.id);
  await atomicSharp(item.sourcePath, paths.thumbnail, 480, 360, 72);
  await atomicSharp(item.sourcePath, paths.imagePreview, 1920, undefined, 82);
}

async function processPdf(root: string, item: ProcessableAttachment, office = false) {
  const paths = attachmentDerivativePaths(root, item.id);
  const thumbnail = office ? paths.officeThumbnail : paths.thumbnail;
  if (await exists(thumbnail)) return;
  await mkdir(dirname(thumbnail), { recursive: true, mode: 0o700 });
  const prefix = resolve(dirname(thumbnail), `${item.id}.${randomUUID()}`);
  const png = `${prefix}.png`;
  try {
    try {
      await command("pdftoppm", ["-f", "1", "-singlefile", "-scale-to", "960", "-png", item.sourcePath, prefix]);
    } catch {
      const fallbackDir = resolve(dirname(thumbnail), `${item.id}.${randomUUID()}`);
      await mkdir(fallbackDir, { mode: 0o700 });
      try {
        await command("soffice", [`-env:UserInstallation=file://${fallbackDir}/profile`, "--headless", "--convert-to", "png", "--outdir", fallbackDir, item.sourcePath]);
        await rename(resolve(fallbackDir, `${basename(item.sourcePath, extname(item.sourcePath))}.png`), png);
      } finally { await rm(fallbackDir, { recursive: true, force: true }); }
    }
    await atomicSharp(png, thumbnail, 480, 360, 72);
  } finally { await rm(png, { force: true }); }
}

async function processOffice(root: string, item: ProcessableAttachment) {
  const paths = attachmentDerivativePaths(root, item.id);
  const spreadsheet = isSpreadsheet(item.contentType);
  if (!await exists(paths.documentPreview)) {
    await mkdir(dirname(paths.documentPreview), { recursive: true, mode: 0o700 });
    const workDir = resolve(dirname(paths.documentPreview), `${item.id}.${randomUUID()}`);
    await mkdir(workDir, { mode: 0o700 });
    try {
      const type = item.contentType.toLowerCase();
      const extension = type.includes("presentationml") ? ".pptx" : type.includes("spreadsheetml") ? ".xlsx" : type.includes("ms-excel.sheet.macroenabled") ? ".xlsm" : type.includes("ms-excel") ? ".xls" : type.includes("wordprocessingml") ? ".docx" : type.includes("ms-word.document.macroenabled") ? ".docm" : ".doc";
      const source = resolve(workDir, `source${extension}`);
      await copyFile(item.sourcePath, source);
      await command("soffice", [`-env:UserInstallation=file://${workDir}/profile`, "--headless", "--convert-to", "pdf", "--outdir", workDir, source]);
      await rename(resolve(workDir, `${basename(source, extname(source))}.pdf`), paths.documentPreview);
    } finally { await rm(workDir, { recursive: true, force: true }); }
  }
  if (spreadsheet && !await exists(paths.spreadsheetPreview)) {
    const workDir = resolve(dirname(paths.spreadsheetPreview), `${item.id}.${randomUUID()}`);
    await mkdir(workDir, { mode: 0o700 });
    try {
      const source = resolve(workDir, item.contentType.includes("openxmlformats") ? "source.xlsx" : "source.xls");
      await copyFile(item.sourcePath, source);
      await command("soffice", [`-env:UserInstallation=file://${workDir}/profile`, "--headless", "--convert-to", "html", "--outdir", workDir, source]);
      await rename(resolve(workDir, "source.html"), paths.spreadsheetPreview);
    } finally { await rm(workDir, { recursive: true, force: true }); }
  }
  await processPdf(root, { ...item, sourcePath: paths.documentPreview }, true);
  await Promise.all([rm(paths.legacyDocumentPreview, { force: true }), rm(paths.legacySpreadsheetPreview, { force: true }), rm(paths.thumbnail, { force: true })]);
}

export const isSpreadsheet = (type: string) => /^(application\/(vnd\.ms-excel|vnd\.openxmlformats-officedocument\.spreadsheetml\.))/.test(type.toLowerCase());

async function videoCodecs(path: string) {
  return new Promise<{ video?: string; audio?: string }>((resolveCodecs, reject) => {
    const child = spawn("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,codec_name", "-of", "json", path], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "", error = "";
    child.stdout.on("data", (chunk) => { output += String(chunk); });
    child.stderr.on("data", (chunk) => { error += String(chunk); });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code !== 0) { reject(new Error(`ffprobe exited with ${code}: ${error}`)); return; }
      const streams = (JSON.parse(output) as { streams?: { codec_type: string; codec_name: string }[] }).streams ?? [];
      resolveCodecs({ video: streams.find((stream) => stream.codec_type === "video")?.codec_name, audio: streams.find((stream) => stream.codec_type === "audio")?.codec_name });
    });
  });
}

async function processVideo(root: string, item: ProcessableAttachment) {
  const { thumbnail, videoPreview } = attachmentDerivativePaths(root, item.id);
  if (!await exists(thumbnail)) {
    const frame = resolve(dirname(thumbnail), `${item.id}.${randomUUID()}.jpg`);
    try {
      await mkdir(dirname(thumbnail), { recursive: true, mode: 0o700 });
      await command("ffmpeg", ["-y", "-i", item.sourcePath, "-frames:v", "1", "-vf", "scale=min(960\\,iw):-2", frame]);
      await atomicSharp(frame, thumbnail, 480, 360, 72);
    } finally { await rm(frame, { force: true }); }
  }
  if (await exists(videoPreview)) return;
  await mkdir(dirname(videoPreview), { recursive: true, mode: 0o700 });
  const pending = `${videoPreview}.${randomUUID()}.mp4`;
  try {
    const codecs = await videoCodecs(item.sourcePath);
    const compatible = codecs.video === "h264" && (!codecs.audio || codecs.audio === "aac");
    const args = compatible
      ? ["-y", "-i", item.sourcePath, "-map", "0:v:0", "-map", "0:a:0?", "-c", "copy", "-movflags", "+faststart", pending]
      : ["-y", "-i", item.sourcePath, "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", pending];
    await command("ffmpeg", args);
    await rename(pending, videoPreview);
  } finally { await rm(pending, { force: true }); }
}

export async function processAttachmentDerivatives(root: string, item: ProcessableAttachment) {
  const type = item.contentType.toLowerCase();
  if (type.startsWith("image/")) await processImage(root, item);
  else if (isVideoAttachment(type, item.name)) await processVideo(root, item);
  else if (type === "application/pdf") await processPdf(root, item);
  else if (isOfficeDocument(type)) await processOffice(root, item);
}

export async function removeAttachmentDerivatives(root: string, id: string) {
  const paths = attachmentDerivativePaths(root, id);
  await Promise.all(Object.values(paths).map((path) => rm(path, { force: true })));
}
