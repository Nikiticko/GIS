import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";
import { decryptGoogleSecret, encryptGoogleSecret, googleAuthorizationUrl, googleExport, supportedGoogleFile } from "../server/google-drive.ts";

test("Google secrets are encrypted with authenticated encryption", () => {
  const key = randomBytes(32);
  const ciphertext = encryptGoogleSecret("refresh-token", key);
  assert.notEqual(ciphertext, "refresh-token");
  assert.equal(decryptGoogleSecret(ciphertext, key), "refresh-token");
  assert.throws(() => decryptGoogleSecret(ciphertext, randomBytes(32)));
});

test("Google authorization uses read-only Drive scope and PKCE", () => {
  const verifier = "test-verifier", state = "one-time-state";
  const url = new URL(googleAuthorizationUrl({ clientId: "client", clientSecret: "secret", redirectUri: "http://localhost:3000/api/google/oauth/callback", key: randomBytes(32) }, state, verifier));
  assert.equal(url.origin, "https://accounts.google.com");
  assert.equal(url.searchParams.get("scope"), "https://www.googleapis.com/auth/drive.readonly");
  assert.equal(url.searchParams.get("access_type"), "offline");
  assert.equal(url.searchParams.get("state"), state);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("code_challenge"), createHash("sha256").update(verifier).digest("base64url"));
  assert.equal(url.searchParams.has("client_secret"), false);
});

test("Google native files export to supported Office formats", () => {
  assert.deepEqual(googleExport({ name: "Звіт", mimeType: "application/vnd.google-apps.document" }), { name: "Звіт.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", exportMimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
  assert.equal(googleExport({ name: "Таблиця", mimeType: "application/vnd.google-apps.spreadsheet" }).name, "Таблиця.xlsx");
  assert.equal(googleExport({ name: "Слайди", mimeType: "application/vnd.google-apps.presentation" }).name, "Слайди.pptx");
  assert.equal(supportedGoogleFile("application/vnd.google-apps.folder"), false);
  assert.equal(supportedGoogleFile("application/vnd.google-apps.form"), false);
  assert.equal(supportedGoogleFile("application/pdf"), true);
});
