import Fastify, { type FastifyReply } from "fastify";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import { DeleteObjectCommand, GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { Readable, Transform } from "node:stream";
import { closeSync, createReadStream, createWriteStream, mkdirSync, openSync } from "node:fs";
import { mkdir, readFile, rm, statfs, rename, readdir, stat } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { dirname, resolve } from "node:path";
import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { and, eq, gt, inArray, isNull, isNotNull, lte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { z } from "zod";
import { ZipArchive } from "archiver";
import { assignments, attachments, audit, browserAuthTokens, confidentialAttachments, employeeAbsences, googleDriveAccounts, googleDriveImports, googleOAuthStates, notificationBatches, notifications, projectConfidential, projects, projectVehicles, sessions, storageDeletionJobs, telegramAttachmentDeliveries, telegramDeliveries, telegramLinks, telegramLinkTokens, users, vehicleAbsences, vehicles, workTypes, type NotificationPayload } from "./schema.js";
import { telegramDeliveryIsTerminal, telegramMessage } from "./telegram.js";
import { confidentialAccess } from "./confidential-access.js";
import { attachmentDerivativePaths, isOfficeDocument, isSpreadsheet, isVideoAttachment, processAttachmentDerivatives, removeAttachmentDerivatives } from "./attachment-processing.js";
import { decryptGoogleSecret, encryptGoogleSecret, exchangeGoogleCode, googleAuthorizationUrl, googleConfig, googleDriveFetch, GoogleAccessError, googleExport, refreshGoogleToken, revokeGoogleToken, supportedGoogleFile } from "./google-drive.js";

const logFile = resolve(process.env.LOG_FILE || "logs/gis-api.log");
if (process.env.NODE_ENV !== "production") {
  mkdirSync(dirname(logFile), { recursive: true, mode: 0o700 });
  closeSync(openSync(logFile, "a", 0o600));
}
class SessionExpired extends Error { statusCode = 401; }
const app = Fastify({ logger: process.env.NODE_ENV === "production" ? { level: "info" } : { level: "info", file: logFile }, logController: new Fastify.LogController({ disableRequestLogging: true }), trustProxy: process.env.TRUST_PROXY || false });
const connectionString = process.env.DATABASE_URL;
const configuredPublicOrigin = (() => {
  try { return process.env.TELEGRAM_WEBHOOK_URL ? new URL(process.env.TELEGRAM_WEBHOOK_URL).origin : undefined; }
  catch { return undefined; }
})();
function isDevelopmentLanOrigin(origin: string | undefined) {
  if (process.env.NODE_ENV === "production" || !origin) return false;
  try {
    const url = new URL(origin);
    if (!["http:", "https:"].includes(url.protocol)) return false;
    if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return true;
    const octets = url.hostname.split(".").map(Number);
    if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return false;
    return octets[0] === 10 || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) || (octets[0] === 192 && octets[1] === 168);
  } catch {
    return false;
  }
}
if (!connectionString) {
  app.log.fatal("Не задано DATABASE_URL");
  process.stderr.write("Не задано DATABASE_URL. Налаштуйте підключення до PostgreSQL.\n");
  process.exitCode = 1;
} else {
const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 5000 });
const db = drizzle(pool);
app.addHook("onRequest", async (request, reply) => {
  if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return;
  const origin = request.headers.origin;
  const fetchSite = request.headers["sec-fetch-site"];
  const requestOrigin = `${request.protocol}://${request.headers.host}`;
  const trustedTelegramOrigin = Boolean(origin && origin === configuredPublicOrigin);
  const trustedDevelopmentOrigin = isDevelopmentLanOrigin(origin);
  const sameOriginBrowserRequest = fetchSite === "same-origin";
  if ((fetchSite === "cross-site" && !trustedTelegramOrigin && !trustedDevelopmentOrigin) || (!sameOriginBrowserRequest && origin && origin !== requestOrigin && !trustedTelegramOrigin && !trustedDevelopmentOrigin)) {
    return reply.code(403).send({ error: "Запит з іншого сайту заборонено." });
  }
});
app.setErrorHandler((error, request, reply) => {
  const status = (error as { statusCode?: number }).statusCode;
  const code = status && status >= 400 && status < 500 ? status : 500;
  const rawCode = (error as { code?: unknown }).code;
  const errorCode = typeof rawCode === "string" && /^[A-Z0-9_]{1,50}$/.test(rawCode) ? rawCode : undefined;
  request.log.error({ statusCode: code, errorCode }, "Помилка обробки запиту");
  return reply.code(code).send({ error: error instanceof SessionExpired ? "Сесію завершено." : code === 413 ? "Файл перевищує допустимий розмір." : code < 500 ? "Некоректний запит." : "Не вдалося виконати запит." });
});
app.addHook("onSend", async (_request, reply, payload) => {
  if (!reply.hasHeader("Cache-Control")) reply.header("Cache-Control", "no-store");
  return payload;
});
app.addHook("onResponse", async (request, reply) => {
  const details = { method: request.method, route: request.routeOptions.url || "невідомий маршрут", statusCode: reply.statusCode, durationMs: Math.round(reply.elapsedTime) };
  if (reply.statusCode >= 500) request.log.error(details, "Запит завершено з помилкою сервера");
  else if (reply.statusCode >= 400) request.log.warn(details, "Запит відхилено");
  else request.log.info(details, "Запит виконано");
});
await app.register(cookie);
const attachmentLimit = 5 * 1024 * 1024 * 1024;
await app.register(multipart, { limits: { files: 1, fileSize: attachmentLimit } });
const bucket = process.env.S3_BUCKET;
const storage = bucket ? new S3Client({ region: process.env.AWS_REGION || "us-east-1", endpoint: process.env.S3_ENDPOINT || undefined, forcePathStyle: true }) : null;
const attachmentDir = resolve(process.env.ATTACHMENTS_DIR || ".local/attachments");
const pendingDir = resolve(attachmentDir, ".pending");
function localAttachmentPath(key: string) {
  const match = /^local\/([0-9a-f-]{36})\/([0-9a-f-]{36})$/i.exec(key);
  if (!match) throw new Error("Некоректний ключ вкладення");
  return resolve(attachmentDir, match[1], match[2]);
}
async function storedAttachmentStream(key: string) {
  if (key.startsWith("local/")) return createReadStream(localAttachmentPath(key));
  if (!storage || !bucket) throw new Error("Сховище вкладень недоступне");
  const object = await storage.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (object.Body instanceof Readable) return object.Body;
  if (!object.Body) throw new Error("Файл вкладення не знайдено");
  return Readable.from(await object.Body.transformToByteArray());
}
function safeDownloadName(name: string, fallback: string) {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim().replace(/[. ]+$/g, "");
  return (cleaned || fallback).slice(0, 180);
}
function asciiDownloadName(name: string, fallback: string) {
  return safeDownloadName(name, fallback).replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || fallback;
}
function allowTelegramDownload(reply: FastifyReply) {
  reply.header("Access-Control-Allow-Origin", "https://web.telegram.org").header("Access-Control-Allow-Credentials", "true");
}
function uniqueArchiveNames(items: { name: string }[]) {
  const used = new Set<string>();
  return items.map((item, index) => {
    const original = safeDownloadName(item.name, `file-${index + 1}`);
    const dot = original.lastIndexOf(".");
    const base = dot > 0 ? original.slice(0, dot) : original;
    const extension = dot > 0 ? original.slice(dot) : "";
    let candidate = original, suffix = 2;
    while (used.has(candidate.toLocaleLowerCase())) candidate = `${base} (${suffix++})${extension}`;
    used.add(candidate.toLocaleLowerCase());
    return candidate;
  });
}
async function sendAttachmentArchive(reply: FastifyReply, projectName: string, items: { name: string; storageKey: string }[], suffix = "") {
  const archive = new ZipArchive({ zlib: { level: 6 } });
  const filename = `${safeDownloadName(projectName, "object")}${suffix}.zip`;
  archive.on("warning", (error: Error) => app.log.warn({ error }, "Попередження під час створення ZIP"));
  archive.on("error", (error: Error) => archive.destroy(error));
  allowTelegramDownload(reply);
  reply.header("Content-Type", "application/zip").header("Content-Disposition", `attachment; filename="${asciiDownloadName(filename, "attachments.zip")}"; filename*=UTF-8''${encodeURIComponent(filename)}`).header("X-Content-Type-Options", "nosniff");
  const names = uniqueArchiveNames(items);
  void (async () => {
    try {
      for (let index = 0; index < items.length; index++) archive.append(await storedAttachmentStream(items[index].storageKey), { name: names[index] });
      await archive.finalize();
    } catch (error) { archive.destroy(error as Error); }
  })();
  return reply.send(archive);
}
async function deleteStoredAttachment(key: string) {
  if (key.startsWith("local/")) await rm(localAttachmentPath(key), { force: true });
  else if (storage && bucket) await storage.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  else throw new Error("Попереднє сховище файлів не налаштовано");
}
const sessionCookie = "gis_session";
const secure = process.env.NODE_ENV === "production";
const sessionMaxAge = 365 * 24 * 60 * 60;
const sessionId = (token: string) => `sha256:${createHash("sha256").update(token).digest("hex")}`;
const validSession = (token: string | undefined): token is string => Boolean(token && /^[a-f0-9]{64}$/.test(token));
const sessionAlive = sql`${sessions.createdAt} > now() - interval '365 days'`;
const telegramToken = process.env.TELEGRAM_BOT_TOKEN;
const telegramUsername = process.env.TELEGRAM_BOT_USERNAME?.replace(/^@/, "");
const telegramWebhookUrl = process.env.TELEGRAM_WEBHOOK_URL;
const telegramWebhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
const uploadingProjects = new Map<string, number>();
let activeUploads = 0;
let reservedUploadBytes = 0;
type DerivativeItem = { id: string; storageKey: string; contentType: string; name: string };
let attachmentProcessingTask: Promise<void> | undefined;
async function derivativesMissing(item: DerivativeItem) {
  const paths = attachmentDerivativePaths(attachmentDir, item.id);
  const present = async (path: string) => stat(path).then(() => true, () => false);
  if (item.contentType.startsWith("image/")) return !await present(paths.thumbnail) || !await present(paths.imagePreview);
  if (isVideoAttachment(item.contentType, item.name)) return !await present(paths.thumbnail) || !await present(paths.videoPreview);
  if (item.contentType.toLowerCase() === "application/pdf") return !await present(paths.thumbnail);
  if (isOfficeDocument(item.contentType)) return !await present(paths.officeThumbnail) || !await present(paths.documentPreview) || (isSpreadsheet(item.contentType) && !await present(paths.spreadsheetPreview));
  return false;
}
async function processStoredAttachment(item: DerivativeItem) {
  if (!await derivativesMissing(item)) return;
  if (item.storageKey.startsWith("local/")) {
    await processAttachmentDerivatives(attachmentDir, { id: item.id, contentType: item.contentType, name: item.name, sourcePath: localAttachmentPath(item.storageKey) });
    return;
  }
  await mkdir(pendingDir, { recursive: true, mode: 0o700 });
  const sourcePath = resolve(pendingDir, `${item.id}.${randomUUID()}.source`);
  try {
    await pipeline(await storedAttachmentStream(item.storageKey), createWriteStream(sourcePath, { flags: "wx", mode: 0o600 }));
    await processAttachmentDerivatives(attachmentDir, { id: item.id, contentType: item.contentType, name: item.name, sourcePath });
  } finally { await rm(sourcePath, { force: true }); }
}
function scheduleAttachmentProcessing() {
  if (attachmentProcessingTask) return attachmentProcessingTask;
  attachmentProcessingTask = (async () => {
    const [regular, confidential] = await Promise.all([
      db.select({ id: attachments.id, storageKey: attachments.storageKey, contentType: attachments.contentType, name: attachments.name }).from(attachments).where(isNull(attachments.deletedAt)),
      db.select({ id: confidentialAttachments.id, storageKey: confidentialAttachments.storageKey, contentType: confidentialAttachments.contentType, name: confidentialAttachments.name }).from(confidentialAttachments).where(isNull(confidentialAttachments.deletedAt)),
    ]);
    for (const item of [...regular, ...confidential]) {
      try { await processStoredAttachment(item); }
      catch (error) { app.log.error({ attachmentId: item.id, error: error instanceof Error ? error.message : "unknown" }, "Не вдалося створити оптимізовану версію вкладення"); }
    }
  })().finally(() => { attachmentProcessingTask = undefined; });
  return attachmentProcessingTask;
}

app.get("/api/health", async (_request, reply) => {
  try {
    await pool.query("select 1");
    return { status: "ok" };
  } catch {
    return reply.code(503).send({ status: "unavailable" });
  }
});

app.post("/api/auth/login", async (request, reply) => {
  const attemptId = createHash("sha256").update(request.ip).digest("hex");
  const { rows: [attempt] } = await pool.query<{ count: number; started_at: string }>(`
    insert into login_attempts (id, count) values ($1, 1)
    on conflict (id) do update set
      count = case when login_attempts.started_at <= now() - interval '15 minutes' then 1 else least(login_attempts.count + 1, 11) end,
      started_at = case when login_attempts.started_at <= now() - interval '15 minutes' then now() else login_attempts.started_at end
    returning count, started_at::text`, [attemptId]);
  if (attempt.count > 10) return reply.code(429).send({ error: "Забагато спроб входу. Спробуйте пізніше." });
  async function releaseAttempt() {
    await pool.query("update login_attempts set count = greatest(count - 1, 0) where id = $1 and started_at = $2", [attemptId, attempt.started_at]);
  }
  const parsed = z.object({ code: z.string().regex(/^\d{6}$/) }).safeParse(request.body);
  const token = randomBytes(32).toString("hex");
  let user;
  try {
    user = parsed.success ? await db.transaction(async (tx) => {
      const [matched] = await tx.select().from(users).where(eq(users.keyCode, parsed.data.code)).for("update");
      if (!matched?.active) return undefined;
      await tx.insert(sessions).values({ id: sessionId(token), userId: matched.id });
      const [link] = await tx.select({ userId: telegramLinks.userId }).from(telegramLinks).where(eq(telegramLinks.userId, matched.id));
      return { ...matched, telegramLinked: Boolean(link) };
    }) : undefined;
  } catch (error) {
    await releaseAttempt();
    throw error;
  }
  if (!user) {
    return reply.code(401).send({ error: "Невірний код або обліковий запис неактивний." });
  }
  await releaseAttempt();
  reply.setCookie(sessionCookie, token, { httpOnly: true, secure, sameSite: "strict", path: "/", maxAge: sessionMaxAge });
  return { id: user.id, name: user.name, role: user.role, telegramLinked: user.telegramLinked, confidentialAccess: user.confidentialAccess };
});

const telegramAuthInput = z.object({ initData: z.string().min(1).max(8192) }).strict();
const telegramWebAppUser = z.object({ id: z.number().int().positive() }).passthrough();
function validatedTelegramUser(initData: string) {
  if (!telegramToken) return undefined;
  const params = new URLSearchParams(initData);
  const receivedHash = params.get("hash");
  const authDate = Number(params.get("auth_date"));
  const rawUser = params.get("user");
  if (!receivedHash || !/^[a-f0-9]{64}$/i.test(receivedHash) || !Number.isInteger(authDate) || !rawUser) return undefined;
  const age = Math.floor(Date.now() / 1000) - authDate;
  if (age < -60 || age > 10 * 60) return undefined;
  params.delete("hash");
  const dataCheckString = [...params.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([key, value]) => `${key}=${value}`).join("\n");
  const secretKey = createHmac("sha256", "WebAppData").update(telegramToken).digest();
  const expectedHash = createHmac("sha256", secretKey).update(dataCheckString).digest();
  const actualHash = Buffer.from(receivedHash, "hex");
  if (actualHash.length !== expectedHash.length || !timingSafeEqual(actualHash, expectedHash)) return undefined;
  try {
    const parsed = telegramWebAppUser.safeParse(JSON.parse(rawUser));
    return parsed.success ? parsed.data : undefined;
  } catch { return undefined; }
}

app.post("/api/auth/telegram", async (request, reply) => {
  const input = telegramAuthInput.safeParse(request.body);
  const telegramUser = input.success ? validatedTelegramUser(input.data.initData) : undefined;
  if (!telegramUser) return reply.code(401).send({ error: "Не вдалося підтвердити вхід через Telegram." });
  const token = randomBytes(32).toString("hex");
  const currentToken = request.cookies[sessionCookie];
  const result = await db.transaction(async (tx) => {
    const [matched] = await tx.select({ id: users.id, name: users.name, role: users.role, active: users.active, confidentialAccess: users.confidentialAccess }).from(telegramLinks).innerJoin(users, eq(users.id, telegramLinks.userId)).where(eq(telegramLinks.telegramUserId, telegramUser.id)).for("share");
    const currentSessionId = validSession(currentToken) ? sessionId(currentToken) : undefined;
    const [existing] = currentSessionId ? await tx.select({ userId: sessions.userId }).from(sessions).where(and(eq(sessions.id, currentSessionId), sessionAlive)).for("update") : [];
    if (!matched?.active) {
      if (existing && currentSessionId) await tx.delete(sessions).where(eq(sessions.id, currentSessionId));
      return undefined;
    }
    if (existing?.userId === matched.id) return { user: matched, reused: true };
    if (existing && currentSessionId) await tx.delete(sessions).where(eq(sessions.id, currentSessionId));
    await tx.insert(sessions).values({ id: sessionId(token), userId: matched.id });
    return { user: matched, reused: false };
  });
  if (!result) {
    reply.clearCookie(sessionCookie, { path: "/" });
    return reply.code(403).send({ error: "Telegram не прив’язано до активного користувача GIS." });
  }
  if (!result.reused) reply.setCookie(sessionCookie, token, { httpOnly: true, secure, sameSite: "strict", path: "/", maxAge: sessionMaxAge });
  return { id: result.user.id, name: result.user.name, role: result.user.role, telegramLinked: true, confidentialAccess: result.user.confidentialAccess };
});

app.get("/api/auth/me", async (request, reply) => {
  const user = await currentUser(request.cookies[sessionCookie]);
  if (!user) return reply.code(401).send({ error: "Сесію завершено." });
  return user;
});
app.post("/api/auth/logout", async (request, reply) => {
  const token = request.cookies[sessionCookie];
  if (validSession(token)) await db.delete(sessions).where(eq(sessions.id, sessionId(token)));
  reply.clearCookie(sessionCookie, { path: "/" });
  return { ok: true };
});
app.post("/api/auth/browser-link", async (request, reply) => {
  const user = await currentUser(request.cookies[sessionCookie]);
  if (!user) return reply.code(401).send({ error: "Сесію завершено." });
  const token = randomBytes(32).toString("base64url");
  await db.insert(browserAuthTokens).values({ tokenHash: createHash("sha256").update(token).digest("hex"), userId: user.id, expiresAt: new Date(Date.now() + 60_000) });
  return { code: token };
});
app.post("/api/auth/browser-redeem", async (request, reply) => {
  const parsed = z.object({ code: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict().safeParse(request.body);
  if (!parsed.success) return reply.code(401).send({ error: "Посилання недійсне або вже використане. Створіть нове." });
  const token = randomBytes(32).toString("hex");
  const result = await db.transaction(async (tx) => {
    const [claimed] = await tx.update(browserAuthTokens).set({ usedAt: new Date() }).where(and(eq(browserAuthTokens.tokenHash, createHash("sha256").update(parsed.data.code).digest("hex")), isNull(browserAuthTokens.usedAt), gt(browserAuthTokens.expiresAt, new Date()))).returning({ userId: browserAuthTokens.userId });
    if (!claimed) return undefined;
    const [user] = await tx.select({ id: users.id, name: users.name, role: users.role, active: users.active }).from(users).where(eq(users.id, claimed.userId)).for("update");
    if (!user?.active) return { inactive: true as const };
    await tx.insert(sessions).values({ id: sessionId(token), userId: user.id });
    await tx.insert(audit).values({ actorId: user.id, entityType: "user", entityId: user.id, action: "BROWSER_LOGIN" });
    return { user, inactive: false as const };
  });
  if (!result) return reply.code(401).send({ error: "Посилання прострочене, недійсне або вже використане. Створіть нове." });
  if (result.inactive) return reply.code(403).send({ error: "Обліковий запис неактивний." });
  reply.setCookie(sessionCookie, token, { httpOnly: true, secure, sameSite: "strict", path: "/", maxAge: sessionMaxAge });
  return { ok: true };
});

const googleOAuthInput = z.object({ returnPath: z.string().max(500).regex(/^\/(?!\/)[^\\]*$/), telegram: z.boolean() }).strict();
const googleStateHash = (state: string) => createHash("sha256").update(state).digest("hex");
const googleOAuthResult = (ok: boolean, telegram: boolean, returnPath: string, failure?: string) => {
  const link = telegram && telegramUsername ? `https://t.me/${telegramUsername}?startapp` : returnPath;
  const message = ok ? "Google Drive підключено. Поверніться до GIS Calendar." : failure ?? "Не вдалося підключити Google Drive. Спробуйте ще раз у GIS Calendar.";
  return `<!doctype html><html lang="uk"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Google Drive — GIS Calendar</title><body data-success="${ok ? "1" : "0"}" data-telegram="${telegram ? "1" : "0"}" style="font:16px system-ui;padding:24px;max-width:480px;margin:auto"><h1>${message}</h1><p><a id="return" href="${link.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}">${telegram ? "Повернутися до Telegram" : "Повернутися до GIS Calendar"}</a></p><script src="/google-oauth-result.js" defer></script></body></html>`;
};

app.get("/api/google/status", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const [account] = await db.select({ email: googleDriveAccounts.email, reconnectRequired: googleDriveAccounts.reconnectRequired }).from(googleDriveAccounts).where(eq(googleDriveAccounts.userId, actor.id));
  return { configured: Boolean(googleConfig()), connected: Boolean(account), email: account?.email ?? null, reconnectRequired: account?.reconnectRequired ?? false };
});

app.post("/api/google/oauth/start", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const config = googleConfig();
  if (!config) return reply.code(503).send({ error: "Google Drive не налаштовано на сервері." });
  const input = googleOAuthInput.safeParse(request.body);
  if (!input.success) return reply.code(400).send({ error: "Некоректна сторінка повернення." });
  const state = randomBytes(32).toString("base64url"), verifier = randomBytes(48).toString("base64url");
  await db.insert(googleOAuthStates).values({ stateHash: googleStateHash(state), userId: actor.id, verifier: encryptGoogleSecret(verifier, config.key), returnPath: input.data.returnPath, telegram: input.data.telegram, expiresAt: new Date(Date.now() + 10 * 60_000) });
  request.log.info({ surface: input.data.telegram ? "telegram" : "browser" }, "Google OAuth prepared");
  return { url: googleAuthorizationUrl(config, state, verifier) };
});

