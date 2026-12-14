import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const scope = "https://www.googleapis.com/auth/drive.readonly";
const exportTypes: Record<string, { mimeType: string; extension: string }> = {
  "application/vnd.google-apps.document": { mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", extension: ".docx" },
  "application/vnd.google-apps.spreadsheet": { mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", extension: ".xlsx" },
  "application/vnd.google-apps.presentation": { mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", extension: ".pptx" },
};

export class GoogleAccessError extends Error {
  constructor(readonly reconnect = false, message = "Не вдалося отримати доступ до Google Drive.") { super(message); }
}

export function googleConfig() {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const redirectUri = process.env.GOOGLE_REDIRECT_URI;
  const rawKey = process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
  if (!clientId || !clientSecret || !redirectUri || !rawKey) return undefined;
  const key = Buffer.from(rawKey, "base64");
  if (key.length !== 32 || key.toString("base64") !== rawKey) throw new Error("GOOGLE_TOKEN_ENCRYPTION_KEY має бути ключем із 32 байтів у base64.");
  const uri = new URL(redirectUri);
  if ((uri.protocol !== "https:" && !(["localhost", "127.0.0.1"].includes(uri.hostname) && uri.protocol === "http:")) || uri.pathname !== "/api/google/oauth/callback" || uri.search || uri.hash) throw new Error("Некоректний GOOGLE_REDIRECT_URI.");
  return { clientId, clientSecret, redirectUri, key };
}

type GoogleConfig = NonNullable<ReturnType<typeof googleConfig>>;

export function encryptGoogleSecret(value: string, key: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64url");
}

export function decryptGoogleSecret(value: string, key: Buffer) {
  const data = Buffer.from(value, "base64url");
  if (data.length < 29) throw new Error("Некоректні зашифровані дані Google.");
  const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
  decipher.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8");
}

export function googleAuthorizationUrl(config: GoogleConfig, state: string, verifier: string) {
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", scope);
  url.searchParams.set("state", state);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "select_account consent");
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("code_challenge", createHash("sha256").update(verifier).digest("base64url"));
  return url.toString();
}

type TokenResponse = { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string };

async function tokenRequest(config: GoogleConfig, params: Record<string, string>): Promise<TokenResponse> {
  let response: Response;
  try {
    response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, ...params }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch { throw new GoogleAccessError(false, "Не вдалося з’єднатися з Google."); }
  const body = await response.json() as TokenResponse;
  if (!response.ok || !body.access_token) throw new GoogleAccessError(body.error === "invalid_grant", "Google відхилив авторизацію. Підключіть акаунт повторно.");
  return body;
}

export function exchangeGoogleCode(config: GoogleConfig, code: string, verifier: string) {
  return tokenRequest(config, { code, code_verifier: verifier, redirect_uri: config.redirectUri, grant_type: "authorization_code" });
}

export function refreshGoogleToken(config: GoogleConfig, refreshToken: string) {
  return tokenRequest(config, { refresh_token: refreshToken, grant_type: "refresh_token" });
}

export async function revokeGoogleToken(token: string) {
  const response = await fetch("https://oauth2.googleapis.com/revoke", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token }), signal: AbortSignal.timeout(20_000) });
  if (!response.ok && response.status !== 400) throw new GoogleAccessError(false, "Не вдалося відкликати дозвіл Google. Спробуйте ще раз.");
}

export async function googleDriveFetch(token: string, path: string, signal?: AbortSignal) {
  let response: Response;
  try { response = await fetch(`https://www.googleapis.com/drive/v3/${path}`, { headers: { Authorization: `Bearer ${token}` }, signal: signal ?? AbortSignal.timeout(30_000) }); }
  catch { throw new GoogleAccessError(false, "Не вдалося з’єднатися з Google Drive."); }
  if (response.status === 401) throw new GoogleAccessError(true, "Доступ до Google Drive втрачено. Підключіть акаунт повторно.");
  if (!response.ok) throw new GoogleAccessError(false, response.status === 403 ? "Google Drive заборонив доступ до файла." : "Помилка запиту до Google Drive.");
  return response;
}

export function googleExport(file: { name: string; mimeType: string }) {
  const format = exportTypes[file.mimeType];
  if (!format) return { name: file.name, mimeType: file.mimeType, exportMimeType: null };
  return { name: file.name.endsWith(format.extension) ? file.name : file.name + format.extension, mimeType: format.mimeType, exportMimeType: format.mimeType };
}

export function supportedGoogleFile(mimeType: string) {
  return mimeType !== "application/vnd.google-apps.folder" && (!mimeType.startsWith("application/vnd.google-apps.") || Boolean(exportTypes[mimeType]));
}