app.get("/api/google/oauth/callback", async (request, reply) => {
  reply.header("Referrer-Policy", "no-referrer");
  const query = z.object({ state: z.string().regex(/^[A-Za-z0-9_-]{43}$/), code: z.string().optional(), error: z.string().optional() }).passthrough().safeParse(request.query);
  if (!query.success) return reply.code(400).type("text/html").send(googleOAuthResult(false, false, "/"));
  const config = googleConfig();
  if (!config) return reply.code(503).type("text/html").send(googleOAuthResult(false, false, "/"));
  const [state] = await db.update(googleOAuthStates).set({ usedAt: new Date() }).where(and(eq(googleOAuthStates.stateHash, googleStateHash(query.data.state)), isNull(googleOAuthStates.usedAt), gt(googleOAuthStates.expiresAt, new Date()))).returning();
  if (!state) { request.log.warn("Google OAuth state expired or already used"); return reply.code(400).type("text/html").send(googleOAuthResult(false, false, "/", "Посилання Google застаріло або вже використане. Почніть підключення знову в GIS Calendar.")); }
  if (query.data.error || !query.data.code) { request.log.warn("Google OAuth authorization was declined"); return reply.code(400).type("text/html").send(googleOAuthResult(false, state.telegram, state.returnPath, "Доступ до Google Drive не надано. Почніть підключення знову в GIS Calendar.")); }
  const [actor] = await db.select({ active: users.active }).from(users).where(eq(users.id, state.userId));
  if (!actor?.active) return reply.code(403).type("text/html").send(googleOAuthResult(false, state.telegram, state.returnPath));
  let oauthStage = "token_exchange";
  try {
    const tokens = await exchangeGoogleCode(config, query.data.code, decryptGoogleSecret(state.verifier, config.key));
    if (!tokens.access_token || !tokens.refresh_token || !tokens.scope?.split(" ").includes("https://www.googleapis.com/auth/drive.readonly")) throw new GoogleAccessError(false, "Google не надав потрібного доступу.");
    oauthStage = "account_profile";
    const about = await googleDriveFetch(tokens.access_token, "about?fields=user(emailAddress)");
    const profile = await about.json() as { user?: { emailAddress?: string } };
    if (!profile.user?.emailAddress) throw new GoogleAccessError(false, "Не вдалося отримати адресу Google-акаунта.");
    oauthStage = "account_save";
    const [old] = await db.select({ refreshToken: googleDriveAccounts.refreshToken }).from(googleDriveAccounts).where(eq(googleDriveAccounts.userId, state.userId));
    await db.insert(googleDriveAccounts).values({ userId: state.userId, email: profile.user.emailAddress, accessToken: encryptGoogleSecret(tokens.access_token, config.key), refreshToken: encryptGoogleSecret(tokens.refresh_token, config.key), accessExpiresAt: new Date(Date.now() + Math.max(60, tokens.expires_in ?? 3600) * 1000), reconnectRequired: false }).onConflictDoUpdate({ target: googleDriveAccounts.userId, set: { email: profile.user.emailAddress, accessToken: encryptGoogleSecret(tokens.access_token, config.key), refreshToken: encryptGoogleSecret(tokens.refresh_token, config.key), accessExpiresAt: new Date(Date.now() + Math.max(60, tokens.expires_in ?? 3600) * 1000), reconnectRequired: false, updatedAt: new Date() } });
    if (old && decryptGoogleSecret(old.refreshToken, config.key) !== tokens.refresh_token) void revokeGoogleToken(decryptGoogleSecret(old.refreshToken, config.key)).catch(() => undefined);
    return reply.type("text/html").send(googleOAuthResult(true, state.telegram, state.returnPath));
  } catch (error) {
    request.log.warn({ oauthStage }, "Google OAuth callback failed");
    return reply.code(400).type("text/html").send(googleOAuthResult(false, state.telegram, state.returnPath, error instanceof GoogleAccessError ? error.message : undefined));
  }
});

app.delete("/api/google/account", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const config = googleConfig();
  if (!config) return reply.code(503).send({ error: "Google Drive не налаштовано на сервері." });
  const [account] = await db.select().from(googleDriveAccounts).where(eq(googleDriveAccounts.userId, actor.id));
  if (!account) return { ok: true };
  try { await revokeGoogleToken(decryptGoogleSecret(account.refreshToken, config.key)); }
  catch { return reply.code(503).send({ error: "Не вдалося відкликати доступ Google. Спробуйте ще раз." }); }
  await db.delete(googleDriveAccounts).where(eq(googleDriveAccounts.userId, actor.id));
  return { ok: true };
});

async function googleAccessToken(userId: string) {
  const config = googleConfig();
  if (!config) throw new GoogleAccessError(false, "Google Drive не налаштовано на сервері.");
  const [account] = await db.select().from(googleDriveAccounts).where(eq(googleDriveAccounts.userId, userId));
  if (!account || account.reconnectRequired) throw new GoogleAccessError(true, "Підключіть Google Drive повторно.");
  if (account.accessExpiresAt.getTime() > Date.now() + 60_000) return decryptGoogleSecret(account.accessToken, config.key);
  try {
    const token = await refreshGoogleToken(config, decryptGoogleSecret(account.refreshToken, config.key));
    const [updated] = await db.update(googleDriveAccounts).set({ accessToken: encryptGoogleSecret(token.access_token!, config.key), accessExpiresAt: new Date(Date.now() + Math.max(60, token.expires_in ?? 3600) * 1000), updatedAt: new Date() }).where(and(eq(googleDriveAccounts.userId, userId), eq(googleDriveAccounts.refreshToken, account.refreshToken))).returning({ userId: googleDriveAccounts.userId });
    if (!updated) throw new GoogleAccessError(false, "Google-акаунт змінився. Спробуйте ще раз.");
    return token.access_token!;
  } catch (error) {
    if (error instanceof GoogleAccessError && error.reconnect) await db.update(googleDriveAccounts).set({ reconnectRequired: true }).where(and(eq(googleDriveAccounts.userId, userId), eq(googleDriveAccounts.refreshToken, account.refreshToken)));
    throw error;
  }
}

const googleListQuery = z.object({ section: z.enum(["mine", "shared"]).default("mine"), folderId: z.string().max(200).optional(), search: z.string().trim().max(100).optional(), pageToken: z.string().max(2000).optional() });
app.get("/api/google/files", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const input = googleListQuery.safeParse(request.query);
  if (!input.success) return reply.code(400).send({ error: "Некоректний запит." });
  const [sourceAccount] = await db.select({ refreshToken: googleDriveAccounts.refreshToken }).from(googleDriveAccounts).where(eq(googleDriveAccounts.userId, actor.id));
  try {
    const token = await googleAccessToken(actor.id);
    const conditions = ["trashed = false"];
    if (input.data.search) conditions.push(`name contains '${input.data.search.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`);
    if (input.data.folderId) conditions.push(`'${input.data.folderId.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}' in parents`);
    else if (input.data.section === "shared") conditions.push("sharedWithMe = true");
    else conditions.push(input.data.search ? "'me' in owners" : "'root' in parents");
    const params = new URLSearchParams({ q: conditions.join(" and "), fields: "nextPageToken,files(id,name,mimeType,size,thumbnailLink,capabilities(canDownload))", pageSize: "50", orderBy: "folder,name", supportsAllDrives: "true", includeItemsFromAllDrives: "true" });
    if (input.data.pageToken) params.set("pageToken", input.data.pageToken);
    const response = await googleDriveFetch(token, `files?${params}`);
    const data = await response.json() as { nextPageToken?: string; files?: { id: string; name: string; mimeType: string; size?: string; thumbnailLink?: string; capabilities?: { canDownload?: boolean } }[] };
    return { nextPageToken: data.nextPageToken ?? null, files: (data.files ?? []).map((file) => ({ id: file.id, name: file.name, mimeType: file.mimeType, size: file.size ? Number(file.size) : null, canDownload: file.capabilities?.canDownload !== false, supported: supportedGoogleFile(file.mimeType), hasThumbnail: Boolean(file.thumbnailLink) })) };
  } catch (error) {
    if (error instanceof GoogleAccessError) {
      if (error.reconnect && sourceAccount) await db.update(googleDriveAccounts).set({ reconnectRequired: true }).where(and(eq(googleDriveAccounts.userId, actor.id), eq(googleDriveAccounts.refreshToken, sourceAccount.refreshToken)));
      return reply.code(error.reconnect ? 401 : 502).send({ error: error.message, reconnectRequired: error.reconnect });
    }
    throw error;
  }
});

app.get("/api/google/files/:fileId/thumbnail", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const parsed = z.object({ fileId: z.string().min(1).max(200).regex(/^[A-Za-z0-9_-]+$/) }).safeParse(request.params);
  if (!parsed.success) return reply.code(400).send({ error: "Некоректний ідентифікатор файла." });
  const [sourceAccount] = await db.select({ refreshToken: googleDriveAccounts.refreshToken }).from(googleDriveAccounts).where(eq(googleDriveAccounts.userId, actor.id));
  try {
    const token = await googleAccessToken(actor.id);
    const metadata = await googleDriveFetch(token, `files/${encodeURIComponent(parsed.data.fileId)}?fields=thumbnailLink,trashed&supportsAllDrives=true`);
    const file = await metadata.json() as { thumbnailLink?: string; trashed?: boolean };
    if (file.trashed || !file.thumbnailLink) return reply.code(404).send({ error: "Мініатюру не знайдено." });
    const url = new URL(file.thumbnailLink);
    if (url.protocol !== "https:" || !(url.hostname === "drive.google.com" || url.hostname.endsWith(".googleusercontent.com"))) return reply.code(502).send({ error: "Некоректне посилання на мініатюру." });
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(15_000) });
    const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (!response.ok || !type || !["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"].includes(type) || !response.body) return reply.code(502).send({ error: "Мініатюра недоступна." });
    const limit = 2 * 1024 * 1024;
    if (Number(response.headers.get("content-length")) > limit) { await response.body.cancel(); return reply.code(502).send({ error: "Мініатюра завелика." }); }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); return reply.code(502).send({ error: "Мініатюра завелика." }); }
      chunks.push(value);
    }
    return reply.type(type).send(Buffer.concat(chunks, size));
  } catch (error) {
    if (error instanceof GoogleAccessError) {
      if (error.reconnect && sourceAccount) await db.update(googleDriveAccounts).set({ reconnectRequired: true }).where(and(eq(googleDriveAccounts.userId, actor.id), eq(googleDriveAccounts.refreshToken, sourceAccount.refreshToken)));
      return reply.code(error.reconnect ? 401 : 502).send({ error: error.message });
    }
    return reply.code(502).send({ error: "Не вдалося отримати мініатюру." });
  }
});

const roles = z.enum(["MANAGER", "PRODUCTION_HEAD", "PRODUCTION_EMPLOYEE"]);
const uuidParam = z.object({ id: z.string().uuid() });
const createUser = z.object({ name: z.string().trim().min(1), role: roles, phone: z.string().trim().nullable().optional(), foreman: z.boolean().optional() }).strict();
const updateUser = createUser.partial().extend({ active: z.boolean().optional(), confidentialAccess: z.boolean().optional(), expectedUpdatedAt: z.iso.datetime({ offset: true }).optional() }).strict();

async function currentUser(token: string | undefined) {
  if (!validSession(token)) return undefined;
  const [user] = await db.select({ id: users.id, name: users.name, role: users.role, active: users.active, confidentialAccess: users.confidentialAccess, telegramLinked: sql<boolean>`${telegramLinks.userId} is not null` }).from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id)).leftJoin(telegramLinks, eq(telegramLinks.userId, users.id)).where(and(eq(sessions.id, sessionId(token)), sessionAlive)).limit(1);
  return user?.active ? user : undefined;
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
type NotificationChange = NonNullable<NotificationPayload["changes"]>[number];
const notificationFields: Record<string, string> = { name: "Назва", managerId: "Менеджер", workTypeId: "Тип робіт", address: "Адреса", locationUrl: "Локація", volume: "Обсяг робіт", information: "Коментар", desiredStart: "Бажаний початок", desiredEnd: "Бажане завершення", plannedStart: "Плановий початок", plannedEnd: "Планове завершення", employees: "Бригада", responsible: "Відповідальний", vehicles: "Автомобілі" };
async function describeChanges(tx: Transaction, changes: { field: string; before: string | null; after: string | null }[]): Promise<NotificationChange[]> {
  const userIds = new Set<string>(), vehicleIds = new Set<string>(), typeIds = new Set<string>();
  for (const change of changes) {
    const target = ["managerId", "employees", "responsible"].includes(change.field) ? userIds : change.field === "vehicles" ? vehicleIds : change.field === "workTypeId" ? typeIds : null;
    if (target) for (const value of [change.before, change.after]) for (const id of (value ?? "").split(",")) if (id) target.add(id);
  }
  const [people, cars, types] = await Promise.all([
    userIds.size ? tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [...userIds])) : [],
    vehicleIds.size ? tx.select({ id: vehicles.id, name: vehicles.name, registration: vehicles.registration }).from(vehicles).where(inArray(vehicles.id, [...vehicleIds])) : [],
    typeIds.size ? tx.select({ id: workTypes.id, name: workTypes.name }).from(workTypes).where(inArray(workTypes.id, [...typeIds])) : [],
  ]);
  const names = new Map([...people.map((person) => [person.id, person.name] as const), ...cars.map((car) => [car.id, `${car.name} (${car.registration})`] as const), ...types.map((type) => [type.id, type.name] as const)]);
  return changes.map(({ field, before, after }) => {
    const translate = (value: string | null) => value && ["managerId", "workTypeId", "employees", "responsible", "vehicles"].includes(field) ? value.split(",").map((id) => names.get(id) ?? id).join(", ") : value;
    return { field: notificationFields[field] ?? field, before: translate(before), after: translate(after) };
  });
}
type NotificationValue = { userId: string; type: string; projectId: string; subjectUserId: string; payload: NotificationPayload; eventKey?: string };
async function createNotifications(tx: Transaction, values: NotificationValue[], attachmentIds: string[] = [], attachmentRecipientIds?: Set<string>) {
  if (!values.length) return;
  const created = await tx.insert(notifications).values(values).onConflictDoNothing().returning({ id: notifications.id, userId: notifications.userId });
  if (!created.length) return;
  const linked = await tx.select({ userId: telegramLinks.userId }).from(telegramLinks).where(inArray(telegramLinks.userId, created.map((item) => item.userId)));
  const linkedIds = new Set(linked.map((item) => item.userId));
  const deliveries = created.filter((item) => linkedIds.has(item.userId)).map((item) => ({ notificationId: item.id }));
  if (deliveries.length) await tx.insert(telegramDeliveries).values(deliveries);
  const attachmentDeliveries = created
    .filter((item) => linkedIds.has(item.userId) && (!attachmentRecipientIds || attachmentRecipientIds.has(item.userId)))
    .flatMap((item) => attachmentIds.map((attachmentId) => ({ notificationId: item.id, attachmentId, nextAttemptAt: new Date(Date.now() + 3_000) })));
  if (attachmentDeliveries.length) await tx.insert(telegramAttachmentDeliveries).values(attachmentDeliveries).onConflictDoNothing();
}
async function deletePendingTelegramDeliveries(tx: Transaction, userId: string) {
  const pendingAttachments = await tx.select({ id: telegramAttachmentDeliveries.notificationId }).from(telegramAttachmentDeliveries)
    .innerJoin(notifications, eq(notifications.id, telegramAttachmentDeliveries.notificationId))
    .where(and(eq(notifications.userId, userId), isNull(telegramAttachmentDeliveries.sentAt)));
  if (pendingAttachments.length) await tx.delete(telegramAttachmentDeliveries).where(inArray(telegramAttachmentDeliveries.notificationId, [...new Set(pendingAttachments.map((item) => item.id))]));
  const pending = await tx.select({ id: telegramDeliveries.notificationId }).from(telegramDeliveries)
    .innerJoin(notifications, eq(notifications.id, telegramDeliveries.notificationId))
    .where(and(eq(notifications.userId, userId), isNull(telegramDeliveries.sentAt)));
  if (pending.length) {
    const notificationIds = pending.map((item) => item.id);
    await tx.delete(telegramDeliveries).where(inArray(telegramDeliveries.notificationId, notificationIds));
  }
}
async function activeRecipients(tx: Transaction, ids: Iterable<string>, actorId: string) {
  const unique = [...new Set(ids)].filter((id) => id !== actorId);
  if (!unique.length) return [];
  return (await tx.select({ id: users.id }).from(users).where(and(inArray(users.id, unique), eq(users.active, true)))).map((item) => item.id);
}
async function projectPayload(tx: Transaction, project: typeof projects.$inferSelect, changes: NotificationChange[] = []): Promise<NotificationPayload> {
  const [manager] = await tx.select({ name: users.name }).from(users).where(eq(users.id, project.managerId));
  const [workType] = await tx.select({ name: workTypes.name }).from(workTypes).where(eq(workTypes.id, project.workTypeId));
  const crew = await tx.select({ name: users.name, responsible: assignments.responsible }).from(assignments).innerJoin(users, eq(assignments.userId, users.id)).where(eq(assignments.projectId, project.id));
  const cars = await tx.select({ name: vehicles.name, registration: vehicles.registration }).from(projectVehicles).innerJoin(vehicles, eq(projectVehicles.vehicleId, vehicles.id)).where(eq(projectVehicles.projectId, project.id));
  return { projectName: project.name, manager: manager?.name ?? "", address: project.address, locationUrl: project.locationUrl, start: project.plannedStart ?? project.desiredStart, end: project.plannedEnd ?? project.desiredEnd, workType: workType?.name ?? "", volume: project.volume, information: project.information, responsible: crew.find((person) => person.responsible)?.name ?? null, team: crew.map((person) => person.name), vehicles: cars.map((car) => `${car.name} (${car.registration})`), ...(changes.length ? { changes } : {}) };
}
async function telegramAttachmentIds(tx: Transaction, projectId: string) {
  const telegramFileLimit = 50 * 1024 * 1024;
  return (await tx.select({ id: attachments.id }).from(attachments).where(and(eq(attachments.projectId, projectId), isNull(attachments.deletedAt), lte(attachments.size, telegramFileLimit)))).map((item) => item.id);
}
async function managementRecipients(tx: Transaction, actor: { id: string; role: string }, project: typeof projects.$inferSelect) {
  if (actor.role === "MANAGER") return activeRecipients(tx, (await tx.select({ id: users.id }).from(users).where(eq(users.role, "PRODUCTION_HEAD"))).map((item) => item.id), actor.id);
  if (actor.role === "PRODUCTION_HEAD") return activeRecipients(tx, [project.managerId], actor.id);
  if (actor.role === "ADMIN") {
    const heads = await tx.select({ id: users.id }).from(users).where(eq(users.role, "PRODUCTION_HEAD"));
    return activeRecipients(tx, [project.managerId, ...heads.map((item) => item.id)], actor.id);
  }
  return [];
}
async function notifyChanged(tx: Transaction, actor: { id: string }, project: typeof projects.$inferSelect, recipientIds: string[], changes: NotificationChange[], attachmentRecipientIds?: Set<string>) {
  if (!recipientIds.length || !changes.length) return;
  const payload = await projectPayload(tx, project, changes);
  const recipients = await activeRecipients(tx, recipientIds, actor.id);
  const attachmentIds = attachmentRecipientIds?.size ? await telegramAttachmentIds(tx, project.id) : [];
  await createNotifications(tx, recipients.map((userId) => ({ userId, type: "PROJECT_CHANGED", projectId: project.id, subjectUserId: actor.id, payload, eventKey: `PROJECT_CHANGED:${project.id}:${project.updatedAt.toISOString()}:${userId}` })), attachmentIds, attachmentRecipientIds);
}
async function notifyAssignments(tx: Transaction, actor: { id: string }, project: typeof projects.$inferSelect, rows: (typeof assignments.$inferSelect)[], type: "EMPLOYEE_ASSIGNED" | "EMPLOYEE_REMOVED" | "PROJECT_ARCHIVED_EMPLOYEE", changes: NotificationChange[] = []) {
  const recipients = await activeRecipients(tx, rows.map((row) => row.userId), actor.id);
  const allowed = new Set(recipients), payload = await projectPayload(tx, project, changes);
  const attachmentIds = type === "EMPLOYEE_ASSIGNED" ? await telegramAttachmentIds(tx, project.id) : [];
  await createNotifications(tx, rows.filter((row) => allowed.has(row.userId)).map((row) => ({ userId: row.userId, type, projectId: project.id, subjectUserId: actor.id, payload, eventKey: `${type}:${row.id}` })), attachmentIds);
  if (type === "EMPLOYEE_ASSIGNED" && rows.length) await tx.update(assignments).set({ notifiedAt: new Date() }).where(inArray(assignments.id, rows.map((row) => row.id)));
}
async function notifyProject(tx: Transaction, actor: { id: string; role: string }, project: typeof projects.$inferSelect, event: "created" | "planned" | "changed" | "archived", changes: NotificationChange[] = []) {
  const planned = Boolean(project.plannedStart);
  const confirmedAndPlanned = Boolean(project.confirmedAt && planned);
  const managers = await managementRecipients(tx, actor, project);
  if (event === "created") {
    const heads = await tx.select({ id: users.id }).from(users).where(eq(users.role, "PRODUCTION_HEAD"));
    const recipients = await activeRecipients(tx, heads.map((item) => item.id), actor.id);
    const payload = await projectPayload(tx, project);
    await createNotifications(tx, recipients.map((userId) => ({ userId, type: "PROJECT_CREATED_V2", projectId: project.id, subjectUserId: actor.id, payload, eventKey: `PROJECT_CREATED:${project.id}:${userId}` })));
    return;
  }
  if (event === "changed") {
    await notifyChanged(tx, actor, project, managers, changes);
    return;
  }
  const payload = await projectPayload(tx, project);
  const type = event === "planned" ? "PROJECT_PLANNED" : "PROJECT_ARCHIVED_V2";
  await createNotifications(tx, managers.map((userId) => ({ userId, type, projectId: project.id, subjectUserId: actor.id, payload, eventKey: `${type}:${project.id}:${project.updatedAt.toISOString()}:${userId}` })));
  if (event === "planned" && confirmedAndPlanned) {
    const rows = await tx.select().from(assignments).where(and(eq(assignments.projectId, project.id), isNull(assignments.notifiedAt)));
    await notifyAssignments(tx, actor, project, rows, "EMPLOYEE_ASSIGNED");
  }
  if (event === "archived" && confirmedAndPlanned) {
    const rows = await tx.select().from(assignments).where(eq(assignments.projectId, project.id));
    await notifyAssignments(tx, actor, project, rows, "PROJECT_ARCHIVED_EMPLOYEE");
  }
}
async function sessionStillValid(tx: Transaction, token: string | undefined, actor: { id: string; role: string }) {
  if (!validSession(token)) return "unauthorized" as const;
  const [current] = await tx.select({ id: users.id, role: users.role, active: users.active }).from(users).where(eq(users.id, actor.id)).for("share");
  if (!current?.active) return "unauthorized" as const;
  const [session] = await tx.select({ id: sessions.id }).from(sessions).where(and(eq(sessions.id, sessionId(token)), eq(sessions.userId, actor.id), sessionAlive)).for("share");
  if (!session) return "unauthorized" as const;
  return current.role === actor.role ? "ok" as const : "changed" as const;
}

async function requireAdmin(request: import("fastify").FastifyRequest, reply: import("fastify").FastifyReply) {
  const user = await currentUser(request.cookies[sessionCookie]);
  if (!user) { await reply.code(401).send({ error: "Потрібно увійти." }); return undefined; }
  if (user.role !== "ADMIN") { await reply.code(403).send({ error: "Недостатньо прав." }); return undefined; }
  return user;
}

app.get("/api/users", async (request, reply) => {
  const actor = await requireAdmin(request, reply);
  if (!actor) return;
  return db.transaction(async (tx) => {
    if (await sessionStillValid(tx, request.cookies[sessionCookie], actor) !== "ok") throw new SessionExpired();
    return tx.select({ id: users.id, name: users.name, role: users.role, phone: users.phone, active: users.active, foreman: users.foreman, confidentialAccess: users.confidentialAccess, keyCode: users.keyCode, createdAt: users.createdAt, updatedAt: users.updatedAt, telegramLinked: sql<boolean>`${telegramLinks.userId} is not null`, telegramUsername: telegramLinks.username, telegramDeliveryError: sql<boolean>`exists (select 1 from ${telegramDeliveries} inner join ${notifications} on ${notifications.id} = ${telegramDeliveries.notificationId} where ${notifications.userId} = ${users.id} and ${telegramDeliveries.failedAt} is not null)` }).from(users).leftJoin(telegramLinks, eq(telegramLinks.userId, users.id));
  });
});

app.post("/api/telegram/link", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  if (!telegramToken || !telegramUsername || !telegramWebhookSecret) return reply.code(503).send({ error: "Telegram-бот ще не налаштований." });
  const rawToken = randomBytes(24).toString("base64url");
  const tokenHash = createHash("sha256").update(rawToken).digest("hex");
  const result = await db.transaction(async (tx) => {
    if (await sessionStillValid(tx, request.cookies[sessionCookie], actor) !== "ok") throw new SessionExpired();
    const [linked] = await tx.select({ userId: telegramLinks.userId }).from(telegramLinks).where(eq(telegramLinks.userId, actor.id));
    if (linked) return "linked" as const;
    await tx.delete(telegramLinkTokens).where(and(eq(telegramLinkTokens.userId, actor.id), isNull(telegramLinkTokens.usedAt)));
    await tx.insert(telegramLinkTokens).values({ tokenHash, userId: actor.id, expiresAt: new Date(Date.now() + 10 * 60_000) });
    return "created" as const;
  });
  if (result === "linked") return reply.code(409).send({ error: "Telegram уже підключено." });
  return { url: `https://t.me/${telegramUsername}?start=${rawToken}` };
});

app.delete("/api/users/:id/telegram", async (request, reply) => {
  const actor = await requireAdmin(request, reply);
  if (!actor) return;
  const params = uuidParam.safeParse(request.params);
  if (!params.success) return reply.code(400).send({ error: "Некоректний ідентифікатор." });
  return db.transaction(async (tx) => {
    if (await sessionStillValid(tx, request.cookies[sessionCookie], actor) !== "ok") throw new SessionExpired();
    await deletePendingTelegramDeliveries(tx, params.data.id);
    const [removed] = await tx.delete(telegramLinks).where(eq(telegramLinks.userId, params.data.id)).returning({ userId: telegramLinks.userId });
    if (!removed) return reply.code(404).send({ error: "Telegram не підключено." });
    await tx.insert(audit).values({ actorId: actor.id, entityType: "user", entityId: params.data.id, action: "TELEGRAM_UNLINK" });
    return { ok: true };
  });
});

app.post("/api/users", async (request, reply) => {
  const actor = await requireAdmin(request, reply);
  if (!actor) return;
  const input = createUser.safeParse(request.body);
  if (!input.success || (input.data.foreman && input.data.role !== "PRODUCTION_EMPLOYEE")) return reply.code(400).send({ error: "Некоректні дані користувача." });
  for (let i = 0; i < 20; i++) {
    try {
      const result = await db.transaction(async (tx) => {
        if (await sessionStillValid(tx, request.cookies[sessionCookie], actor) !== "ok") throw new SessionExpired();
        const [user] = await tx.insert(users).values({ ...input.data, phone: input.data.phone || null, foreman: input.data.foreman ?? false, keyCode: String(randomInt(0, 1_000_000)).padStart(6, "0") }).returning();
        await tx.insert(audit).values({ actorId: actor.id, entityType: "user", entityId: user.id, action: "CREATE" });
        return user;
      });
      return reply.code(201).send(result);
    } catch (error) {
      if ((error as { cause?: { code?: string; constraint?: string } }).cause?.constraint !== "users_key_code_unique") throw error;
    }
  }
  return reply.code(503).send({ error: "Не вдалося створити унікальний код." });
});

app.patch("/api/users/:id", async (request, reply) => {
  const actor = await requireAdmin(request, reply);
  if (!actor) return;
  const params = uuidParam.safeParse(request.params), input = updateUser.safeParse(request.body);
  if (!params.success || !input.success || !Object.keys(input.data).some((key) => key !== "expectedUpdatedAt")) return reply.code(400).send({ error: "Некоректні дані користувача." });
  const { expectedUpdatedAt, ...changes } = input.data;
  return db.transaction(async (tx) => {
        if (await sessionStillValid(tx, request.cookies[sessionCookie], actor) !== "ok") throw new SessionExpired();
    const [old] = await tx.select().from(users).where(eq(users.id, params.data.id)).for("update");
    if (!old) return reply.code(404).send({ error: "Користувача не знайдено." });
    if (expectedUpdatedAt && new Date(expectedUpdatedAt).getTime() !== old.updatedAt.getTime()) return reply.code(409).send({ error: "Профіль змінився. Оновіть дані перед збереженням." });
    if (old.role === "ADMIN" && (changes.role !== undefined || changes.active === false)) return reply.code(403).send({ error: "Роль і активність адміністратора захищені." });
    const nextRole = changes.role ?? old.role;
    const nextForeman = changes.foreman ?? (nextRole === "PRODUCTION_EMPLOYEE" ? old.foreman : false);
    if (nextForeman && nextRole !== "PRODUCTION_EMPLOYEE") return reply.code(400).send({ error: "Бригадиром може бути лише працівник виробництва." });
    const next = { ...changes, ...(changes.phone !== undefined ? { phone: changes.phone || null } : {}), foreman: nextForeman };
    const [updated] = await tx.update(users).set({ ...next, updatedAt: sql`greatest(clock_timestamp(), ${users.updatedAt} + interval '1 millisecond')` }).where(eq(users.id, old.id)).returning();
    for (const field of ["name", "role", "phone", "active", "foreman", "confidentialAccess"] as const) {
      if (old[field] !== updated[field]) await tx.insert(audit).values({ actorId: actor.id, entityType: "user", entityId: old.id, action: field === "confidentialAccess" ? updated.confidentialAccess ? "CONFIDENTIAL_ACCESS_GRANT" : "CONFIDENTIAL_ACCESS_REVOKE" : "UPDATE", field, oldValue: String(old[field] ?? ""), newValue: String(updated[field] ?? "") });
    }
    if (old.active && !updated.active) {
      await tx.delete(sessions).where(eq(sessions.userId, old.id));
      await deletePendingTelegramDeliveries(tx, old.id);
    }
    return updated;
  });
});

app.post("/api/users/:id/sessions/revoke", async (request, reply) => {
  const actor = await requireAdmin(request, reply);
  if (!actor) return;
  const params = uuidParam.safeParse(request.params);
  if (!params.success) return reply.code(400).send({ error: "Некоректний ідентифікатор." });
  return db.transaction(async (tx) => {
        if (await sessionStillValid(tx, request.cookies[sessionCookie], actor) !== "ok") throw new SessionExpired();
    const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, params.data.id)).for("update");
    if (!user) return reply.code(404).send({ error: "Користувача не знайдено." });
    await tx.delete(sessions).where(eq(sessions.userId, user.id));
    await tx.insert(audit).values({ actorId: actor.id, entityType: "user", entityId: user.id, action: "REVOKE_SESSIONS" });
    return { ok: true };
  });
});

app.post("/api/users/:id/key-code/reissue", async (request, reply) => {
  const actor = await requireAdmin(request, reply);
  if (!actor) return;
  const params = uuidParam.safeParse(request.params);
  if (!params.success) return reply.code(400).send({ error: "Некоректний ідентифікатор." });
  for (let i = 0; i < 20; i++) {
    try {
      return await db.transaction(async (tx) => {
        if (await sessionStillValid(tx, request.cookies[sessionCookie], actor) !== "ok") throw new SessionExpired();
        const [user] = await tx.select().from(users).where(eq(users.id, params.data.id)).for("update");
        if (!user) return reply.code(404).send({ error: "Користувача не знайдено." });
        let code: string;
        do { code = String(randomInt(0, 1_000_000)).padStart(6, "0"); } while (code === user.keyCode);
        await tx.update(users).set({ keyCode: code, updatedAt: sql`greatest(clock_timestamp(), ${users.updatedAt} + interval '1 millisecond')` }).where(eq(users.id, user.id));
        await tx.delete(sessions).where(eq(sessions.userId, user.id));
        await tx.insert(audit).values({ actorId: actor.id, entityType: "user", entityId: user.id, action: "REISSUE_KEY_CODE" });
        return { keyCode: code };
      });
    } catch (error) {
      if ((error as { cause?: { code?: string; constraint?: string } }).cause?.constraint !== "users_key_code_unique") throw error;
    }
  }
  return reply.code(503).send({ error: "Не вдалося створити унікальний код." });
});

const directoryName = z.object({ name: z.string().trim().min(1), active: z.boolean().optional() }).strict();
const vehicleInput = directoryName.extend({ registration: z.string().trim().min(1) });
const directoryParam = z.object({ kind: z.enum(["work-types", "vehicles"]), id: z.string().uuid() });

app.get("/api/work-types", async (request, reply) => {
  const user = await currentUser(request.cookies[sessionCookie]);
  if (!user) return reply.code(401).send({ error: "Потрібно увійти." });
  if (user.role === "PRODUCTION_EMPLOYEE") return reply.code(403).send({ error: "Недостатньо прав." });
  return db.select().from(workTypes);
});
app.get("/api/vehicles", async (request, reply) => {
  const user = await currentUser(request.cookies[sessionCookie]);
  if (!user) return reply.code(401).send({ error: "Потрібно увійти." });
  if (!["ADMIN", "MANAGER", "PRODUCTION_HEAD"].includes(user.role)) return reply.code(403).send({ error: "Недостатньо прав." });
  return db.select().from(vehicles);
});
app.post("/api/:kind", async (request, reply) => {
  const actor = await requireAdmin(request, reply);
  if (!actor) return;
  const kind = z.object({ kind: z.enum(["work-types", "vehicles"]) }).safeParse(request.params);
  if (!kind.success) return reply.code(404).send({ error: "Довідник не знайдено." });
  const data = (kind.data.kind === "vehicles" ? vehicleInput : directoryName).safeParse(request.body);
  if (!data.success) return reply.code(400).send({ error: "Некоректні дані." });
  return db.transaction(async (tx) => {
        if (await sessionStillValid(tx, request.cookies[sessionCookie], actor) !== "ok") throw new SessionExpired();
    const [row] = kind.data.kind === "vehicles"
      ? await tx.insert(vehicles).values(data.data as z.infer<typeof vehicleInput>).returning()
      : await tx.insert(workTypes).values(data.data).returning();
    await tx.insert(audit).values({ actorId: actor.id, entityType: kind.data.kind, entityId: row.id, action: "CREATE" });
    return reply.code(201).send(row);
  });
});
app.patch("/api/:kind/:id", async (request, reply) => {
  const actor = await requireAdmin(request, reply);
  if (!actor) return;
  const params = directoryParam.safeParse(request.params);
  if (!params.success) return reply.code(404).send({ error: "Запис не знайдено." });
  const expectedDirectory = z.object({ name: z.string(), active: z.boolean() }).strict();
  const expectedVehicle = expectedDirectory.extend({ registration: z.string() });
  const data = (params.data.kind === "vehicles" ? vehicleInput.partial().extend({ expected: expectedVehicle.optional() }) : directoryName.partial().extend({ expected: expectedDirectory.optional() })).safeParse(request.body);
  if (!data.success) return reply.code(400).send({ error: "Некоректні дані." });
  const { expected, ...changes } = data.data as { name?: string; registration?: string; active?: boolean; expected?: z.infer<typeof expectedVehicle> | z.infer<typeof expectedDirectory> };
  if (!Object.keys(changes).length) return reply.code(400).send({ error: "Некоректні дані." });
  return db.transaction(async (tx) => {
    if (await sessionStillValid(tx, request.cookies[sessionCookie], actor) !== "ok") throw new SessionExpired();
    const table = params.data.kind === "vehicles" ? vehicles : workTypes;
    const [old] = await tx.select().from(table).where(eq(table.id, params.data.id)).for("update");
    if (!old) return reply.code(404).send({ error: "Запис не знайдено." });
    if (expected && (old.name !== expected.name || old.active !== expected.active || ("registration" in expected && (!("registration" in old) || old.registration !== expected.registration)))) return reply.code(409).send({ error: "Запис змінився. Оновіть дані перед збереженням." });
    const [updated] = await tx.update(table).set(changes).where(eq(table.id, old.id)).returning();
    for (const field of Object.keys(changes) as (keyof typeof changes)[]) {
      const before = (old as Record<string, unknown>)[field], after = (updated as Record<string, unknown>)[field];
      if (before !== after) await tx.insert(audit).values({ actorId: actor.id, entityType: params.data.kind, entityId: old.id, action: "UPDATE", field, oldValue: String(before ?? ""), newValue: String(after ?? "") });
    }
    return updated;
  });
});

const dateValue = z.iso.date();
const locationUrl = z.url().refine((value) => value.startsWith("https://") || value.startsWith("http://"), "Некоректне посилання на мапу.");
const projectFields = z.object({
  name: z.string().trim().min(1), managerId: z.string().uuid().optional(), workTypeId: z.string().uuid(),
  address: z.string().trim().min(1), locationUrl: locationUrl.nullable().optional(),
  volume: z.string().trim().nullable().optional(), information: z.string().trim().nullable().optional(),
  desiredStart: dateValue.nullable().optional(), desiredEnd: dateValue.nullable().optional(),
}).strict();
const validProject = (value: { address?: string | null; desiredStart?: string | null; desiredEnd?: string | null }) => Boolean(value.address) && ((!value.desiredStart && !value.desiredEnd) || Boolean(value.desiredStart && value.desiredEnd && value.desiredStart <= value.desiredEnd));
const projectInput = projectFields.refine((value) => validProject(value) && Boolean(value.desiredStart && value.desiredEnd && value.volume));
const isInjectWorkType = (name: string) => ["INJECT", "ІНʼЄКТУВАННЯ INJECT"].includes(name.trim().toUpperCase());
const nonInjectWorkType = sql`upper(trim(${workTypes.name})) <> 'INJECT' and trim(${workTypes.name}) <> 'Інʼєктування INJECT'`;
const statusSql = sql<string>`case when ${projects.plannedStart} is null then 'NEW' when ${projects.plannedStart} > current_date then 'PLANNED' when ${projects.plannedEnd} >= current_date then 'IN_PROGRESS' else 'COMPLETED' end`;

app.post("/api/projects", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  if (actor.role !== "ADMIN" && actor.role !== "MANAGER") return reply.code(403).send({ error: "Недостатньо прав." });
  const input = projectInput.safeParse(request.body);
  if (!input.success || (actor.role === "ADMIN" && !input.data.managerId) || (actor.role === "MANAGER" && input.data.managerId && input.data.managerId !== actor.id)) return reply.code(400).send({ error: "Некоректні дані об’єкта." });
  const managerId = actor.role === "MANAGER" ? actor.id : input.data.managerId!;
  return db.transaction(async (tx) => {
    const sessionStatus = await sessionStillValid(tx, request.cookies[sessionCookie], actor);
    if (sessionStatus !== "ok") return reply.code(sessionStatus === "changed" ? 409 : 401).send({ error: sessionStatus === "changed" ? "Права змінилися. Оновіть дані та повторіть дію." : "Сесію завершено." });
    const [manager] = await tx.select().from(users).where(eq(users.id, managerId)).for("share");
    const [workType] = await tx.select().from(workTypes).where(eq(workTypes.id, input.data.workTypeId)).for("share");
    if (!manager?.active || manager.role !== "MANAGER" || !workType?.active) return reply.code(400).send({ error: "Оберіть активного менеджера та тип робіт." });
    const inject = isInjectWorkType(workType.name);
    const [project] = await tx.insert(projects).values({
      ...input.data, managerId, creatorId: actor.id,
      ...(inject ? { plannedStart: input.data.desiredStart, plannedEnd: input.data.desiredEnd, desiredStart: null, desiredEnd: null } : {}),
    }).returning();
    await tx.insert(audit).values({ actorId: actor.id, entityType: "project", entityId: project.id, action: "CREATE" });
    if (!inject) await notifyProject(tx, actor, project, "created");
    const [{ status }] = await tx.select({ status: statusSql }).from(projects).where(eq(projects.id, project.id));
    return reply.code(201).send({ ...project, status });
  });
});

app.get("/api/projects", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const query = z.object({ scope: z.enum(["own", "schedule", "archive"]).optional() }).strict().safeParse(request.query);
  if (!query.success) return reply.code(400).send({ error: "Некоректний запит." });
  const scope = query.data.scope ?? "own";
  if (actor.role === "PRODUCTION_EMPLOYEE" && scope === "archive") return reply.code(403).send({ error: "Недостатньо прав." });
  const conditions = [];
  conditions.push(scope === "archive" ? sql`${projects.archivedAt} is not null` : isNull(projects.archivedAt));
  if (actor.role === "MANAGER" && scope !== "schedule") conditions.push(eq(projects.managerId, actor.id));
  if (actor.role === "PRODUCTION_HEAD" || actor.role === "PRODUCTION_EMPLOYEE") conditions.push(nonInjectWorkType);
  if (scope === "schedule") conditions.push(sql`(${projects.plannedStart} is not null or ${projects.desiredStart} is not null)`);
  if (actor.role === "PRODUCTION_EMPLOYEE") conditions.push(scope === "schedule"
    ? isNotNull(projects.confirmedAt)
    : sql`exists (select 1 from ${assignments} where ${assignments.projectId} = ${projects.id} and ${assignments.userId} = ${actor.id})`);
  if (scope === "schedule") return db.select({
    project: projects, workTypeName: workTypes.name, status: statusSql,
    managerName: sql<string>`(select ${users.name} from ${users} where ${users.id} = ${projects.managerId})`,
    employeeIds: sql<string[]>`array(select ${assignments.userId} from ${assignments} where ${assignments.projectId} = ${projects.id})`,
    vehicleIds: sql<string[]>`array(select ${projectVehicles.vehicleId} from ${projectVehicles} where ${projectVehicles.projectId} = ${projects.id})`,
    team: sql<string[]>`array(select ${users.name} from ${assignments} inner join ${users} on ${assignments.userId} = ${users.id} where ${assignments.projectId} = ${projects.id} order by ${users.name}, ${users.id})`,
    vehicles: sql<string[]>`array(select concat(${vehicles.name}, ' (', ${vehicles.registration}, ')') from ${projectVehicles} inner join ${vehicles} on ${projectVehicles.vehicleId} = ${vehicles.id} where ${projectVehicles.projectId} = ${projects.id} order by ${vehicles.name}, ${vehicles.id})`,
  }).from(projects).innerJoin(workTypes, eq(projects.workTypeId, workTypes.id)).where(and(...conditions));
  return db.select({ project: projects, workTypeName: workTypes.name, status: statusSql, managerName: sql<string>`(select ${users.name} from ${users} where ${users.id} = ${projects.managerId})` }).from(projects)
    .innerJoin(workTypes, eq(projects.workTypeId, workTypes.id)).where(and(...conditions));
});

app.post("/api/projects/:id/archive", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const params = uuidParam.safeParse(request.params);
  if (!params.success) return reply.code(400).send({ error: "Некоректний ідентифікатор." });
  return db.transaction(async (tx) => {
    const sessionStatus = await sessionStillValid(tx, request.cookies[sessionCookie], actor);
    if (sessionStatus !== "ok") return reply.code(sessionStatus === "changed" ? 409 : 401).send({ error: sessionStatus === "changed" ? "Права змінилися. Оновіть дані та повторіть дію." : "Сесію завершено." });
    const [project] = await tx.select().from(projects).where(eq(projects.id, params.data.id)).for("update");
    if (!project || project.archivedAt) return reply.code(404).send({ error: "Об’єкт не знайдено." });
    const [projectWorkType] = await tx.select({ name: workTypes.name }).from(workTypes).where(eq(workTypes.id, project.workTypeId));
    if (actor.role === "PRODUCTION_HEAD" && projectWorkType && isInjectWorkType(projectWorkType.name)) return reply.code(403).send({ error: "Недостатньо прав." });
    if (actor.role !== "ADMIN" && actor.role !== "PRODUCTION_HEAD" && !(actor.role === "MANAGER" && project.managerId === actor.id)) return reply.code(403).send({ error: "Недостатньо прав." });
    const archivedAt = new Date();
    const [archived] = await tx.update(projects).set({ archivedAt, updatedAt: sql`greatest(clock_timestamp(), ${projects.updatedAt} + interval '1 millisecond')` }).where(eq(projects.id, project.id)).returning();
    await tx.insert(audit).values({ actorId: actor.id, entityType: "project", entityId: project.id, action: "ARCHIVE", field: "archivedAt", newValue: archivedAt.toISOString() });
    if (!projectWorkType || !isInjectWorkType(projectWorkType.name)) await notifyProject(tx, actor, archived, "archived");
    return { ok: true };
  });
});

async function purgeArchivedProjects(tx: Transaction, projectIds?: string[]) {
  const archived = await tx.select({ id: projects.id }).from(projects)
    .where(and(isNotNull(projects.archivedAt), projectIds ? inArray(projects.id, projectIds) : undefined)).for("update");
  const ids = archived.map((project) => project.id);
  if (!ids.length) return { projectIds: [], attachmentIds: [] };
  const [files, privateFiles] = await Promise.all([
    tx.select({ id: attachments.id, storageKey: attachments.storageKey }).from(attachments).where(inArray(attachments.projectId, ids)),
    tx.select({ id: confidentialAttachments.id, storageKey: confidentialAttachments.storageKey }).from(confidentialAttachments).where(inArray(confidentialAttachments.projectId, ids)),
  ]);
  const storedFiles = [...files, ...privateFiles];
  if (storedFiles.length) await tx.insert(storageDeletionJobs).values(storedFiles.map((file) => ({ storageKey: file.storageKey }))).onConflictDoNothing();
  await tx.delete(notifications).where(inArray(notifications.projectId, ids));
  await tx.delete(notificationBatches).where(inArray(notificationBatches.projectId, ids));
  await tx.delete(assignments).where(inArray(assignments.projectId, ids));
  await tx.delete(projectVehicles).where(inArray(projectVehicles.projectId, ids));
  if (files.length) await tx.delete(audit).where(and(eq(audit.entityType, "attachment"), inArray(audit.entityId, files.map((file) => file.id))));
  if (privateFiles.length) await tx.delete(audit).where(and(eq(audit.entityType, "confidential_attachment"), inArray(audit.entityId, privateFiles.map((file) => file.id))));
  await tx.delete(audit).where(and(eq(audit.entityType, "project_confidential"), inArray(audit.entityId, ids)));
  await tx.delete(audit).where(and(eq(audit.entityType, "project"), inArray(audit.entityId, ids)));
  await tx.delete(attachments).where(inArray(attachments.projectId, ids));
  await tx.delete(confidentialAttachments).where(inArray(confidentialAttachments.projectId, ids));
  await tx.delete(projectConfidential).where(inArray(projectConfidential.projectId, ids));
  await tx.delete(projects).where(inArray(projects.id, ids));
  return { projectIds: ids, attachmentIds: storedFiles.map((file) => file.id) };
}

app.delete("/api/archive/:id", async (request, reply) => {
  const actor = await requireAdmin(request, reply);
  if (!actor) return;
  const params = uuidParam.safeParse(request.params);
  if (!params.success) return reply.code(400).send({ error: "Некоректний ідентифікатор." });
  const removed = await db.transaction(async (tx) => {
    if (await sessionStillValid(tx, request.cookies[sessionCookie], actor) !== "ok") throw new SessionExpired();
    return purgeArchivedProjects(tx, [params.data.id]);
  });
  if (!removed.projectIds.length) return reply.code(404).send({ error: "Архівний об’єкт не знайдено." });
  for (const id of removed.attachmentIds) void removeAttachmentDerivatives(attachmentDir, id);
  void scheduleCleanup();
  return { removed: 1 };
});

app.delete("/api/archive", async (request, reply) => {
  const actor = await requireAdmin(request, reply);
  if (!actor) return;
  const removed = await db.transaction(async (tx) => {
    if (await sessionStillValid(tx, request.cookies[sessionCookie], actor) !== "ok") throw new SessionExpired();
    return purgeArchivedProjects(tx);
  });
  for (const id of removed.attachmentIds) void removeAttachmentDerivatives(attachmentDir, id);
  if (removed.projectIds.length) void scheduleCleanup();
  return { removed: removed.projectIds.length };
});

app.post("/api/projects/:id/confirm", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  if (!["ADMIN", "MANAGER", "PRODUCTION_HEAD"].includes(actor.role)) return reply.code(403).send({ error: "Недостатньо прав." });
  const params = uuidParam.safeParse(request.params);
  if (!params.success) return reply.code(400).send({ error: "Некоректний ідентифікатор." });
  return db.transaction(async (tx) => {
    if (await sessionStillValid(tx, request.cookies[sessionCookie], actor) !== "ok") throw new SessionExpired();
    const [project] = await tx.select().from(projects).where(eq(projects.id, params.data.id)).for("update");
    if (!project || project.archivedAt) return reply.code(404).send({ error: "Об’єкт не знайдено." });
    const [projectWorkType] = await tx.select({ name: workTypes.name }).from(workTypes).where(eq(workTypes.id, project.workTypeId));
    if (projectWorkType && isInjectWorkType(projectWorkType.name)) return reply.code(400).send({ error: "Об’єкти типу Інʼєктування INJECT не потребують підтвердження." });
    if (actor.role === "MANAGER" && project.managerId !== actor.id) return reply.code(403).send({ error: "Недостатньо прав." });
    if (project.confirmedAt) return { ok: true, confirmedAt: project.confirmedAt };
    const confirmedAt = new Date();
    const [confirmed] = await tx.update(projects).set({ confirmedAt, updatedAt: sql`greatest(clock_timestamp(), ${projects.updatedAt} + interval '1 millisecond')` }).where(eq(projects.id, project.id)).returning();
    await tx.insert(audit).values({ actorId: actor.id, entityType: "project", entityId: project.id, action: "CONFIRM", field: "confirmedAt", newValue: confirmedAt.toISOString() });
    if (confirmed.plannedStart) {
      const rows = await tx.select().from(assignments).where(and(eq(assignments.projectId, project.id), isNull(assignments.notifiedAt)));
      await notifyAssignments(tx, actor, confirmed, rows, "EMPLOYEE_ASSIGNED");
    }
    return { ok: true, confirmedAt };
  });
});

app.delete("/api/projects/:id/planning", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  if (actor.role !== "ADMIN" && actor.role !== "PRODUCTION_HEAD") return reply.code(403).send({ error: "Недостатньо прав." });
  const params = uuidParam.safeParse(request.params);
  if (!params.success) return reply.code(400).send({ error: "Некоректний ідентифікатор." });
  return db.transaction(async (tx) => {
    if (await sessionStillValid(tx, request.cookies[sessionCookie], actor) !== "ok") throw new SessionExpired();
    const [project] = await tx.select().from(projects).where(eq(projects.id, params.data.id)).for("update");
    if (!project || project.archivedAt) return reply.code(404).send({ error: "Об’єкт не знайдено." });
    const [projectWorkType] = await tx.select({ name: workTypes.name }).from(workTypes).where(eq(workTypes.id, project.workTypeId));
    if (projectWorkType && isInjectWorkType(projectWorkType.name)) return reply.code(400).send({ error: "Об’єкти типу Інʼєктування INJECT не потребують виробничого планування." });
    if (!project.plannedStart) return { ok: true };
    const oldAssignments = await tx.select().from(assignments).where(eq(assignments.projectId, project.id));
    const described = await describeChanges(tx, [{ field: "plannedStart", before: project.plannedStart, after: null }, { field: "plannedEnd", before: project.plannedEnd, after: null }, { field: "employees", before: oldAssignments.map((item) => item.userId).sort().join(","), after: null }]);
    if (project.confirmedAt) await notifyAssignments(tx, actor, project, oldAssignments, "EMPLOYEE_REMOVED", described);
    await tx.delete(assignments).where(eq(assignments.projectId, project.id));
    await tx.delete(projectVehicles).where(eq(projectVehicles.projectId, project.id));
    const [updated] = await tx.update(projects).set({ plannedStart: null, plannedEnd: null, updatedAt: sql`greatest(clock_timestamp(), ${projects.updatedAt} + interval '1 millisecond')` }).where(eq(projects.id, project.id)).returning();
    await tx.insert(audit).values([{ actorId: actor.id, entityType: "project", entityId: project.id, action: "UPDATE", field: "plannedStart", oldValue: project.plannedStart }, { actorId: actor.id, entityType: "project", entityId: project.id, action: "UPDATE", field: "plannedEnd", oldValue: project.plannedEnd }]);
    const managers = await managementRecipients(tx, actor, project);
    await notifyChanged(tx, actor, updated, managers, described);
    return { ok: true };
  });
});

const absenceInput = z.object({ employeeId: z.string().uuid(), reason: z.string().trim().min(1).max(255), start: dateValue, end: dateValue }).strict().refine((value) => value.start <= value.end);
const vehicleAbsenceInput = z.object({ vehicleId: z.string().uuid(), reason: z.string().trim().min(1).max(255), start: dateValue, end: dateValue }).strict().refine((value) => value.start <= value.end);
const canManageAbsences = (role: string) => role === "ADMIN" || role === "PRODUCTION_HEAD";

app.get("/api/employee-absences", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  if (!canManageAbsences(actor.role) && actor.role !== "MANAGER") return reply.code(403).send({ error: "Недостатньо прав." });
  return db.select().from(employeeAbsences).orderBy(employeeAbsences.start);
});

app.post("/api/employee-absences", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  if (!canManageAbsences(actor.role)) return reply.code(403).send({ error: "Недостатньо прав." });
  const input = absenceInput.safeParse(request.body);
  if (!input.success) return reply.code(400).send({ error: "Вкажіть працівника, причину та коректні дати." });
  const [employee] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, input.data.employeeId), eq(users.role, "PRODUCTION_EMPLOYEE")));
  if (!employee) return reply.code(404).send({ error: "Працівника не знайдено." });
  const [created] = await db.insert(employeeAbsences).values(input.data).returning();
  return reply.code(201).send(created);
});

app.put("/api/employee-absences/:id", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  if (!canManageAbsences(actor.role)) return reply.code(403).send({ error: "Недостатньо прав." });
  const params = uuidParam.safeParse(request.params), input = absenceInput.safeParse(request.body);
  if (!params.success || !input.success) return reply.code(400).send({ error: "Некоректні дані відсутності." });
  const [employee] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, input.data.employeeId), eq(users.role, "PRODUCTION_EMPLOYEE")));
  if (!employee) return reply.code(404).send({ error: "Працівника не знайдено." });
  const [updated] = await db.update(employeeAbsences).set(input.data).where(eq(employeeAbsences.id, params.data.id)).returning();
  return updated ?? reply.code(404).send({ error: "Запис не знайдено." });
});

app.delete("/api/employee-absences/:id", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  if (!canManageAbsences(actor.role)) return reply.code(403).send({ error: "Недостатньо прав." });
  const params = uuidParam.safeParse(request.params);
  if (!params.success) return reply.code(400).send({ error: "Некоректний запис." });
  const [deleted] = await db.delete(employeeAbsences).where(eq(employeeAbsences.id, params.data.id)).returning({ id: employeeAbsences.id });
  return deleted ? { ok: true } : reply.code(404).send({ error: "Запис не знайдено." });
});

app.get("/api/vehicle-absences", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  if (!canManageAbsences(actor.role) && actor.role !== "MANAGER") return reply.code(403).send({ error: "Недостатньо прав." });
  return db.select().from(vehicleAbsences).orderBy(vehicleAbsences.start);
});

app.post("/api/vehicle-absences", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  if (!canManageAbsences(actor.role)) return reply.code(403).send({ error: "Недостатньо прав." });
  const input = vehicleAbsenceInput.safeParse(request.body);
  if (!input.success) return reply.code(400).send({ error: "Вкажіть автомобіль, причину та коректні дати." });
  const [vehicle] = await db.select({ id: vehicles.id }).from(vehicles).where(eq(vehicles.id, input.data.vehicleId));
  if (!vehicle) return reply.code(404).send({ error: "Автомобіль не знайдено." });
  const [created] = await db.insert(vehicleAbsences).values(input.data).returning();
  return reply.code(201).send(created);
});

app.put("/api/vehicle-absences/:id", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  if (!canManageAbsences(actor.role)) return reply.code(403).send({ error: "Недостатньо прав." });
  const params = uuidParam.safeParse(request.params), input = vehicleAbsenceInput.safeParse(request.body);
  if (!params.success || !input.success) return reply.code(400).send({ error: "Некоректні дані зайнятості." });
  const [vehicle] = await db.select({ id: vehicles.id }).from(vehicles).where(eq(vehicles.id, input.data.vehicleId));
  if (!vehicle) return reply.code(404).send({ error: "Автомобіль не знайдено." });
  const [updated] = await db.update(vehicleAbsences).set(input.data).where(eq(vehicleAbsences.id, params.data.id)).returning();
  return updated ?? reply.code(404).send({ error: "Запис не знайдено." });
});

app.delete("/api/vehicle-absences/:id", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  if (!canManageAbsences(actor.role)) return reply.code(403).send({ error: "Недостатньо прав." });
  const params = uuidParam.safeParse(request.params);
  if (!params.success) return reply.code(400).send({ error: "Некоректний запис." });
  const [deleted] = await db.delete(vehicleAbsences).where(eq(vehicleAbsences.id, params.data.id)).returning({ id: vehicleAbsences.id });
  return deleted ? { ok: true } : reply.code(404).send({ error: "Запис не знайдено." });
});

const planningInput = z.object({
  start: dateValue, end: dateValue, employeeIds: z.array(z.string().uuid()).min(1), responsibleId: z.string().uuid(),
  vehicleIds: z.array(z.string().uuid()), confirmConflicts: z.boolean().default(false), expectedUpdatedAt: z.iso.datetime({ offset: true }).optional(), information: z.string().trim().max(10000).nullable().optional(),
}).strict().refine((v) => v.start <= v.end && new Set(v.employeeIds).size === v.employeeIds.length && new Set(v.vehicleIds).size === v.vehicleIds.length && v.employeeIds.includes(v.responsibleId));

app.get("/api/projects/:id/availability", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  if (actor.role !== "ADMIN" && actor.role !== "PRODUCTION_HEAD") return reply.code(403).send({ error: "Недостатньо прав." });
  const params = uuidParam.safeParse(request.params);
  const query = z.object({ start: dateValue, end: dateValue }).strict().refine((value) => value.start <= value.end).safeParse(request.query);
  if (!params.success || !query.success) return reply.code(400).send({ error: "Некоректні дати." });
  const [project] = await db.select({ id: projects.id, workTypeName: workTypes.name }).from(projects).innerJoin(workTypes, eq(projects.workTypeId, workTypes.id)).where(and(eq(projects.id, params.data.id), isNull(projects.archivedAt), nonInjectWorkType));
  if (!project) return reply.code(404).send({ error: "Об’єкт не знайдено." });
  const overlap = and(sql`${projects.id} <> ${project.id}`, isNull(projects.archivedAt), sql`${projects.plannedStart} <= ${query.data.end}`, sql`${projects.plannedEnd} >= ${query.data.start}`);
  const [employeesBusy, vehiclesBusy, absencesBusy, vehicleAbsencesBusy] = await Promise.all([
    db.select({ resourceId: assignments.userId, projectId: projects.id, projectName: projects.name, start: projects.plannedStart, end: projects.plannedEnd }).from(assignments).innerJoin(projects, eq(assignments.projectId, projects.id)).where(overlap),
    db.select({ resourceId: projectVehicles.vehicleId, projectId: projects.id, projectName: projects.name, start: projects.plannedStart, end: projects.plannedEnd }).from(projectVehicles).innerJoin(projects, eq(projectVehicles.projectId, projects.id)).where(overlap),
    db.select({ resourceId: employeeAbsences.employeeId, id: employeeAbsences.id, reason: employeeAbsences.reason, start: employeeAbsences.start, end: employeeAbsences.end }).from(employeeAbsences).where(and(sql`${employeeAbsences.start} <= ${query.data.end}`, sql`${employeeAbsences.end} >= ${query.data.start}`)),
    db.select({ resourceId: vehicleAbsences.vehicleId, id: vehicleAbsences.id, reason: vehicleAbsences.reason, start: vehicleAbsences.start, end: vehicleAbsences.end }).from(vehicleAbsences).where(and(sql`${vehicleAbsences.start} <= ${query.data.end}`, sql`${vehicleAbsences.end} >= ${query.data.start}`)),
  ]);
  return { employees: employeesBusy, vehicles: vehiclesBusy, absences: absencesBusy, vehicleAbsences: vehicleAbsencesBusy };
});

app.put("/api/projects/:id/planning", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  if (actor.role !== "ADMIN" && actor.role !== "PRODUCTION_HEAD") return reply.code(403).send({ error: "Недостатньо прав." });
  const params = uuidParam.safeParse(request.params), input = planningInput.safeParse(request.body);
  if (!params.success || !input.success) return reply.code(400).send({ error: "Некоректний виробничий план." });
  const plan = input.data;
  return db.transaction(async (tx) => {
    const sessionStatus = await sessionStillValid(tx, request.cookies[sessionCookie], actor);
    if (sessionStatus !== "ok") return reply.code(sessionStatus === "changed" ? 409 : 401).send({ error: sessionStatus === "changed" ? "Права змінилися. Оновіть дані та повторіть дію." : "Сесію завершено." });
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('gis_project_planning'))`);
    const [project] = await tx.select().from(projects).where(eq(projects.id, params.data.id)).for("update");
    if (!project || project.archivedAt) return reply.code(404).send({ error: "Об’єкт не знайдено." });
    const [projectWorkType] = await tx.select({ name: workTypes.name }).from(workTypes).where(eq(workTypes.id, project.workTypeId));
    if (projectWorkType && isInjectWorkType(projectWorkType.name)) return reply.code(400).send({ error: "Об’єкти типу Інʼєктування INJECT не потребують виробничого планування." });
    if (plan.expectedUpdatedAt && new Date(plan.expectedUpdatedAt).getTime() !== project.updatedAt.getTime()) return reply.code(409).send({ error: "Об’єкт змінився. Оновіть дані перед збереженням." });
    const oldAssignments = await tx.select().from(assignments).where(eq(assignments.projectId, project.id));
    const oldVehicles = await tx.select().from(projectVehicles).where(eq(projectVehicles.projectId, project.id));
    const team = await tx.select().from(users).where(inArray(users.id, plan.employeeIds)).for("share");
    if (team.length !== plan.employeeIds.length || team.some((user) => (!user.active || user.role !== "PRODUCTION_EMPLOYEE") && !oldAssignments.some((old) => old.userId === user.id))) return reply.code(400).send({ error: "Оберіть активних працівників виробництва." });
    const cars = plan.vehicleIds.length ? await tx.select().from(vehicles).where(inArray(vehicles.id, plan.vehicleIds)).for("share") : [];
    if (cars.length !== plan.vehicleIds.length || cars.some((vehicle) => !vehicle.active && !oldVehicles.some((old) => old.vehicleId === vehicle.id))) return reply.code(400).send({ error: "Оберіть активні автомобілі." });
    const overlap = and(sql`${projects.id} <> ${project.id}`, isNull(projects.archivedAt), sql`${projects.plannedStart} <= ${plan.end}`, sql`${projects.plannedEnd} >= ${plan.start}`);
    const employeeConflicts = await tx.select({ resourceId: users.id, resourceName: users.name, projectId: projects.id, projectName: projects.name, start: projects.plannedStart, end: projects.plannedEnd }).from(assignments).innerJoin(projects, eq(assignments.projectId, projects.id)).innerJoin(users, eq(assignments.userId, users.id)).where(and(overlap, inArray(assignments.userId, plan.employeeIds)));
    const absenceConflicts = await tx.select({ resourceId: users.id, resourceName: users.name, id: employeeAbsences.id, reason: employeeAbsences.reason, start: employeeAbsences.start, end: employeeAbsences.end }).from(employeeAbsences).innerJoin(users, eq(employeeAbsences.employeeId, users.id)).where(and(inArray(employeeAbsences.employeeId, plan.employeeIds), sql`${employeeAbsences.start} <= ${plan.end}`, sql`${employeeAbsences.end} >= ${plan.start}`));
    const vehicleConflicts = plan.vehicleIds.length ? await tx.select({ resourceId: vehicles.id, resourceName: vehicles.name, projectId: projects.id, projectName: projects.name, start: projects.plannedStart, end: projects.plannedEnd }).from(projectVehicles).innerJoin(projects, eq(projectVehicles.projectId, projects.id)).innerJoin(vehicles, eq(projectVehicles.vehicleId, vehicles.id)).where(and(overlap, inArray(projectVehicles.vehicleId, plan.vehicleIds))) : [];
    const vehicleAbsenceConflicts = plan.vehicleIds.length ? await tx.select({ resourceId: vehicles.id, resourceName: vehicles.name, id: vehicleAbsences.id, reason: vehicleAbsences.reason, start: vehicleAbsences.start, end: vehicleAbsences.end }).from(vehicleAbsences).innerJoin(vehicles, eq(vehicleAbsences.vehicleId, vehicles.id)).where(and(inArray(vehicleAbsences.vehicleId, plan.vehicleIds), sql`${vehicleAbsences.start} <= ${plan.end}`, sql`${vehicleAbsences.end} >= ${plan.start}`)) : [];
    const intersect = <T extends { start: string | null; end: string | null }>(item: T) => ({ ...item, overlapStart: item.start && item.start > plan.start ? item.start : plan.start, overlapEnd: item.end && item.end < plan.end ? item.end : plan.end });
    const conflicts = { employees: employeeConflicts.map(intersect), vehicles: vehicleConflicts.map(intersect), absences: absenceConflicts.map((item) => ({ ...intersect(item), projectId: item.id, projectName: item.reason })), vehicleAbsences: vehicleAbsenceConflicts.map((item) => ({ ...intersect(item), projectId: item.id, projectName: item.reason })) };
    if (!plan.confirmConflicts && (employeeConflicts.length || vehicleConflicts.length || absenceConflicts.length || vehicleAbsenceConflicts.length)) return reply.code(409).send({ error: "Виявлено перетин призначень.", conflicts });
    const [plannedProject] = await tx.update(projects).set({ plannedStart: plan.start, plannedEnd: plan.end, ...(plan.information !== undefined ? { information: plan.information } : {}), updatedAt: sql`greatest(clock_timestamp(), ${projects.updatedAt} + interval '1 millisecond')` }).where(eq(projects.id, project.id)).returning();
    const nextIds = new Set(plan.employeeIds);
    const removedAssignments = oldAssignments.filter((item) => !nextIds.has(item.userId));
    const retainedAssignments = oldAssignments.filter((item) => nextIds.has(item.userId));
    const oldIds = new Set(oldAssignments.map((item) => item.userId));
    const addedIds = plan.employeeIds.filter((userId) => !oldIds.has(userId));
    if (removedAssignments.length) await tx.delete(assignments).where(inArray(assignments.id, removedAssignments.map((item) => item.id)));
    if (retainedAssignments.length) await tx.update(assignments).set({ responsible: false }).where(inArray(assignments.id, retainedAssignments.map((item) => item.id)));
    const addedAssignments = addedIds.length ? await tx.insert(assignments).values(addedIds.map((userId) => ({ projectId: project.id, userId, responsible: false }))).returning() : [];
    await tx.update(assignments).set({ responsible: true }).where(and(eq(assignments.projectId, project.id), eq(assignments.userId, plan.responsibleId)));
    await tx.delete(projectVehicles).where(eq(projectVehicles.projectId, project.id));
    if (plan.vehicleIds.length) await tx.insert(projectVehicles).values(plan.vehicleIds.map((vehicleId) => ({ projectId: project.id, vehicleId })));
    const oldResponsible = oldAssignments.find((item) => item.responsible)?.userId ?? null;
    const changes = [
      { field: "plannedStart", before: project.plannedStart, after: plan.start }, { field: "plannedEnd", before: project.plannedEnd, after: plan.end },
      { field: "information", before: project.information, after: plan.information === undefined ? project.information : plan.information },
      { field: "employees", before: oldAssignments.map((item) => item.userId).sort().join(","), after: [...plan.employeeIds].sort().join(",") },
      { field: "responsible", before: oldResponsible, after: plan.responsibleId },
      { field: "vehicles", before: oldVehicles.map((item) => item.vehicleId).sort().join(","), after: [...plan.vehicleIds].sort().join(",") },
    ];
    const entries = changes.filter((change) => change.before !== change.after).map((change) => ({ actorId: actor.id, entityType: "project", entityId: project.id, action: "UPDATE", field: change.field, oldValue: change.before, newValue: change.after }));
    if (entries.length) await tx.insert(audit).values(entries);
    const changed = changes.filter((change) => change.before !== change.after);
    const described = changed.length ? await describeChanges(tx, changed) : [];
    if (!project.plannedStart) await notifyProject(tx, actor, plannedProject, "planned");
    else if (changed.length) await notifyProject(tx, actor, plannedProject, "changed", described);
    if (project.plannedStart && plannedProject.confirmedAt) {
      if (removedAssignments.length) {
        await notifyAssignments(tx, actor, plannedProject, removedAssignments, "EMPLOYEE_REMOVED", described);
      }
      if (described.length) await notifyChanged(tx, actor, plannedProject, plan.employeeIds, described, new Set(addedAssignments.map((item) => item.userId)));
    }
    return { ok: true, conflicts };
  });
});

app.get("/api/projects/:id", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const params = uuidParam.safeParse(request.params);
  if (!params.success) return reply.code(400).send({ error: "Некоректний ідентифікатор." });
  const [row] = await db.select({ project: projects, workTypeName: workTypes.name, status: statusSql }).from(projects).innerJoin(workTypes, eq(projects.workTypeId, workTypes.id)).where(eq(projects.id, params.data.id));
  if (!row) return reply.code(404).send({ error: "Об’єкт не знайдено." });
  if ((actor.role === "PRODUCTION_HEAD" || actor.role === "PRODUCTION_EMPLOYEE") && isInjectWorkType(row.workTypeName)) return reply.code(403).send({ error: "Недостатньо прав." });
  if (actor.role === "MANAGER" && row.project.managerId !== actor.id && ((!row.project.plannedStart && !row.project.desiredStart) || row.project.archivedAt)) return reply.code(403).send({ error: "Недостатньо прав." });
  const team = await db.select({ id: users.id, name: users.name, phone: users.phone, responsible: assignments.responsible }).from(assignments).innerJoin(users, eq(assignments.userId, users.id)).where(eq(assignments.projectId, row.project.id));
  if (actor.role === "PRODUCTION_EMPLOYEE" && (row.project.archivedAt || !team.some((person) => person.id === actor.id))) return reply.code(403).send({ error: "Недостатньо прав." });
  const [cars, [manager], confidentialPermission] = await Promise.all([
    db.select({ id: vehicles.id, name: vehicles.name, registration: vehicles.registration }).from(projectVehicles).innerJoin(vehicles, eq(projectVehicles.vehicleId, vehicles.id)).where(eq(projectVehicles.projectId, row.project.id)),
    db.select({ name: users.name, phone: users.phone }).from(users).where(eq(users.id, row.project.managerId)),
    db.transaction((tx) => confidentialProjectAccess(tx, row.project.id, actor.id)),
  ]);
  const confidential = confidentialPermission.canView ? await db.transaction((tx) => confidentialPayload(tx, row.project.id, confidentialPermission.canEdit)) : undefined;
  return { ...row, managerName: manager?.name ?? "", managerPhone: manager?.phone ?? null, team, vehicles: cars, ...(confidential ? { confidential } : {}) };
});

app.patch("/api/projects/:id", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const params = uuidParam.safeParse(request.params), input = projectFields.partial().extend({ expectedUpdatedAt: z.iso.datetime({ offset: true }).optional() }).safeParse(request.body);
  if (!params.success || !input.success || !Object.keys(input.data).some((key) => key !== "expectedUpdatedAt")) return reply.code(400).send({ error: "Некоректні дані об’єкта." });
  const { expectedUpdatedAt, ...changes } = input.data;
  return db.transaction(async (tx) => {
    const sessionStatus = await sessionStillValid(tx, request.cookies[sessionCookie], actor);
    if (sessionStatus !== "ok") return reply.code(sessionStatus === "changed" ? 409 : 401).send({ error: sessionStatus === "changed" ? "Права змінилися. Оновіть дані та повторіть дію." : "Сесію завершено." });
    const [oldRow] = await tx.select({ project: projects, workTypeName: workTypes.name }).from(projects).innerJoin(workTypes, eq(projects.workTypeId, workTypes.id)).where(eq(projects.id, params.data.id)).for("update");
    const old = oldRow?.project;
    if (!old || old.archivedAt) return reply.code(404).send({ error: "Об’єкт не знайдено." });
    if (actor.role !== "ADMIN" && actor.role !== "PRODUCTION_HEAD" && !(actor.role === "MANAGER" && actor.id === old.managerId)) return reply.code(403).send({ error: "Недостатньо прав." });
    if (expectedUpdatedAt && new Date(expectedUpdatedAt).getTime() !== old.updatedAt.getTime()) return reply.code(409).send({ error: "Об’єкт змінився. Оновіть дані перед збереженням." });
    if (changes.managerId && changes.managerId !== old.managerId && actor.role !== "ADMIN") return reply.code(403).send({ error: "Змінити менеджера може лише адміністратор." });
    let nextWorkTypeName = oldRow.workTypeName;
    if (changes.workTypeId && changes.workTypeId !== old.workTypeId) {
      const [workType] = await tx.select().from(workTypes).where(eq(workTypes.id, changes.workTypeId)).for("share");
      if (!workType?.active) return reply.code(400).send({ error: "Оберіть активний тип робіт." });
      nextWorkTypeName = workType.name;
    }
    const wasInject = isInjectWorkType(oldRow.workTypeName), willBeInject = isInjectWorkType(nextWorkTypeName);
    if (actor.role === "PRODUCTION_HEAD" && wasInject) return reply.code(403).send({ error: "Недостатньо прав." });
    if (actor.role === "MANAGER" && old.plannedStart && !wasInject && !willBeInject && ((changes.workTypeId && changes.workTypeId !== old.workTypeId) || (changes.desiredStart !== undefined && changes.desiredStart !== old.desiredStart) || (changes.desiredEnd !== undefined && changes.desiredEnd !== old.desiredEnd))) return reply.code(403).send({ error: "Ці дані змінює керівник виробництва." });
    const requestedStart = changes.desiredStart !== undefined ? changes.desiredStart : (wasInject ? old.plannedStart : old.desiredStart);
    const requestedEnd = changes.desiredEnd !== undefined ? changes.desiredEnd : (wasInject ? old.plannedEnd : old.desiredEnd);
    const normalizedChanges = {
      ...changes,
      ...(willBeInject
        ? { desiredStart: null, desiredEnd: null, plannedStart: requestedStart, plannedEnd: requestedEnd }
        : wasInject
          ? { desiredStart: requestedStart, desiredEnd: requestedEnd, plannedStart: null, plannedEnd: null }
          : {}),
    };
    const next = { ...old, ...normalizedChanges };
    if (changes.volume !== undefined && !changes.volume) return reply.code(400).send({ error: "Обсяг робіт обов’язковий." });
    if (!validProject(next)) return reply.code(400).send({ error: "Вкажіть локацію та коректну пару бажаних дат." });
    if (!requestedStart || !requestedEnd || requestedEnd < requestedStart) return reply.code(400).send({ error: willBeInject ? "Планові дати початку та завершення обов’язкові." : "Бажані дати початку та завершення обов’язкові." });
    if (next.managerId !== old.managerId) {
      const [manager] = await tx.select().from(users).where(eq(users.id, next.managerId)).for("share");
      if (!manager?.active || manager.role !== "MANAGER") return reply.code(400).send({ error: "Оберіть активного менеджера." });
    }
    const oldAssignments = !wasInject && willBeInject ? await tx.select().from(assignments).where(eq(assignments.projectId, old.id)) : [];
    if (!wasInject && willBeInject) {
      if (old.confirmedAt && oldAssignments.length) await notifyAssignments(tx, actor, old, oldAssignments, "EMPLOYEE_REMOVED");
      await tx.delete(assignments).where(eq(assignments.projectId, old.id));
      await tx.delete(projectVehicles).where(eq(projectVehicles.projectId, old.id));
    }
    const [updated] = await tx.update(projects).set({ ...normalizedChanges, updatedAt: sql`greatest(clock_timestamp(), ${projects.updatedAt} + interval '1 millisecond')` }).where(eq(projects.id, old.id)).returning();
    const changed = (["name", "managerId", "workTypeId", "address", "locationUrl", "volume", "information", "desiredStart", "desiredEnd", "plannedStart", "plannedEnd"] as const).filter((field) => old[field] !== updated[field]).map((field) => ({ field, before: old[field], after: updated[field] }));
    for (const change of changed) await tx.insert(audit).values({ actorId: actor.id, entityType: "project", entityId: old.id, action: "UPDATE", field: change.field, oldValue: change.before, newValue: change.after });
    if (changed.length) {
      const described = await describeChanges(tx, changed);
      if (!willBeInject) await notifyProject(tx, actor, updated, "changed", described);
      const workerFields = new Set(["address", "locationUrl", "workTypeId", "volume", "information"]);
      const workerChanges = described.filter((_, index) => workerFields.has(changed[index].field));
      if (updated.confirmedAt && updated.plannedStart && workerChanges.length) {
        const workerIds = (await tx.select({ id: assignments.userId }).from(assignments).where(eq(assignments.projectId, updated.id))).map((item) => item.id);
        await notifyChanged(tx, actor, updated, workerIds, workerChanges);
      }
    }
    return updated;
  });
});

app.get("/api/employees", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  if (!["ADMIN", "MANAGER", "PRODUCTION_HEAD"].includes(actor.role)) return reply.code(403).send({ error: "Недостатньо прав." });
  return db.select({ id: users.id, name: users.name, phone: users.phone, active: users.active, foreman: users.foreman }).from(users).where(eq(users.role, "PRODUCTION_EMPLOYEE"));
});
app.get("/api/notifications", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const canOpen = actor.role === "PRODUCTION_EMPLOYEE" ? sql<boolean>`${projects.id} is not null and ${projects.archivedAt} is null and exists (select 1 from ${assignments} where ${assignments.projectId} = ${projects.id} and ${assignments.userId} = ${actor.id})` : actor.role === "MANAGER" ? sql<boolean>`${projects.id} is not null and (${projects.managerId} = ${actor.id} or (${projects.archivedAt} is null and (${projects.plannedStart} is not null or ${projects.desiredStart} is not null)))` : sql<boolean>`${projects.id} is not null`;
  const visibleToProduction = actor.role === "PRODUCTION_HEAD" || actor.role === "PRODUCTION_EMPLOYEE"
    ? sql`${notifications.projectId} is null or exists (select 1 from ${projects} inner join ${workTypes} on ${projects.workTypeId} = ${workTypes.id} where ${projects.id} = ${notifications.projectId} and ${nonInjectWorkType})`
    : undefined;
  return db.select({ notification: notifications, projectName: projects.name, canOpen }).from(notifications)
    .leftJoin(projects, eq(notifications.projectId, projects.id))
    .where(and(eq(notifications.userId, actor.id), visibleToProduction)).orderBy(sql`${notifications.createdAt} desc`)
    .then((rows) => rows.map(({ notification, projectName, canOpen }) => ({ ...notification, projectName, canOpen })));
});
app.post("/api/notifications/read-all", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const readAt = new Date();
  const updated = await db.update(notifications).set({ readAt }).where(and(eq(notifications.userId, actor.id), isNull(notifications.readAt))).returning({ id: notifications.id });
  return { updated: updated.length, readAt };
});
app.post("/api/notifications/:id/read", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const params = uuidParam.safeParse(request.params);
  if (!params.success) return reply.code(400).send({ error: "Некоректний ідентифікатор." });
  const [item] = await db.update(notifications).set({ readAt: new Date() }).where(and(eq(notifications.id, params.data.id), eq(notifications.userId, actor.id))).returning({ id: notifications.id });
  return item ?? reply.code(404).send({ error: "Сповіщення не знайдено." });
});
app.delete("/api/notifications", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const removed = await db.delete(notifications).where(eq(notifications.userId, actor.id)).returning({ id: notifications.id });
  return { removed: removed.length };
});
app.get("/api/audit", async (request, reply) => {
  const actor = await requireAdmin(request, reply);
  if (!actor) return;
  return db.transaction(async (tx) => {
    if (await sessionStillValid(tx, request.cookies[sessionCookie], actor) !== "ok") throw new SessionExpired();
    return tx.select().from(audit).orderBy(sql`${audit.createdAt} desc`);
  });
});

const attachmentParams = z.object({ id: z.string().uuid(), attachmentId: z.string().uuid() });
class AttachmentAccessChanged extends Error {}
class AttachmentLimitExceeded extends Error { statusCode = 413; }
async function attachmentAccess(projectId: string, actor: NonNullable<Awaited<ReturnType<typeof currentUser>>>, edit: boolean) {
  const [row] = await db.select({ project: projects, workTypeName: workTypes.name }).from(projects).innerJoin(workTypes, eq(projects.workTypeId, workTypes.id)).where(eq(projects.id, projectId));
  if (!row) return false;
  const project = row.project;
  if ((actor.role === "PRODUCTION_HEAD" || actor.role === "PRODUCTION_EMPLOYEE") && isInjectWorkType(row.workTypeName)) return false;
  if (edit) return !project.archivedAt && (actor.role === "ADMIN" || actor.role === "PRODUCTION_HEAD" || (actor.role === "MANAGER" && project.managerId === actor.id));
  if (actor.role === "ADMIN" || actor.role === "PRODUCTION_HEAD") return true;
  if (actor.role === "MANAGER") return project.managerId === actor.id || Boolean((project.plannedStart || project.desiredStart) && !project.archivedAt);
  if (actor.role === "PRODUCTION_EMPLOYEE" && !project.archivedAt) {
    const [assignment] = await db.select({ id: assignments.id }).from(assignments).where(and(eq(assignments.projectId, project.id), eq(assignments.userId, actor.id)));
    return Boolean(assignment);
  }
  return false;
}

async function confidentialProjectAccess(tx: Transaction, projectId: string, actorId: string) {
  const [[project], [actor], [assignment], [workType]] = await Promise.all([
    tx.select().from(projects).where(eq(projects.id, projectId)).limit(1),
    tx.select({ id: users.id, role: users.role, active: users.active, confidentialAccess: users.confidentialAccess }).from(users).where(eq(users.id, actorId)).limit(1),
    tx.select({ id: assignments.id }).from(assignments).where(and(eq(assignments.projectId, projectId), eq(assignments.userId, actorId))).limit(1),
    tx.select({ name: workTypes.name }).from(workTypes).innerJoin(projects, eq(projects.workTypeId, workTypes.id)).where(eq(projects.id, projectId)).limit(1),
  ]);
  if (!project || !actor?.active) return { project, canView: false, canEdit: false };
  const injectBlocked = (actor.role === "PRODUCTION_HEAD" || actor.role === "PRODUCTION_EMPLOYEE") && Boolean(workType && isInjectWorkType(workType.name));
  const canViewProject = !injectBlocked && (actor.role === "ADMIN" || actor.role === "PRODUCTION_HEAD"
    || (actor.role === "MANAGER" && (project.managerId === actor.id || (!project.archivedAt && Boolean(project.plannedStart || project.desiredStart))))
    || (actor.role === "PRODUCTION_EMPLOYEE" && !project.archivedAt && Boolean(assignment)));
  return { project, ...confidentialAccess(actor, project, canViewProject) };
}

async function confidentialPayload(tx: Transaction, projectId: string, canEdit: boolean) {
  const [[data], files] = await Promise.all([
    tx.select({ cost: projectConfidential.cost, comment: projectConfidential.comment, updatedAt: projectConfidential.updatedAt }).from(projectConfidential).where(eq(projectConfidential.projectId, projectId)),
    tx.select({ id: confidentialAttachments.id, projectId: confidentialAttachments.projectId, uploaderId: confidentialAttachments.uploaderId, name: confidentialAttachments.name, contentType: confidentialAttachments.contentType, size: confidentialAttachments.size, createdAt: confidentialAttachments.createdAt }).from(confidentialAttachments).where(and(eq(confidentialAttachments.projectId, projectId), isNull(confidentialAttachments.deletedAt))).orderBy(sql`${confidentialAttachments.createdAt} desc`, sql`${confidentialAttachments.id} desc`),
  ]);
  return { cost: data?.cost ?? null, comment: data?.comment ?? null, updatedAt: data?.updatedAt ?? null, attachments: files, canEdit };
}

app.get("/api/projects/:id/attachments", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const params = uuidParam.safeParse(request.params);
  if (!params.success) return reply.code(400).send({ error: "Некоректний ідентифікатор." });
  if (!await attachmentAccess(params.data.id, actor, false)) return reply.code(403).send({ error: "Недостатньо прав." });
  return db.select({ id: attachments.id, projectId: attachments.projectId, uploaderId: attachments.uploaderId, name: attachments.name, contentType: attachments.contentType, size: attachments.size, createdAt: attachments.createdAt }).from(attachments).where(and(eq(attachments.projectId, params.data.id), isNull(attachments.deletedAt))).orderBy(sql`${attachments.createdAt} desc`, sql`${attachments.id} desc`);
});
app.post("/api/projects/:id/attachments", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const params = uuidParam.safeParse(request.params);
  if (!params.success) return reply.code(400).send({ error: "Некоректний ідентифікатор." });
  if (!await attachmentAccess(params.data.id, actor, true)) return reply.code(403).send({ error: "Недостатньо прав." });
  const projectUploads = uploadingProjects.get(params.data.id) ?? 0;
  if (projectUploads >= 2 || activeUploads >= 4) return reply.code(429).send({ error: "Одночасно завантажується забагато файлів. Спробуйте пізніше." });
  uploadingProjects.set(params.data.id, projectUploads + 1);
  activeUploads += 1;
  const key = `local/${params.data.id}/${randomUUID()}`;
  const pendingPath = resolve(pendingDir, `${randomUUID()}.part`);
  let size = 0, reserved = 0;
  let file: Awaited<ReturnType<typeof request.file>>;
  try {
    const [usage] = await db.select({ total: sql<string>`coalesce(sum(${attachments.size}), 0)` }).from(attachments).where(and(eq(attachments.projectId, params.data.id), isNull(attachments.deletedAt)));
    const remaining = attachmentLimit - Number(usage.total);
    if (remaining <= 0) throw new AttachmentLimitExceeded();
    const path = localAttachmentPath(key);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const contentLength = Number(request.headers["content-length"]);
    reserved = Number.isFinite(contentLength) && contentLength > 0 ? Math.min(remaining, contentLength) : remaining;
    const disk = await statfs(attachmentDir);
    if (disk.bavail * disk.bsize < reserved + reservedUploadBytes + 256 * 1024 * 1024) return reply.code(503).send({ error: "Недостатньо вільного місця для завантаження." });
    reservedUploadBytes += reserved;
    file = await request.file();
    if (!file || !file.filename.trim() || file.filename.length > 255) return reply.code(400).send({ error: "Оберіть файл з назвою до 255 символів." });
    await mkdir(pendingDir, { recursive: true, mode: 0o700 });
    const uploadedFile = file;
    const counter = new Transform({ transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      callback(size > remaining ? new AttachmentLimitExceeded() : null, chunk);
    } });
    await pipeline(file.file, counter, createWriteStream(pendingPath, { flags: "wx", mode: 0o600 }));
    if (file.file.truncated) throw new AttachmentLimitExceeded();
    const refreshedActor = await currentUser(request.cookies[sessionCookie]);
    if (!refreshedActor || refreshedActor.id !== actor.id || !await attachmentAccess(params.data.id, refreshedActor, true)) throw new AttachmentAccessChanged();
    const attachment = await db.transaction(async (tx) => {
      if (await sessionStillValid(tx, request.cookies[sessionCookie], actor) !== "ok") throw new AttachmentAccessChanged();
      const [project] = await tx.select().from(projects).where(eq(projects.id, params.data.id)).for("update");
      if (!project || project.archivedAt || !(actor.role === "ADMIN" || actor.role === "PRODUCTION_HEAD" || (actor.role === "MANAGER" && project.managerId === actor.id))) throw new AttachmentAccessChanged();
      const [usage] = await tx.select({ total: sql<string>`coalesce(sum(${attachments.size}), 0)` }).from(attachments).where(and(eq(attachments.projectId, params.data.id), isNull(attachments.deletedAt)));
      if (Number(usage.total) + size > attachmentLimit) throw new AttachmentLimitExceeded();
      const [item] = await tx.insert(attachments).values({ projectId: params.data.id, uploaderId: actor.id, name: uploadedFile.filename, storageKey: key, contentType: /\.mov$/i.test(uploadedFile.filename) && (!uploadedFile.mimetype || uploadedFile.mimetype === "application/octet-stream") ? "video/quicktime" : uploadedFile.mimetype, size }).returning();
      await tx.insert(audit).values({ actorId: actor.id, entityType: "attachment", entityId: item.id, action: "CREATE" });
      await rename(pendingPath, path);
      if (project.confirmedAt && project.plannedStart) {
        const crewIds = (await tx.select({ id: assignments.userId }).from(assignments).where(eq(assignments.projectId, project.id))).map((person) => person.id);
        const recipients = await activeRecipients(tx, crewIds, actor.id);
        const payload = await projectPayload(tx, project, [{ field: "Вкладення", before: null, after: item.name }]);
        const telegramIds = item.size <= 50 * 1024 * 1024 ? [item.id] : [];
        await createNotifications(tx, recipients.map((userId) => ({ userId, type: "PROJECT_ATTACHMENT_ADDED", projectId: project.id, subjectUserId: actor.id, payload, eventKey: `PROJECT_ATTACHMENT_ADDED:${item.id}:${userId}` })), telegramIds);
      }
      return item;
    });
    void scheduleAttachmentProcessing();
    return reply.code(201).send({ id: attachment.id, projectId: attachment.projectId, uploaderId: attachment.uploaderId, name: attachment.name, contentType: attachment.contentType, size: attachment.size, createdAt: attachment.createdAt });
  } catch (error) {
    try {
      await deleteStoredAttachment(key);
    } catch {
      try {
        if (!file) throw new Error("Файл не отримано");
        await db.insert(attachments).values({ projectId: params.data.id, uploaderId: actor.id, name: file.filename, storageKey: key, contentType: /\.mov$/i.test(file.filename) && (!file.mimetype || file.mimetype === "application/octet-stream") ? "video/quicktime" : file.mimetype, size, deletedAt: new Date() });
        void scheduleCleanup();
      } catch {
        request.log.error("Не вдалося зберегти завдання очищення незавершеного вкладення");
      }
    }
    if (error instanceof AttachmentAccessChanged) return reply.code(403).send({ error: "Доступ до об’єкта змінився під час завантаження." });
    if (error instanceof AttachmentLimitExceeded) return reply.code(413).send({ error: "Загальний розмір вкладень об’єкта не може перевищувати 5 ГБ." });
    throw error;
  } finally {
    await rm(pendingPath, { force: true }).catch(() => request.log.error("Не вдалося очистити тимчасове вкладення"));
    const remainingUploads = (uploadingProjects.get(params.data.id) ?? 1) - 1;
    if (remainingUploads > 0) uploadingProjects.set(params.data.id, remainingUploads);
    else uploadingProjects.delete(params.data.id);
    activeUploads -= 1;
    reservedUploadBytes -= reserved;
  }
});
function byteRange(value: string | undefined, size: number) {
  const match = value?.match(/^bytes=(\d*)-(\d*)$/);
  if (!match) return value ? null : undefined;
  let start = match[1] ? Number(match[1]) : NaN;
  let end = match[2] ? Number(match[2]) : NaN;
  if (Number.isNaN(start)) {
    const suffix = end;
    if (!Number.isInteger(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix); end = size - 1;
  } else {
    if (!Number.isInteger(start) || start < 0 || start >= size) return null;
    end = Number.isNaN(end) ? size - 1 : Math.min(end, size - 1);
    if (!Number.isInteger(end) || end < start) return null;
  }
  return { start, end };
}
async function sendLocalMedia(request: { headers: { range?: string; "if-none-match"?: string } }, reply: FastifyReply, path: string, contentType: string, etag: string) {
  let info;
  try { info = await stat(path); }
  catch { return reply.code(404).header("Retry-After", "2").send({ error: "Оптимізована версія ще обробляється." }); }
  reply.header("Content-Type", contentType).header("Content-Length", info.size).header("X-Content-Type-Options", "nosniff").header("Cache-Control", "private, max-age=300").header("ETag", etag);
  if (contentType.startsWith("video/")) reply.header("Accept-Ranges", "bytes");
  if (request.headers["if-none-match"] === etag && !request.headers.range) return reply.code(304).send();
  if (!contentType.startsWith("video/")) return reply.send(createReadStream(path));
  const range = byteRange(request.headers.range, info.size);
  if (range === null) return reply.code(416).header("Content-Range", `bytes */${info.size}`).send();
  if (range) reply.code(206).header("Content-Range", `bytes ${range.start}-${range.end}/${info.size}`).header("Content-Length", range.end - range.start + 1);
  return reply.send(createReadStream(path, range ? { start: range.start, end: range.end } : undefined));
}
app.get("/api/projects/:id/attachments/:attachmentId/thumbnail", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const params = attachmentParams.safeParse(request.params);
  if (!params.success) return reply.code(400).send({ error: "Некоректний ідентифікатор." });
  if (!await attachmentAccess(params.data.id, actor, false)) return reply.code(403).send({ error: "Недостатньо прав." });
  const [item] = await db.select().from(attachments).where(and(eq(attachments.id, params.data.attachmentId), eq(attachments.projectId, params.data.id), isNull(attachments.deletedAt)));
  if (!item) return reply.code(404).send({ error: "Файл не знайдено." });
  if (!item.contentType.startsWith("image/") && !isVideoAttachment(item.contentType, item.name) && item.contentType.toLowerCase() !== "application/pdf" && !isOfficeDocument(item.contentType)) return reply.code(404).send({ error: "Попередній перегляд недоступний." });
  return sendLocalMedia(request, reply, attachmentDerivativePaths(attachmentDir, item.id)[isOfficeDocument(item.contentType) ? "officeThumbnail" : "thumbnail"], "image/webp", `"thumbnail-${item.id}-${isOfficeDocument(item.contentType) ? "fonts-v2" : "original"}"`);
});
app.get("/api/projects/:id/attachments/:attachmentId/preview", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const params = attachmentParams.safeParse(request.params);
  if (!params.success) return reply.code(400).send({ error: "Некоректний ідентифікатор." });
  if (!await attachmentAccess(params.data.id, actor, false)) return reply.code(403).send({ error: "Недостатньо прав." });
  const [item] = await db.select().from(attachments).where(and(eq(attachments.id, params.data.attachmentId), eq(attachments.projectId, params.data.id), isNull(attachments.deletedAt)));
  if (!item) return reply.code(404).send({ error: "Файл не знайдено." });
  if (item.contentType.startsWith("image/")) return sendLocalMedia(request, reply, attachmentDerivativePaths(attachmentDir, item.id).imagePreview, "image/webp", `"image-preview-${item.id}"`);
  if (isVideoAttachment(item.contentType, item.name)) return sendLocalMedia(request, reply, attachmentDerivativePaths(attachmentDir, item.id).videoPreview, "video/mp4", `"video-preview-${item.id}"`);
  if (isOfficeDocument(item.contentType)) {
    const spreadsheet = isSpreadsheet(item.contentType);
    if (spreadsheet) reply.header("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'");
    return sendLocalMedia(request, reply, attachmentDerivativePaths(attachmentDir, item.id)[spreadsheet ? "spreadsheetPreview" : "documentPreview"], spreadsheet ? "text/html; charset=utf-8" : "application/pdf", `"document-preview-${item.id}"`);
  }
  return reply.code(404).send({ error: "Оптимізована версія недоступна." });
});
app.get("/api/projects/:id/attachments-download", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const params = uuidParam.safeParse(request.params);
  if (!params.success) return reply.code(400).send({ error: "Некоректний ідентифікатор." });
  if (!await attachmentAccess(params.data.id, actor, false)) return reply.code(403).send({ error: "Недостатньо прав." });
  const [project, items] = await Promise.all([
    db.select({ name: projects.name }).from(projects).where(eq(projects.id, params.data.id)).limit(1),
    db.select({ name: attachments.name, storageKey: attachments.storageKey }).from(attachments).where(and(eq(attachments.projectId, params.data.id), isNull(attachments.deletedAt))).orderBy(attachments.createdAt, attachments.id),
  ]);
  if (!project[0]) return reply.code(404).send({ error: "Об’єкт не знайдено." });
  if (items.length < 2) return reply.code(400).send({ error: "Для архіву потрібно щонайменше два вкладення." });
  if ((request.query as { check?: string }).check === "1") return { ok: true };
  return sendAttachmentArchive(reply, project[0].name, items);
});
app.get("/api/projects/:id/attachments/:attachmentId", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const params = attachmentParams.safeParse(request.params);
  if (!params.success) return reply.code(400).send({ error: "Некоректний ідентифікатор." });
  if (!await attachmentAccess(params.data.id, actor, false)) return reply.code(403).send({ error: "Недостатньо прав." });
  const [item] = await db.select().from(attachments).where(and(eq(attachments.id, params.data.attachmentId), eq(attachments.projectId, params.data.id), isNull(attachments.deletedAt)));
  if (!item) return reply.code(404).send({ error: "Файл не знайдено." });
  const storedContentType = item.contentType.toLowerCase();
  const contentType = storedContentType === "application/pdf" || storedContentType.startsWith("image/") || storedContentType.startsWith("video/") || storedContentType.startsWith("audio/") || storedContentType.startsWith("text/") ? storedContentType : "application/octet-stream";
  const disposition = (request.query as { download?: string }).download === "1" || contentType === "application/octet-stream" ? "attachment" : "inline";
  const etag = `"attachment-${item.id}"`;
  if (disposition === "attachment") allowTelegramDownload(reply);
  reply.header("Content-Type", contentType).header("X-Content-Type-Options", "nosniff").header("Content-Disposition", `${disposition}; filename="${asciiDownloadName(item.name, "file")}"; filename*=UTF-8''${encodeURIComponent(item.name)}`).header("Accept-Ranges", "bytes").header("Cache-Control", "private, max-age=300").header("ETag", etag);
  if (request.headers["if-none-match"] === etag && !request.headers.range) return reply.code(304).send();
  const range = byteRange(request.headers.range, item.size);
  if (range === null) return reply.code(416).header("Content-Range", `bytes */${item.size}`).send();
  if (range) reply.code(206).header("Content-Range", `bytes ${range.start}-${range.end}/${item.size}`).header("Content-Length", range.end - range.start + 1);
  else reply.header("Content-Length", item.size);
  if (item.storageKey.startsWith("local/")) return reply.send(createReadStream(localAttachmentPath(item.storageKey), range ? { start: range.start, end: range.end } : undefined));
  if (!storage || !bucket) return reply.code(503).send({ error: "Попереднє сховище файлів не налаштовано." });
  const object = await storage.send(new GetObjectCommand({ Bucket: bucket, Key: item.storageKey, Range: range ? `bytes=${range.start}-${range.end}` : undefined }));
  return reply.send(object.Body);
});
app.patch("/api/projects/:id/attachments/:attachmentId", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const params = attachmentParams.safeParse(request.params);
  const input = z.object({ name: z.string().trim().min(1).max(255), expectedName: z.string().max(255).optional() }).strict().safeParse(request.body);
  if (!params.success || !input.success) return reply.code(400).send({ error: "Некоректні дані." });
  if (!await attachmentAccess(params.data.id, actor, true)) return reply.code(403).send({ error: "Недостатньо прав." });
  return db.transaction(async (tx) => {
    const sessionStatus = await sessionStillValid(tx, request.cookies[sessionCookie], actor);
    if (sessionStatus !== "ok") return reply.code(sessionStatus === "changed" ? 409 : 401).send({ error: sessionStatus === "changed" ? "Права змінилися. Оновіть дані та повторіть дію." : "Сесію завершено." });
    const [project] = await tx.select().from(projects).where(eq(projects.id, params.data.id)).for("update");
    if (!project || project.archivedAt || !(actor.role === "ADMIN" || actor.role === "PRODUCTION_HEAD" || (actor.role === "MANAGER" && project.managerId === actor.id))) return reply.code(403).send({ error: "Недостатньо прав." });
    const [found] = await tx.select().from(attachments).where(and(eq(attachments.id, params.data.attachmentId), eq(attachments.projectId, params.data.id), isNull(attachments.deletedAt))).for("update");
    if (!found) return reply.code(404).send({ error: "Файл не знайдено." });
    if (actor.role !== "ADMIN" && found.uploaderId !== actor.id) return reply.code(403).send({ error: "Можна перейменувати лише власний файл." });
    if (found.name === input.data.name) return found;
    const [updated] = await tx.update(attachments).set({ name: input.data.name }).where(eq(attachments.id, found.id)).returning();
    await tx.insert(audit).values({ actorId: actor.id, entityType: "attachment", entityId: found.id, action: "UPDATE", field: "name", oldValue: found.name, newValue: updated.name });
    return updated;
  });
});
app.delete("/api/projects/:id/attachments/:attachmentId", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const params = attachmentParams.safeParse(request.params);
  if (!params.success) return reply.code(400).send({ error: "Некоректний ідентифікатор." });
  if (!await attachmentAccess(params.data.id, actor, true)) return reply.code(403).send({ error: "Недостатньо прав." });
  const item = await db.transaction(async (tx) => {
    const sessionStatus = await sessionStillValid(tx, request.cookies[sessionCookie], actor);
    if (sessionStatus !== "ok") return sessionStatus;
    const [project] = await tx.select().from(projects).where(eq(projects.id, params.data.id)).for("update");
    if (!project || project.archivedAt || !(actor.role === "ADMIN" || actor.role === "PRODUCTION_HEAD" || (actor.role === "MANAGER" && project.managerId === actor.id))) return false;
    const [found] = await tx.select().from(attachments).where(and(eq(attachments.id, params.data.attachmentId), eq(attachments.projectId, params.data.id), isNull(attachments.deletedAt))).for("update");
    if (!found) return null;
    if (actor.role !== "ADMIN" && found.uploaderId !== actor.id) return false;
    await tx.update(attachments).set({ deletedAt: new Date() }).where(eq(attachments.id, found.id));
    await tx.delete(telegramAttachmentDeliveries).where(and(eq(telegramAttachmentDeliveries.attachmentId, found.id), isNull(telegramAttachmentDeliveries.sentAt)));
    await tx.insert(audit).values({ actorId: actor.id, entityType: "attachment", entityId: found.id, action: "DELETE" });
    return found;
  });
  if (item === "changed" || item === "unauthorized") return reply.code(item === "changed" ? 409 : 401).send({ error: item === "changed" ? "Права змінилися. Оновіть дані та повторіть дію." : "Сесію завершено." });
  if (item === null) return reply.code(404).send({ error: "Файл не знайдено." });
  if (item === false) return reply.code(403).send({ error: "Можна видалити лише власний файл." });
  void removeAttachmentDerivatives(attachmentDir, item.id);
  void scheduleCleanup();
  return { ok: true };
});

const confidentialInput = z.object({
  cost: z.number().finite().nonnegative().max(999999999999.99).nullable(),
  comment: z.string().trim().max(10000).nullable(),
  expectedUpdatedAt: z.iso.datetime({ offset: true }).nullable(),
}).strict();

app.put("/api/projects/:id/confidential", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const params = uuidParam.safeParse(request.params), input = confidentialInput.safeParse(request.body);
  if (!params.success || !input.success) return reply.code(400).send({ error: "Некоректні конфіденційні дані." });
  return db.transaction(async (tx) => {
    if (await sessionStillValid(tx, request.cookies[sessionCookie], actor) !== "ok") throw new SessionExpired();
    const permission = await confidentialProjectAccess(tx, params.data.id, actor.id);
    if (!permission.project) return reply.code(404).send({ error: "Об’єкт не знайдено." });
    if (!permission.canEdit) return reply.code(403).send({ error: "Недостатньо прав." });
    const [old] = await tx.select().from(projectConfidential).where(eq(projectConfidential.projectId, params.data.id)).for("update");
    if (input.data.expectedUpdatedAt && (!old || new Date(input.data.expectedUpdatedAt).getTime() !== old.updatedAt.getTime())) return reply.code(409).send({ error: "Конфіденційні дані змінилися. Оновіть картку." });
    const cost = input.data.cost === null ? null : input.data.cost.toFixed(2);
    const comment = input.data.comment || null;
    const [saved] = old
      ? await tx.update(projectConfidential).set({ cost, comment, updatedAt: sql`greatest(clock_timestamp(), ${projectConfidential.updatedAt} + interval '1 millisecond')` }).where(eq(projectConfidential.projectId, params.data.id)).returning()
      : await tx.insert(projectConfidential).values({ projectId: params.data.id, cost, comment }).returning();
    for (const field of ["cost", "comment"] as const) {
      if ((old?.[field] ?? null) !== saved[field]) await tx.insert(audit).values({ actorId: actor.id, entityType: "project_confidential", entityId: params.data.id, action: "UPDATE", field });
    }
    return confidentialPayload(tx, params.data.id, true);
  });
});

app.post("/api/projects/:id/confidential/attachments", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const params = uuidParam.safeParse(request.params);
  if (!params.success) return reply.code(400).send({ error: "Некоректний ідентифікатор." });
  const permission = await db.transaction((tx) => confidentialProjectAccess(tx, params.data.id, actor.id));
  if (!permission.project) return reply.code(404).send({ error: "Об’єкт не знайдено." });
  if (!permission.canEdit) return reply.code(403).send({ error: "Недостатньо прав." });
  const projectUploads = uploadingProjects.get(params.data.id) ?? 0;
  if (projectUploads >= 2 || activeUploads >= 4) return reply.code(429).send({ error: "Одночасно завантажується забагато файлів. Спробуйте пізніше." });
  uploadingProjects.set(params.data.id, projectUploads + 1); activeUploads += 1;
  const key = `local/${params.data.id}/${randomUUID()}`, pendingPath = resolve(pendingDir, `${randomUUID()}.part`);
  let size = 0, reserved = 0;
  try {
    const [usage] = await db.select({ total: sql<string>`coalesce(sum(${confidentialAttachments.size}), 0)` }).from(confidentialAttachments).where(and(eq(confidentialAttachments.projectId, params.data.id), isNull(confidentialAttachments.deletedAt)));
    const remaining = attachmentLimit - Number(usage.total);
    if (remaining <= 0) throw new AttachmentLimitExceeded();
    const contentLength = Number(request.headers["content-length"]);
    reserved = Number.isFinite(contentLength) && contentLength > 0 ? Math.min(remaining, contentLength) : remaining;
    const disk = await statfs(attachmentDir);
    if (disk.bavail * disk.bsize < reserved + reservedUploadBytes + 256 * 1024 * 1024) return reply.code(503).send({ error: "Недостатньо вільного місця для завантаження." });
    reservedUploadBytes += reserved;
    const file = await request.file();
    if (!file || !file.filename.trim() || file.filename.length > 255) return reply.code(400).send({ error: "Оберіть файл з назвою до 255 символів." });
    await mkdir(pendingDir, { recursive: true, mode: 0o700 });
    const counter = new Transform({ transform(chunk: Buffer, _encoding, callback) { size += chunk.length; callback(size > remaining ? new AttachmentLimitExceeded() : null, chunk); } });
    await pipeline(file.file, counter, createWriteStream(pendingPath, { flags: "wx", mode: 0o600 }));
    if (file.file.truncated) throw new AttachmentLimitExceeded();
    const path = localAttachmentPath(key);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const item = await db.transaction(async (tx) => {
      if (await sessionStillValid(tx, request.cookies[sessionCookie], actor) !== "ok") throw new AttachmentAccessChanged();
      const refreshedPermission = await confidentialProjectAccess(tx, params.data.id, actor.id);
      if (!refreshedPermission.canEdit) throw new AttachmentAccessChanged();
      await tx.insert(projectConfidential).values({ projectId: params.data.id }).onConflictDoNothing();
      const [currentUsage] = await tx.select({ total: sql<string>`coalesce(sum(${confidentialAttachments.size}), 0)` }).from(confidentialAttachments).where(and(eq(confidentialAttachments.projectId, params.data.id), isNull(confidentialAttachments.deletedAt)));
      if (Number(currentUsage.total) + size > attachmentLimit) throw new AttachmentLimitExceeded();
      const [created] = await tx.insert(confidentialAttachments).values({ projectId: params.data.id, uploaderId: actor.id, name: file.filename, storageKey: key, contentType: /\.mov$/i.test(file.filename) && (!file.mimetype || file.mimetype === "application/octet-stream") ? "video/quicktime" : file.mimetype, size }).returning();
      await rename(pendingPath, path);
      await tx.insert(audit).values({ actorId: actor.id, entityType: "confidential_attachment", entityId: created.id, action: "CREATE" });
      return created;
    });
    void scheduleAttachmentProcessing();
    return reply.code(201).send({ id: item.id, projectId: item.projectId, uploaderId: item.uploaderId, name: item.name, contentType: item.contentType, size: item.size, createdAt: item.createdAt });
  } catch (error) {
    await rm(pendingPath, { force: true }).catch(() => undefined);
    await deleteStoredAttachment(key).catch(() => undefined);
    if (error instanceof AttachmentAccessChanged) return reply.code(403).send({ error: "Доступ змінився під час завантаження." });
    if (error instanceof AttachmentLimitExceeded) return reply.code(413).send({ error: "Загальний розмір конфіденційних вкладень не може перевищувати 5 ГБ." });
    throw error;
  } finally {
    await rm(pendingPath, { force: true }).catch(() => undefined);
    const remainingUploads = (uploadingProjects.get(params.data.id) ?? 1) - 1;
    if (remainingUploads > 0) uploadingProjects.set(params.data.id, remainingUploads); else uploadingProjects.delete(params.data.id);
    activeUploads -= 1; reservedUploadBytes -= reserved;
  }
});

const googleImportInput = z.object({ projectId: z.string().uuid(), requestId: z.string().uuid(), confidential: z.boolean(), files: z.array(z.object({ id: z.string().min(1).max(200), name: z.string().min(1).max(255) }).strict()).min(1).max(20) }).strict();
const googleImportControllers = new Map<string, AbortController>();
let googleImportTask: Promise<void> | undefined;
let googleImportsStopping = false;

async function googleImportAllowed(projectId: string, userId: string, confidential: boolean) {
  const [actor] = await db.select({ id: users.id, role: users.role, active: users.active }).from(users).where(eq(users.id, userId));
  if (!actor?.active) return false;
  if (confidential) return (await db.transaction((tx) => confidentialProjectAccess(tx, projectId, userId))).canEdit;
  const [project] = await db.select({ managerId: projects.managerId, archivedAt: projects.archivedAt }).from(projects).where(eq(projects.id, projectId));
  return Boolean(project && !project.archivedAt && (actor.role === "ADMIN" || actor.role === "PRODUCTION_HEAD" || (actor.role === "MANAGER" && project.managerId === userId)));
}

async function runGoogleImport(id: string) {
  const [job] = await db.update(googleDriveImports).set({ status: "RUNNING", error: null, bytesLoaded: 0, updatedAt: new Date() }).where(and(eq(googleDriveImports.id, id), eq(googleDriveImports.status, "PENDING"))).returning();
  if (!job) return;
  const controller = new AbortController();
  googleImportControllers.set(id, controller);
  const key = `local/${job.projectId}/${randomUUID()}`;
  const pendingPath = resolve(pendingDir, `${id}.part`);
  let stored = false, size = 0;
  let sourceRefreshToken: string | undefined;
  activeUploads += 1;
  uploadingProjects.set(job.projectId, (uploadingProjects.get(job.projectId) ?? 0) + 1);
  try {
    if (!await googleImportAllowed(job.projectId, job.userId, job.confidential)) throw new Error("Доступ до об’єкта змінився.");
    const [sourceAccount] = await db.select({ refreshToken: googleDriveAccounts.refreshToken }).from(googleDriveAccounts).where(eq(googleDriveAccounts.userId, job.userId));
    if (!sourceAccount) throw new Error("Google Drive відключено під час імпорту.");
    sourceRefreshToken = sourceAccount.refreshToken;
    const token = await googleAccessToken(job.userId);
    const metadataResponse = await googleDriveFetch(token, `files/${encodeURIComponent(job.fileId)}?fields=id,name,mimeType,size,capabilities(canDownload),trashed&supportsAllDrives=true`, controller.signal);
    const metadata = await metadataResponse.json() as { id: string; name: string; mimeType: string; size?: string; capabilities?: { canDownload?: boolean }; trashed?: boolean };
    if (metadata.trashed || metadata.capabilities?.canDownload === false || !supportedGoogleFile(metadata.mimeType)) throw new Error("Цей файл не можна завантажити з Google Drive.");
    const exported = googleExport(metadata);
    const name = safeDownloadName(exported.name, "file");
    if (name.length > 255) throw new Error("Назва файла надто довга.");
    const table = job.confidential ? confidentialAttachments : attachments;
    const [usage] = await db.select({ total: sql<string>`coalesce(sum(${table.size}), 0)` }).from(table).where(and(eq(table.projectId, job.projectId), isNull(table.deletedAt)));
    const remaining = attachmentLimit - Number(usage.total);
    const expectedSize = metadata.size ? Number(metadata.size) : null;
    if (remaining <= 0 || (expectedSize !== null && expectedSize > remaining)) throw new AttachmentLimitExceeded();
    const disk = await statfs(attachmentDir);
    if (disk.bavail * disk.bsize < Math.min(remaining, expectedSize ?? (exported.exportMimeType ? 10 * 1024 * 1024 : 0)) + reservedUploadBytes + 256 * 1024 * 1024) throw new Error("Недостатньо вільного місця для імпорту.");
    const resource = exported.exportMimeType
      ? `files/${encodeURIComponent(job.fileId)}/export?mimeType=${encodeURIComponent(exported.exportMimeType)}`
      : `files/${encodeURIComponent(job.fileId)}?alt=media&supportsAllDrives=true`;
    const response = await googleDriveFetch(token, resource, controller.signal);
    if (!response.body) throw new Error("Google Drive не повернув файл.");
    await mkdir(pendingDir, { recursive: true, mode: 0o700 });
    let lastProgress = 0;
    const counter = new Transform({ transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      if (size > remaining || (exported.exportMimeType && size > 10 * 1024 * 1024)) return callback(new AttachmentLimitExceeded());
      if (size - lastProgress >= 4 * 1024 * 1024) {
        lastProgress = size;
        void db.update(googleDriveImports).set({ bytesLoaded: sql`greatest(${googleDriveImports.bytesLoaded}, ${size})`, size: expectedSize, updatedAt: new Date() }).where(and(eq(googleDriveImports.id, id), eq(googleDriveImports.status, "RUNNING"))).catch(() => undefined);
      }
      callback(null, chunk);
    } });
    await pipeline(Readable.fromWeb(response.body as unknown as import("node:stream/web").ReadableStream), counter, createWriteStream(pendingPath, { flags: "wx", mode: 0o600 }), { signal: controller.signal });
    if (controller.signal.aborted) throw new Error("Імпорт скасовано.");
    if (!await googleImportAllowed(job.projectId, job.userId, job.confidential)) throw new Error("Доступ до об’єкта змінився.");
    const path = localAttachmentPath(key);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await db.transaction(async (tx) => {
      const [currentJob] = await tx.select({ status: googleDriveImports.status }).from(googleDriveImports).where(eq(googleDriveImports.id, id)).for("update");
      if (currentJob?.status !== "RUNNING" || controller.signal.aborted) throw new Error("Імпорт скасовано.");
      const [account] = await tx.select({ refreshToken: googleDriveAccounts.refreshToken, reconnectRequired: googleDriveAccounts.reconnectRequired }).from(googleDriveAccounts).where(eq(googleDriveAccounts.userId, job.userId)).for("share");
      if (!account || account.reconnectRequired || account.refreshToken !== sourceAccount.refreshToken) throw new Error("Google-акаунт змінився під час імпорту. Спробуйте ще раз.");
      const [actor] = await tx.select({ role: users.role, active: users.active }).from(users).where(eq(users.id, job.userId));
      const [project] = await tx.select().from(projects).where(eq(projects.id, job.projectId)).for("update");
      if (!actor?.active || !project || project.archivedAt) throw new AttachmentAccessChanged();
      if (job.confidential) {
        const permission = await confidentialProjectAccess(tx, job.projectId, job.userId);
        if (!permission.canEdit) throw new AttachmentAccessChanged();
        await tx.insert(projectConfidential).values({ projectId: job.projectId }).onConflictDoNothing();
      } else if (!(actor.role === "ADMIN" || actor.role === "PRODUCTION_HEAD" || (actor.role === "MANAGER" && project.managerId === job.userId))) throw new AttachmentAccessChanged();
      const [currentUsage] = await tx.select({ total: sql<string>`coalesce(sum(${table.size}), 0)` }).from(table).where(and(eq(table.projectId, job.projectId), isNull(table.deletedAt)));
      if (Number(currentUsage.total) + size > attachmentLimit) throw new AttachmentLimitExceeded();
      const [item] = job.confidential
        ? await tx.insert(confidentialAttachments).values({ projectId: job.projectId, uploaderId: job.userId, name, storageKey: key, contentType: exported.mimeType, size }).returning()
        : await tx.insert(attachments).values({ projectId: job.projectId, uploaderId: job.userId, name, storageKey: key, contentType: exported.mimeType, size }).returning();
      await rename(pendingPath, path);
      stored = true;
      await tx.insert(audit).values({ actorId: job.userId, entityType: job.confidential ? "confidential_attachment" : "attachment", entityId: item.id, action: "CREATE" });
      if (!job.confidential && project.confirmedAt && project.plannedStart) {
        const crewIds = (await tx.select({ id: assignments.userId }).from(assignments).where(eq(assignments.projectId, project.id))).map((person) => person.id);
        const recipients = await activeRecipients(tx, crewIds, job.userId);
        const payload = await projectPayload(tx, project, [{ field: "Вкладення", before: null, after: item.name }]);
        await createNotifications(tx, recipients.map((userId) => ({ userId, type: "PROJECT_ATTACHMENT_ADDED", projectId: project.id, subjectUserId: job.userId, payload, eventKey: `PROJECT_ATTACHMENT_ADDED:${item.id}:${userId}` })), size <= 50 * 1024 * 1024 ? [item.id] : []);
      }
      await tx.update(googleDriveImports).set({ status: "DONE", name, bytesLoaded: size, size, attachmentId: item.id, updatedAt: new Date() }).where(eq(googleDriveImports.id, id));
    });
    void scheduleAttachmentProcessing();
  } catch (error) {
    if (stored) await deleteStoredAttachment(key).catch(() => undefined);
    const [current] = await db.select({ status: googleDriveImports.status }).from(googleDriveImports).where(eq(googleDriveImports.id, id));
    if (current?.status === "RUNNING") {
      const message = error instanceof AttachmentLimitExceeded ? "Файл перевищує доступний ліміт вкладень або експорту Google (10 МБ)." : error instanceof Error ? error.message : "Не вдалося імпортувати файл.";
      await db.update(googleDriveImports).set({ status: "FAILED", error: message.slice(0, 300), updatedAt: new Date() }).where(and(eq(googleDriveImports.id, id), eq(googleDriveImports.status, "RUNNING")));
      if (error instanceof GoogleAccessError && error.reconnect && sourceRefreshToken) await db.update(googleDriveAccounts).set({ reconnectRequired: true }).where(and(eq(googleDriveAccounts.userId, job.userId), eq(googleDriveAccounts.refreshToken, sourceRefreshToken)));
    }
  } finally {
    await rm(pendingPath, { force: true }).catch(() => undefined);
    googleImportControllers.delete(id);
    activeUploads -= 1;
    const count = (uploadingProjects.get(job.projectId) ?? 1) - 1;
    if (count > 0) uploadingProjects.set(job.projectId, count); else uploadingProjects.delete(job.projectId);
  }
}

function scheduleGoogleImports() {
  if (googleImportTask) return;
  googleImportTask = (async () => {
    while (!googleImportsStopping) {
      const [job] = await db.select({ id: googleDriveImports.id, projectId: googleDriveImports.projectId }).from(googleDriveImports).where(eq(googleDriveImports.status, "PENDING")).orderBy(googleDriveImports.createdAt).limit(1);
      if (!job) return;
      if (activeUploads >= 4 || (uploadingProjects.get(job.projectId) ?? 0) >= 2) { await new Promise((resolve) => setTimeout(resolve, 500)); continue; }
      await runGoogleImport(job.id);
    }
  })().catch(() => app.log.error("Не вдалося обробити чергу імпорту Google Drive")).finally(() => { googleImportTask = undefined; });
}

app.post("/api/google/imports", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const input = googleImportInput.safeParse(request.body);
  if (!input.success) return reply.code(400).send({ error: "Некоректні файли для імпорту." });
  if (!await googleImportAllowed(input.data.projectId, actor.id, input.data.confidential)) return reply.code(403).send({ error: "Недостатньо прав." });
  const [account] = await db.select({ reconnectRequired: googleDriveAccounts.reconnectRequired }).from(googleDriveAccounts).where(eq(googleDriveAccounts.userId, actor.id));
  if (!account || account.reconnectRequired) return reply.code(409).send({ error: "Підключіть Google Drive повторно." });
  for (const file of input.data.files) await db.insert(googleDriveImports).values({ userId: actor.id, projectId: input.data.projectId, requestId: input.data.requestId, fileId: file.id, name: file.name, confidential: input.data.confidential }).onConflictDoNothing();
  const jobs = await db.select({ id: googleDriveImports.id, fileId: googleDriveImports.fileId, name: googleDriveImports.name, status: googleDriveImports.status, bytesLoaded: googleDriveImports.bytesLoaded, size: googleDriveImports.size, error: googleDriveImports.error, confidential: googleDriveImports.confidential }).from(googleDriveImports).where(and(eq(googleDriveImports.userId, actor.id), eq(googleDriveImports.requestId, input.data.requestId), eq(googleDriveImports.projectId, input.data.projectId), eq(googleDriveImports.confidential, input.data.confidential)));
  scheduleGoogleImports();
  return reply.code(202).send({ jobs });
});

app.get("/api/google/imports", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const parsed = z.object({ projectId: z.string().uuid() }).safeParse(request.query);
  if (!parsed.success || !await attachmentAccess(parsed.data.projectId, actor, false)) return reply.code(403).send({ error: "Недостатньо прав." });
  const canViewConfidential = (await db.transaction((tx) => confidentialProjectAccess(tx, parsed.data.projectId, actor.id))).canView;
  return db.select({ id: googleDriveImports.id, fileId: googleDriveImports.fileId, name: googleDriveImports.name, status: googleDriveImports.status, bytesLoaded: googleDriveImports.bytesLoaded, size: googleDriveImports.size, error: googleDriveImports.error, confidential: googleDriveImports.confidential }).from(googleDriveImports).where(and(eq(googleDriveImports.userId, actor.id), eq(googleDriveImports.projectId, parsed.data.projectId), ...(canViewConfidential ? [] : [eq(googleDriveImports.confidential, false)]))).orderBy(sql`${googleDriveImports.createdAt} desc`).limit(100);
});

app.post("/api/google/imports/:id/cancel", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const parsed = uuidParam.safeParse(request.params);
  if (!parsed.success) return reply.code(400).send({ error: "Некоректний ідентифікатор." });
  await db.update(googleDriveImports).set({ status: "CANCELED", updatedAt: new Date() }).where(and(eq(googleDriveImports.id, parsed.data.id), eq(googleDriveImports.userId, actor.id), inArray(googleDriveImports.status, ["PENDING", "RUNNING"])));
  googleImportControllers.get(parsed.data.id)?.abort();
  return { ok: true };
});

app.post("/api/google/imports/:id/retry", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const parsed = uuidParam.safeParse(request.params);
  if (!parsed.success) return reply.code(400).send({ error: "Некоректний ідентифікатор." });
  const [job] = await db.select().from(googleDriveImports).where(and(eq(googleDriveImports.id, parsed.data.id), eq(googleDriveImports.userId, actor.id)));
  if (!job) return reply.code(404).send({ error: "Імпорт не знайдено." });
  if (!await googleImportAllowed(job.projectId, actor.id, job.confidential)) return reply.code(403).send({ error: "Недостатньо прав." });
  await db.update(googleDriveImports).set({ status: "PENDING", error: null, bytesLoaded: 0, updatedAt: new Date() }).where(and(eq(googleDriveImports.id, job.id), inArray(googleDriveImports.status, ["FAILED", "CANCELED"])));
  scheduleGoogleImports();
  return { ok: true };
});

app.get("/api/projects/:id/confidential/attachments/:attachmentId/thumbnail", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const params = attachmentParams.safeParse(request.params);
  if (!params.success) return reply.code(400).send({ error: "Некоректний ідентифікатор." });
  const permission = await db.transaction((tx) => confidentialProjectAccess(tx, params.data.id, actor.id));
  if (!permission.canView) return reply.code(403).send({ error: "Недостатньо прав." });
  const [item] = await db.select().from(confidentialAttachments).where(and(eq(confidentialAttachments.id, params.data.attachmentId), eq(confidentialAttachments.projectId, params.data.id), isNull(confidentialAttachments.deletedAt)));
  if (!item || (!item.contentType.startsWith("image/") && !isVideoAttachment(item.contentType, item.name) && item.contentType.toLowerCase() !== "application/pdf" && !isOfficeDocument(item.contentType))) return reply.code(404).send({ error: "Попередній перегляд недоступний." });
  return sendLocalMedia(request, reply, attachmentDerivativePaths(attachmentDir, item.id)[isOfficeDocument(item.contentType) ? "officeThumbnail" : "thumbnail"], "image/webp", `"confidential-thumbnail-${item.id}-${isOfficeDocument(item.contentType) ? "fonts-v2" : "original"}"`);
});

app.get("/api/projects/:id/confidential/attachments/:attachmentId/preview", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const params = attachmentParams.safeParse(request.params);
  if (!params.success) return reply.code(400).send({ error: "Некоректний ідентифікатор." });
  const permission = await db.transaction((tx) => confidentialProjectAccess(tx, params.data.id, actor.id));
  if (!permission.canView) return reply.code(403).send({ error: "Недостатньо прав." });
  const [item] = await db.select().from(confidentialAttachments).where(and(eq(confidentialAttachments.id, params.data.attachmentId), eq(confidentialAttachments.projectId, params.data.id), isNull(confidentialAttachments.deletedAt)));
  if (!item) return reply.code(404).send({ error: "Файл не знайдено." });
  if (item.contentType.startsWith("image/")) return sendLocalMedia(request, reply, attachmentDerivativePaths(attachmentDir, item.id).imagePreview, "image/webp", `"confidential-image-preview-${item.id}"`);
  if (isVideoAttachment(item.contentType, item.name)) return sendLocalMedia(request, reply, attachmentDerivativePaths(attachmentDir, item.id).videoPreview, "video/mp4", `"confidential-video-preview-${item.id}"`);
  if (isOfficeDocument(item.contentType)) {
    const spreadsheet = isSpreadsheet(item.contentType);
    if (spreadsheet) reply.header("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'");
    return sendLocalMedia(request, reply, attachmentDerivativePaths(attachmentDir, item.id)[spreadsheet ? "spreadsheetPreview" : "documentPreview"], spreadsheet ? "text/html; charset=utf-8" : "application/pdf", `"confidential-document-preview-${item.id}"`);
  }
  return reply.code(404).send({ error: "Оптимізована версія недоступна." });
});

app.get("/api/projects/:id/confidential/attachments-download", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const params = uuidParam.safeParse(request.params);
  if (!params.success) return reply.code(400).send({ error: "Некоректний ідентифікатор." });
  const permission = await db.transaction((tx) => confidentialProjectAccess(tx, params.data.id, actor.id));
  if (!permission.canView) return reply.code(403).send({ error: "Недостатньо прав." });
  const [project, items] = await Promise.all([
    db.select({ name: projects.name }).from(projects).where(eq(projects.id, params.data.id)).limit(1),
    db.select({ name: confidentialAttachments.name, storageKey: confidentialAttachments.storageKey }).from(confidentialAttachments).where(and(eq(confidentialAttachments.projectId, params.data.id), isNull(confidentialAttachments.deletedAt))).orderBy(confidentialAttachments.createdAt, confidentialAttachments.id),
  ]);
  if (!project[0]) return reply.code(404).send({ error: "Об’єкт не знайдено." });
  if (items.length < 2) return reply.code(400).send({ error: "Для архіву потрібно щонайменше два вкладення." });
  if ((request.query as { check?: string }).check === "1") return { ok: true };
  return sendAttachmentArchive(reply, project[0].name, items, "-confidential");
});

app.get("/api/projects/:id/confidential/attachments/:attachmentId", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const params = attachmentParams.safeParse(request.params);
  if (!params.success) return reply.code(400).send({ error: "Некоректний ідентифікатор." });
  const permission = await db.transaction((tx) => confidentialProjectAccess(tx, params.data.id, actor.id));
  if (!permission.canView) return reply.code(403).send({ error: "Недостатньо прав." });
  const [item] = await db.select().from(confidentialAttachments).where(and(eq(confidentialAttachments.id, params.data.attachmentId), eq(confidentialAttachments.projectId, params.data.id), isNull(confidentialAttachments.deletedAt)));
  if (!item) return reply.code(404).send({ error: "Файл не знайдено." });
  const safeType = item.contentType.toLowerCase(), contentType = safeType === "application/pdf" || /^(image|video|audio|text)\//.test(safeType) ? safeType : "application/octet-stream";
  const disposition = (request.query as { download?: string }).download === "1" || contentType === "application/octet-stream" ? "attachment" : "inline";
  const etag = `"confidential-attachment-${item.id}"`;
  if (disposition === "attachment") allowTelegramDownload(reply);
  reply.header("Content-Type", contentType).header("X-Content-Type-Options", "nosniff").header("Content-Disposition", `${disposition}; filename="${asciiDownloadName(item.name, "file")}"; filename*=UTF-8''${encodeURIComponent(item.name)}`).header("Accept-Ranges", "bytes").header("Cache-Control", "private, max-age=300").header("ETag", etag);
  if (request.headers["if-none-match"] === etag && !request.headers.range) return reply.code(304).send();
  const range = byteRange(request.headers.range, item.size);
  if (range === null) return reply.code(416).header("Content-Range", `bytes */${item.size}`).send();
  if (range) reply.code(206).header("Content-Range", `bytes ${range.start}-${range.end}/${item.size}`).header("Content-Length", range.end - range.start + 1);
  else reply.header("Content-Length", item.size);
  if (item.storageKey.startsWith("local/")) return reply.send(createReadStream(localAttachmentPath(item.storageKey), range ? { start: range.start, end: range.end } : undefined));
  if (!storage || !bucket) return reply.code(503).send({ error: "Попереднє сховище файлів не налаштовано." });
  const object = await storage.send(new GetObjectCommand({ Bucket: bucket, Key: item.storageKey, Range: range ? `bytes=${range.start}-${range.end}` : undefined }));
  return reply.send(object.Body);
});

app.delete("/api/projects/:id/confidential/attachments/:attachmentId", async (request, reply) => {
  const actor = await currentUser(request.cookies[sessionCookie]);
  if (!actor) return reply.code(401).send({ error: "Потрібно увійти." });
  const params = attachmentParams.safeParse(request.params);
  if (!params.success) return reply.code(400).send({ error: "Некоректний ідентифікатор." });
  const item = await db.transaction(async (tx) => {
    if (await sessionStillValid(tx, request.cookies[sessionCookie], actor) !== "ok") throw new SessionExpired();
    const permission = await confidentialProjectAccess(tx, params.data.id, actor.id);
    if (!permission.canEdit) return false;
    const [found] = await tx.select().from(confidentialAttachments).where(and(eq(confidentialAttachments.id, params.data.attachmentId), eq(confidentialAttachments.projectId, params.data.id), isNull(confidentialAttachments.deletedAt))).for("update");
    if (!found) return null;
    await tx.update(confidentialAttachments).set({ deletedAt: new Date() }).where(eq(confidentialAttachments.id, found.id));
    await tx.insert(storageDeletionJobs).values({ storageKey: found.storageKey }).onConflictDoNothing();
    await tx.insert(audit).values({ actorId: actor.id, entityType: "confidential_attachment", entityId: found.id, action: "DELETE" });
    return found;
  });
  if (item === false) return reply.code(403).send({ error: "Недостатньо прав." });
  if (item === null) return reply.code(404).send({ error: "Файл не знайдено." });
  void removeAttachmentDerivatives(attachmentDir, item.id); void scheduleCleanup();
  return { ok: true };
});

type TelegramResponse = { ok: boolean; description?: string; error_code?: number };
class TelegramApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
async function telegramRequest(method: string, body: object): Promise<void> {
  if (!telegramToken) throw new Error("Telegram bot is not configured");
  const response = await fetch(`https://api.telegram.org/bot${telegramToken}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const result = await response.json() as TelegramResponse;
  if (!response.ok || !result.ok) throw new TelegramApiError(result.description || `Telegram HTTP ${response.status}`, result.error_code ?? response.status);
}
async function telegramAttachmentBytes(item: typeof attachments.$inferSelect) {
  return item.storageKey.startsWith("local/")
    ? readFile(localAttachmentPath(item.storageKey))
    : storage && bucket
      ? storage.send(new GetObjectCommand({ Bucket: bucket, Key: item.storageKey })).then(async (object) => object.Body?.transformToByteArray())
      : undefined;
}
async function telegramFileRequest(chatId: number, items: (typeof attachments.$inferSelect)[], projectName: string) {
  if (!telegramToken) throw new Error("Telegram bot is not configured");
  const form = new FormData();
  form.set("chat_id", String(chatId));
  const caption = Array.from(`Вкладення до об’єкта: ${projectName}`).slice(0, 1024).join("");
  const media = [];
  for (const [index, item] of items.entries()) {
    const bytes = await telegramAttachmentBytes(item);
    if (!bytes) throw new Error("Сховище вкладень недоступне");
    const field = `file${index}`;
    form.set(field, new Blob([Uint8Array.from(bytes).buffer], { type: item.contentType || "application/octet-stream" }), item.name);
    media.push({ type: "document", media: `attach://${field}`, ...(index === 0 ? { caption } : {}) });
  }
  const method = items.length === 1 ? "sendDocument" : "sendMediaGroup";
  if (items.length === 1) {
    form.set("document", `attach://file0`);
    form.set("caption", caption);
  } else {
    form.set("media", JSON.stringify(media));
  }
  const response = await fetch(`https://api.telegram.org/bot${telegramToken}/${method}`, { method: "POST", body: form, signal: AbortSignal.timeout(120_000) });
  const result = await response.json() as TelegramResponse;
  if (!response.ok || !result.ok) throw new TelegramApiError(result.description || `Telegram HTTP ${response.status}`, result.error_code ?? response.status);
}

const telegramUpdate = z.object({
  message: z.object({
    text: z.string(),
    chat: z.object({ id: z.number() }),
    from: z.object({ id: z.number(), username: z.string().optional() }),
  }).optional(),
}).passthrough();

app.post("/api/telegram/webhook", async (request, reply) => {
  if (!telegramWebhookSecret || request.headers["x-telegram-bot-api-secret-token"] !== telegramWebhookSecret) return reply.code(403).send({ ok: false });
  const update = telegramUpdate.safeParse(request.body);
  if (!update.success || !update.data.message) return { ok: true };
  const { message } = update.data;
  const start = /^\/start(?:@\w+)?\s+([A-Za-z0-9_-]+)$/.exec(message.text.trim());
  if (!start) return { ok: true };
  const tokenHash = createHash("sha256").update(start[1]).digest("hex");
  const result = await db.transaction(async (tx) => {
    const [token] = await tx.select().from(telegramLinkTokens).where(and(eq(telegramLinkTokens.tokenHash, tokenHash), isNull(telegramLinkTokens.usedAt), gt(telegramLinkTokens.expiresAt, new Date()))).for("update");
    if (!token) return "expired" as const;
    const [userLink] = await tx.select().from(telegramLinks).where(eq(telegramLinks.userId, token.userId));
    if (userLink) {
      await tx.update(telegramLinkTokens).set({ usedAt: new Date() }).where(eq(telegramLinkTokens.tokenHash, tokenHash));
      return "already-linked" as const;
    }
    const [telegramLink] = await tx.select().from(telegramLinks).where(eq(telegramLinks.telegramUserId, message.from.id));
    if (telegramLink) return "telegram-in-use" as const;
    await tx.insert(telegramLinks).values({ userId: token.userId, telegramUserId: message.from.id, chatId: message.chat.id, username: message.from.username ?? null });
    await tx.update(telegramLinkTokens).set({ usedAt: new Date() }).where(eq(telegramLinkTokens.tokenHash, tokenHash));
    return "linked" as const;
  });
  const confirmation = result === "linked" ? "Telegram успішно підключено до GIS." : result === "telegram-in-use" ? "Цей Telegram уже підключено до іншого користувача GIS." : result === "already-linked" ? "До вашого профілю GIS уже підключено Telegram." : "Посилання недійсне або його термін дії минув. Створіть нове посилання в GIS.";
  try { await telegramRequest("sendMessage", { chat_id: message.chat.id, text: confirmation }); }
  catch (error) { request.log.error({ error: error instanceof Error ? error.message : "unknown" }, "Не вдалося надіслати підтвердження Telegram"); }
  return { ok: true };
});

let telegramDeliveryTask: Promise<void> | undefined;
function deliverTelegramNotifications() {
  if (!telegramToken || telegramDeliveryTask) return telegramDeliveryTask;
  telegramDeliveryTask = (async () => {
    const lockClient = await pool.connect();
    let acquired = false;
    try {
      const result = await lockClient.query<{ acquired: boolean }>("select pg_try_advisory_lock(hashtext('gis_telegram_delivery')) as acquired");
      acquired = result.rows[0]?.acquired === true;
      if (!acquired) return;
      const batch = await db.select({ delivery: telegramDeliveries, notification: notifications, chatId: telegramLinks.chatId, userActive: users.active }).from(telegramDeliveries)
        .innerJoin(notifications, eq(notifications.id, telegramDeliveries.notificationId)).innerJoin(telegramLinks, eq(telegramLinks.userId, notifications.userId)).innerJoin(users, eq(users.id, notifications.userId))
        .where(and(isNull(telegramDeliveries.sentAt), isNull(telegramDeliveries.failedAt), lte(telegramDeliveries.nextAttemptAt, new Date()))).orderBy(telegramDeliveries.nextAttemptAt).limit(20);
      for (const item of batch) {
        if (!item.userActive) {
          await db.delete(telegramAttachmentDeliveries).where(eq(telegramAttachmentDeliveries.notificationId, item.delivery.notificationId));
          await db.delete(telegramDeliveries).where(eq(telegramDeliveries.notificationId, item.delivery.notificationId));
          continue;
        }
        try {
          await telegramRequest("sendMessage", { chat_id: item.chatId, text: telegramMessage(item.notification.type, item.notification.payload), ...(item.notification.projectId && configuredPublicOrigin ? { reply_markup: { inline_keyboard: [[{ text: "Відкрити об’єкт", web_app: { url: `${configuredPublicOrigin}/projects?project=${item.notification.projectId}` } }]] } } : {}) });
          await db.update(telegramDeliveries).set({ sentAt: new Date(), lastError: null }).where(eq(telegramDeliveries.notificationId, item.delivery.notificationId));
        } catch (error) {
          const attempts = item.delivery.attempts + 1;
          const errorMessage = (error instanceof Error ? error.message : "unknown").slice(0, 500);
          const permanent = telegramDeliveryIsTerminal(attempts, error instanceof TelegramApiError ? error.status : undefined, errorMessage);
          const delay = Math.min(24 * 60 * 60_000, 30_000 * 2 ** Math.min(attempts - 1, 11));
          await db.update(telegramDeliveries).set({ attempts, nextAttemptAt: new Date(Date.now() + delay), failedAt: permanent ? new Date() : null, lastError: errorMessage }).where(eq(telegramDeliveries.notificationId, item.delivery.notificationId));
          if (permanent) await db.delete(telegramAttachmentDeliveries).where(eq(telegramAttachmentDeliveries.notificationId, item.delivery.notificationId));
          app.log.error({ notificationId: item.delivery.notificationId, attempts, permanent }, "Не вдалося доставити сповіщення Telegram");
        }
      }
      const attachmentBatch = await db.select({ delivery: telegramAttachmentDeliveries, attachment: attachments, notification: notifications, chatId: telegramLinks.chatId, userActive: users.active }).from(telegramAttachmentDeliveries)
        .innerJoin(telegramDeliveries, and(eq(telegramDeliveries.notificationId, telegramAttachmentDeliveries.notificationId), isNotNull(telegramDeliveries.sentAt)))
        .innerJoin(notifications, eq(notifications.id, telegramAttachmentDeliveries.notificationId)).innerJoin(attachments, eq(attachments.id, telegramAttachmentDeliveries.attachmentId))
        .innerJoin(telegramLinks, eq(telegramLinks.userId, notifications.userId)).innerJoin(users, eq(users.id, notifications.userId))
        .where(and(isNull(telegramAttachmentDeliveries.sentAt), isNull(telegramAttachmentDeliveries.failedAt), isNull(attachments.deletedAt), lte(telegramAttachmentDeliveries.nextAttemptAt, new Date())))
        .orderBy(telegramAttachmentDeliveries.nextAttemptAt, notifications.userId, notifications.projectId, attachments.createdAt).limit(50);
      const groupedAttachments = new Map<string, typeof attachmentBatch>();
      for (const item of attachmentBatch) {
        const key = `${item.notification.userId}:${item.notification.projectId ?? "system"}`;
        groupedAttachments.set(key, [...(groupedAttachments.get(key) ?? []), item]);
      }
      for (const rows of groupedAttachments.values()) {
        if (!rows[0].userActive) {
          for (const item of rows) await db.delete(telegramAttachmentDeliveries).where(and(eq(telegramAttachmentDeliveries.notificationId, item.delivery.notificationId), eq(telegramAttachmentDeliveries.attachmentId, item.delivery.attachmentId)));
          continue;
        }
        const groups: (typeof rows)[] = [];
        let current: typeof rows = [], currentSize = 0;
        for (const item of rows) {
          if (current.length && (current.length === 10 || currentSize + item.attachment.size > 50 * 1024 * 1024)) {
            groups.push(current);
            current = [];
            currentSize = 0;
          }
          current.push(item);
          currentSize += item.attachment.size;
        }
        if (current.length) groups.push(current);
        for (const group of groups) {
        try {
          await telegramFileRequest(group[0].chatId, group.map((item) => item.attachment), group[0].notification.payload?.projectName || "Об’єкт");
          for (const item of group) await db.update(telegramAttachmentDeliveries).set({ sentAt: new Date(), lastError: null }).where(and(eq(telegramAttachmentDeliveries.notificationId, item.delivery.notificationId), eq(telegramAttachmentDeliveries.attachmentId, item.delivery.attachmentId)));
        } catch (error) {
          const errorMessage = (error instanceof Error ? error.message : "unknown").slice(0, 500);
          for (const item of group) {
            const attempts = item.delivery.attempts + 1;
            const permanent = telegramDeliveryIsTerminal(attempts, error instanceof TelegramApiError ? error.status : undefined, errorMessage);
            const delay = Math.min(24 * 60 * 60_000, 30_000 * 2 ** Math.min(attempts - 1, 11));
            await db.update(telegramAttachmentDeliveries).set({ attempts, nextAttemptAt: new Date(Date.now() + delay), failedAt: permanent ? new Date() : null, lastError: errorMessage }).where(and(eq(telegramAttachmentDeliveries.notificationId, item.delivery.notificationId), eq(telegramAttachmentDeliveries.attachmentId, item.delivery.attachmentId)));
            app.log.error({ notificationId: item.delivery.notificationId, attachmentId: item.delivery.attachmentId, attempts, permanent }, "Не вдалося доставити вкладення Telegram");
          }
        }
        }
      }
    } finally {
      if (acquired) await lockClient.query("select pg_advisory_unlock(hashtext('gis_telegram_delivery'))");
      lockClient.release();
    }
  })().catch(() => app.log.error("Не вдалося обробити чергу Telegram")).finally(() => { telegramDeliveryTask = undefined; });
  return telegramDeliveryTask;
}

let cleanupTask: Promise<void> | undefined;
function scheduleCleanup() {
  if (cleanupTask) return cleanupTask;
  cleanupTask = (async () => {
    await mkdir(pendingDir, { recursive: true, mode: 0o700 });
    for (const name of await readdir(pendingDir)) {
      if (!/^[a-f0-9-]{36}\.part$/.test(name)) continue;
      const path = resolve(pendingDir, name);
      if (Date.now() - (await stat(path)).mtimeMs > 24 * 60 * 60_000) await rm(path, { force: true });
    }
    let after: string | undefined;
    for (;;) {
      const batch = await db.select({ id: attachments.id, key: attachments.storageKey }).from(attachments)
        .where(and(isNotNull(attachments.deletedAt), isNull(attachments.storageDeletedAt), after ? gt(attachments.id, after) : undefined))
        .orderBy(attachments.id).limit(100);
      if (!batch.length) break;
      for (const item of batch) {
        try {
          await deleteStoredAttachment(item.key);
          await db.update(attachments).set({ storageDeletedAt: new Date() }).where(eq(attachments.id, item.id));
        } catch {
          app.log.error({ attachmentId: item.id }, "Не вдалося видалити файл зі сховища; буде повторна спроба");
        }
      }
      after = batch[batch.length - 1].id;
    }
    const deletionJobs = await db.select().from(storageDeletionJobs).where(lte(storageDeletionJobs.nextAttemptAt, new Date())).orderBy(storageDeletionJobs.nextAttemptAt).limit(100);
    for (const job of deletionJobs) {
      try {
        await deleteStoredAttachment(job.storageKey);
        await db.delete(storageDeletionJobs).where(eq(storageDeletionJobs.storageKey, job.storageKey));
      } catch (error) {
        const attempts = job.attempts + 1;
        const delay = Math.min(24 * 60 * 60_000, 30_000 * 2 ** Math.min(attempts - 1, 11));
        await db.update(storageDeletionJobs).set({ attempts, nextAttemptAt: new Date(Date.now() + delay), lastError: (error instanceof Error ? error.message : "unknown").slice(0, 500) }).where(eq(storageDeletionJobs.storageKey, job.storageKey));
        app.log.error({ storageKey: job.storageKey, attempts }, "Не вдалося остаточно видалити архівний файл; буде повторна спроба");
      }
    }
  })().catch(() => { app.log.error("Не вдалося виконати очищення сховища; буде повторна спроба"); }).finally(() => { cleanupTask = undefined; });
  return cleanupTask;
}
const cleanupTimer = setInterval(() => {
  void scheduleCleanup();
  void pool.query("delete from login_attempts where started_at < now() - interval '1 day'").catch(() => app.log.error("Не вдалося очистити обмеження входу"));
  void pool.query("delete from sessions where created_at <= now() - interval '365 days'").catch(() => app.log.error("Не вдалося очистити прострочені сесії"));
  void pool.query("delete from telegram_link_tokens where expires_at < now() - interval '1 day' or used_at < now() - interval '1 day'").catch(() => app.log.error("Не вдалося очистити токени Telegram"));
  void pool.query("delete from browser_auth_tokens where expires_at < now() - interval '1 day' or used_at < now() - interval '1 day'").catch(() => app.log.error("Не вдалося очистити одноразові посилання браузера"));
  void pool.query("delete from google_oauth_states where expires_at < now() - interval '1 day' or used_at < now() - interval '1 day'").catch(() => app.log.error("Не вдалося очистити стани Google OAuth"));
}, 60_000);
const attachmentProcessingTimer = setInterval(() => { void scheduleAttachmentProcessing(); }, 5 * 60_000);
const telegramTimer = setInterval(() => { void deliverTelegramNotifications(); }, 5_000);
const googleImportTimer = setInterval(scheduleGoogleImports, 5_000);
app.addHook("onClose", async () => { googleImportsStopping = true; for (const controller of googleImportControllers.values()) controller.abort(); clearInterval(cleanupTimer); clearInterval(attachmentProcessingTimer); clearInterval(telegramTimer); clearInterval(googleImportTimer); await googleImportTask; await cleanupTask; await attachmentProcessingTask; await telegramDeliveryTask; storage?.destroy(); await pool.end(); });
void scheduleCleanup();
void scheduleAttachmentProcessing();
void deliverTelegramNotifications();
async function shutdown(signal: string) {
  app.log.info({ signal }, "Зупинка сервера");
  try {
    await app.close();
    app.log.info("Сервер зупинено");
  } catch {
    app.log.error("Не вдалося коректно зупинити сервер");
    process.exitCode = 1;
  } finally {
    const logger = app.log as typeof app.log & { flush: (callback: (error?: Error) => void) => void };
    await new Promise<void>((done) => logger.flush((error) => {
      if (error) { process.stderr.write("Не вдалося записати журнал сервера.\n"); process.exitCode = 1; }
      done();
    }));
  }
}
process.once("SIGINT", () => { void shutdown("SIGINT"); });
process.once("SIGTERM", () => { void shutdown("SIGTERM"); });
let startupStage: "database" | "schema" | "server" = "database";
try {
  await pool.query("select 1");
  startupStage = "schema";
  await pool.query("select key_code from users limit 0");
  await pool.query("select subject_user_id from notifications limit 0");
  await pool.query("select payload from notifications limit 0");
  await pool.query("select storage_deleted_at from attachments limit 0");
  await pool.query("select confidential_access from users limit 0");
  await pool.query("select project_id, cost, comment from project_confidential limit 0");
  await pool.query("select storage_key from confidential_attachments limit 0");
  await pool.query("select count from login_attempts limit 0");
  await pool.query("select telegram_user_id from telegram_links limit 0");
  await pool.query("select notification_id from telegram_attachment_deliveries limit 0");
  await pool.query("select storage_key from storage_deletion_jobs limit 0");
  await pool.query("select token_hash from browser_auth_tokens limit 0");
  await pool.query("select user_id from google_drive_accounts limit 0");
  await pool.query("select state_hash from google_oauth_states limit 0");
  await pool.query("select id from google_drive_imports limit 0");
  startupStage = "server";
  await app.listen({ host: process.env.HOST || "127.0.0.1", port: Number(process.env.PORT || 3000) });
  const staleImports = await db.update(googleDriveImports).set({ status: "FAILED", error: "Імпорт перервано перезапуском сервера. Спробуйте ще раз.", updatedAt: new Date() }).where(eq(googleDriveImports.status, "RUNNING")).returning({ id: googleDriveImports.id });
  for (const item of staleImports) await rm(resolve(pendingDir, `${item.id}.part`), { force: true }).catch(() => undefined);
  scheduleGoogleImports();
  if (telegramToken && telegramWebhookUrl && telegramWebhookSecret) {
    try {
      await telegramRequest("setWebhook", { url: telegramWebhookUrl, secret_token: telegramWebhookSecret, allowed_updates: ["message"] });
      if (configuredPublicOrigin) await telegramRequest("setChatMenuButton", { menu_button: { type: "web_app", text: "Відкрити GIS", web_app: { url: configuredPublicOrigin } } });
    }
    catch (error) { app.log.error({ error: error instanceof Error ? error.message : "unknown" }, "Не вдалося налаштувати Telegram webhook"); }
  } else if (telegramToken || telegramUsername || telegramWebhookUrl || telegramWebhookSecret) {
    app.log.warn("Налаштування Telegram заповнені не повністю");
  }
  app.log.info("Сервер запущено");
} catch (error) {
  const rawCode = (error as { code?: unknown }).code;
  const errorCode = typeof rawCode === "string" && /^[A-Z0-9_]{1,50}$/.test(rawCode) ? rawCode : undefined;
  app.log.fatal({ startupStage, errorCode }, "Не вдалося запустити сервер");
  const message = startupStage === "database" ? "Не вдалося підключитися до PostgreSQL. Перевірте DATABASE_URL і доступність бази." : startupStage === "schema" ? (errorCode === "42P01" || errorCode === "42703" ? "База не підготовлена. Виконайте npm run db:migrate." : "Не вдалося перевірити схему бази. Перевірте доступ до неї та журнал API.") : "Не вдалося запустити API. Перевірте доступність порту.";
  process.stderr.write(`${message}\n`);
  await shutdown("startup-error");
  process.exitCode = 1;
}

}
