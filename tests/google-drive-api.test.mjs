import assert from "node:assert/strict";
import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import pg from "pg";
import { encryptGoogleSecret } from "../server/google-drive.ts";

const databaseUrl = process.env.TEST_DATABASE_URL;

test("Google Drive endpoints bind OAuth to the GIS user and reject unauthorized imports", { skip: !databaseUrl }, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  const attachmentsDir = await mkdtemp(join(tmpdir(), "gis-google-attachments-"));
  const token1 = randomBytes(32).toString("hex"), token2 = randomBytes(32).toString("hex");
  const code1 = String(randomInt(100000, 999999)), code2 = String(randomInt(100000, 999999));
  const sessionId = (token) => `sha256:${createHash("sha256").update(token).digest("hex")}`;
  const [user1, user2] = await Promise.all([
    pool.query("insert into users (name, role, key_code) values ('Тестовий менеджер 1', 'MANAGER', $1) returning id", [code1]),
    pool.query("insert into users (name, role, key_code) values ('Тестовий менеджер 2', 'MANAGER', $1) returning id", [code2]),
  ]);
  await pool.query("insert into sessions (id, user_id) values ($1, $2), ($3, $4)", [sessionId(token1), user1.rows[0].id, sessionId(token2), user2.rows[0].id]);
  const [workType] = await pool.query("insert into work_types (name) values ('Монтаж') returning id").then((result) => result.rows);
  const [project] = await pool.query("insert into production_projects (name, manager_id, creator_id, work_type_id, address) values ('Тестовий об’єкт', $1, $1, $2, 'Київ') returning id", [user1.rows[0].id, workType.id]).then((result) => result.rows);
  const spawnApi = () => spawn(process.execPath, ["--import", "./tests/google-drive-fetch-mock.mjs", "--import", "tsx", "server/index.ts"], {
    cwd: process.cwd(), stdio: "ignore", env: { ...process.env, DATABASE_URL: databaseUrl, HOST: "127.0.0.1", PORT: String(port), LOG_FILE: join(attachmentsDir, "api.log"), ATTACHMENTS_DIR: attachmentsDir, GOOGLE_CLIENT_ID: "test-client", GOOGLE_CLIENT_SECRET: "test-secret", GOOGLE_REDIRECT_URI: `http://127.0.0.1:${port}/api/google/oauth/callback`, GOOGLE_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"), TELEGRAM_BOT_TOKEN: "", TELEGRAM_BOT_USERNAME: "", TELEGRAM_WEBHOOK_URL: "", TELEGRAM_WEBHOOK_SECRET: "" },
  });
  let child = spawnApi();
  const origin = `http://127.0.0.1:${port}`;
  const call = (path, token, options = {}) => fetch(`${origin}${path}`, { ...options, headers: { Cookie: `gis_session=${token}`, ...(options.body ? { "Content-Type": "application/json" } : {}), ...options.headers } });
  const waitReady = async () => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (child.exitCode !== null) throw new Error("API failed to start");
      try { if ((await fetch(`${origin}/api/health`)).ok) return; } catch { /* starting */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("API did not become ready");
  };
  try {
    await waitReady();
    const status = await call("/api/google/status", token1);
    assert.equal(status.status, 200);
    assert.deepEqual(await status.json(), { configured: true, connected: false, email: null, reconnectRequired: false });
    const start = await call("/api/google/oauth/start", token1, { method: "POST", body: JSON.stringify({ returnPath: "/profile", telegram: false }) });
    assert.equal(start.status, 200);
    const authUrl = new URL((await start.json()).url);
    assert.equal(authUrl.searchParams.get("scope"), "https://www.googleapis.com/auth/drive.readonly");
    assert.ok(authUrl.searchParams.get("state"));
    const [state] = await pool.query("select user_id, used_at from google_oauth_states where state_hash = $1", [createHash("sha256").update(authUrl.searchParams.get("state")).digest("hex")]).then((result) => result.rows);
    assert.equal(state.user_id, user1.rows[0].id);
    assert.equal(state.used_at, null);
    const deniedOAuth = await fetch(`${origin}/api/google/oauth/callback?state=${authUrl.searchParams.get("state")}&error=access_denied`);
    assert.equal(deniedOAuth.status, 400);
    assert.equal((await pool.query("select used_at from google_oauth_states where state_hash = $1", [createHash("sha256").update(authUrl.searchParams.get("state")).digest("hex")])).rows[0].used_at instanceof Date, true);
    const replay = await fetch(`${origin}/api/google/oauth/callback?state=${authUrl.searchParams.get("state")}&error=access_denied`);
    assert.equal(replay.status, 400);
    const badPath = await call("/api/google/oauth/start", token1, { method: "POST", body: JSON.stringify({ returnPath: "//evil.example", telegram: false }) });
    assert.equal(badPath.status, 400);
    const files = await call("/api/google/files", token2);
    assert.equal(files.status, 401);
    assert.equal((await call("/api/google/files/file-small/thumbnail", token2)).status, 401);
    const requestId = randomUUID();
    const importBody = { projectId: project.id, requestId, confidential: false, files: [{ id: "file", name: "file.txt" }] };
    const denied = await call("/api/google/imports", token2, { method: "POST", body: JSON.stringify(importBody) });
    assert.equal(denied.status, 403);
    const noAccount = await call("/api/google/imports", token1, { method: "POST", body: JSON.stringify(importBody) });
    assert.equal(noAccount.status, 409);
    const connect = await call("/api/google/oauth/start", token1, { method: "POST", body: JSON.stringify({ returnPath: "/profile", telegram: false }) });
    const connectState = new URL((await connect.json()).url).searchParams.get("state");
    const callback = await fetch(`${origin}/api/google/oauth/callback?state=${connectState}&code=normal`);
    assert.equal(callback.status, 200);
    const ownStatus = await call("/api/google/status", token1);
    assert.equal((await ownStatus.json()).email, "one@example.com");
    const otherStatus = await call("/api/google/status", token2);
    assert.equal((await otherStatus.json()).email, null);
    const listing = await call("/api/google/files?section=mine", token1);
    assert.equal(listing.status, 200);
    const listed = (await listing.json()).files;
    assert.equal(listed.length, 3);
    assert.equal(listed.find((file) => file.id === "file-small").hasThumbnail, true);
    assert.equal("thumbnailLink" in listed[0], false);
    const thumbnail = await call("/api/google/files/file-small/thumbnail", token1);
    assert.equal(thumbnail.status, 200);
    assert.equal(thumbnail.headers.get("content-type"), "image/jpeg");
    assert.equal(await thumbnail.text(), "thumbnail");
    assert.equal(thumbnail.headers.get("cache-control"), "no-store");
    assert.equal((await call("/api/google/files/file-evil/thumbnail", token1)).status, 502);
    assert.equal((await call("/api/google/files/file-doc/thumbnail", token1)).status, 404);
    const batch = { projectId: project.id, requestId, confidential: false, files: [{ id: "file-small", name: "plan.txt" }, { id: "file-large", name: "large.bin" }, { id: "file-doc", name: "Звіт" }] };
    const created = await call("/api/google/imports", token1, { method: "POST", body: JSON.stringify(batch) });
    assert.equal(created.status, 202);
    const createdIds = (await created.json()).jobs.map((job) => job.id).sort();
    let jobs;
    for (let attempt = 0; attempt < 200; attempt++) {
      jobs = await (await call(`/api/google/imports?projectId=${project.id}`, token1)).json();
      if (createdIds.every((id) => jobs.some((job) => job.id === id && ["DONE", "FAILED"].includes(job.status)))) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(createdIds.every((id) => jobs.some((job) => job.id === id && job.status === "DONE")), true, JSON.stringify(jobs));
    const saved = (await pool.query("select id, name, storage_key, size from attachments where project_id = $1 and deleted_at is null", [project.id])).rows;
    assert.equal(saved.length, 3);
    assert.equal((await readFile(join(attachmentsDir, project.id, saved.find((item) => item.name === "plan.txt").storage_key.split("/")[2]))).toString(), "plan");
    assert.equal(saved.find((item) => item.name === "large.bin").size, "8388608");
    assert.equal(saved.find((item) => item.name === "Звіт.docx").size, "12");
    const regularDownload = await call(`/api/projects/${project.id}/attachments/${saved.find((item) => item.name === "plan.txt").id}`, token1);
    assert.equal(regularDownload.status, 200);
    assert.equal(await regularDownload.text(), "plan");
    const repeated = await call("/api/google/imports", token1, { method: "POST", body: JSON.stringify(batch) });
    assert.equal(repeated.status, 202);
    assert.deepEqual((await repeated.json()).jobs.map((job) => job.id).sort(), createdIds);
    assert.equal((await pool.query("select count(*)::int as count from attachments where project_id = $1 and deleted_at is null", [project.id])).rows[0].count, 3);
    const confidentialBatch = { projectId: project.id, requestId: randomUUID(), confidential: true, files: [{ id: "file-small", name: "plan.txt" }] };
    const confidentialCreated = await call("/api/google/imports", token1, { method: "POST", body: JSON.stringify(confidentialBatch) });
    assert.equal(confidentialCreated.status, 202);
    const privateId = (await confidentialCreated.json()).jobs[0].id;
    for (let attempt = 0; attempt < 100; attempt++) {
      const [job] = await pool.query("select status from google_drive_imports where id = $1", [privateId]).then((result) => result.rows);
      if (job?.status === "DONE") break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal((await pool.query("select count(*)::int as count from confidential_attachments where project_id = $1", [project.id])).rows[0].count, 1);
    const privateAttachmentId = (await pool.query("select id from confidential_attachments where project_id = $1", [project.id])).rows[0].id;
    assert.equal(await (await call(`/api/projects/${project.id}/confidential/attachments/${privateAttachmentId}`, token1)).text(), "plan");
    assert.equal((await call(`/api/projects/${project.id}/confidential/attachments/${privateAttachmentId}`, token2)).status, 403);
    await pool.query("update production_projects set creator_id = $1 where id = $2", [user2.rows[0].id, project.id]);
    const hiddenPrivateJobs = await (await call(`/api/google/imports?projectId=${project.id}`, token1)).json();
    assert.equal(hiddenPrivateJobs.some((job) => job.confidential), false);
    await pool.query("update production_projects set creator_id = $1 where id = $2", [user1.rows[0].id, project.id]);
    const flakyRequest = await call("/api/google/imports", token1, { method: "POST", body: JSON.stringify({ projectId: project.id, requestId: randomUUID(), confidential: false, files: [{ id: "file-flaky", name: "flaky.txt" }] }) });
    assert.equal(flakyRequest.status, 202);
    const flakyId = (await flakyRequest.json()).jobs[0].id;
    for (let attempt = 0; attempt < 100; attempt++) {
      const [job] = await pool.query("select status from google_drive_imports where id = $1", [flakyId]).then((result) => result.rows);
      if (job?.status === "FAILED") break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal((await pool.query("select status from google_drive_imports where id = $1", [flakyId])).rows[0].status, "FAILED");
    assert.equal((await call(`/api/google/imports/${flakyId}/retry`, token1, { method: "POST" })).status, 200);
    for (let attempt = 0; attempt < 100; attempt++) {
      const [job] = await pool.query("select status from google_drive_imports where id = $1", [flakyId]).then((result) => result.rows);
      if (job?.status === "DONE") break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal((await pool.query("select status from google_drive_imports where id = $1", [flakyId])).rows[0].status, "DONE");
    const slowRequest = await call("/api/google/imports", token1, { method: "POST", body: JSON.stringify({ projectId: project.id, requestId: randomUUID(), confidential: false, files: [{ id: "file-slow", name: "slow.bin" }] }) });
    assert.equal(slowRequest.status, 202);
    const slowId = (await slowRequest.json()).jobs[0].id;
    let observedProgress = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      const [job] = await pool.query("select status, bytes_loaded from google_drive_imports where id = $1", [slowId]).then((result) => result.rows);
      if (job?.status === "RUNNING" && Number(job.bytes_loaded) > 0) { observedProgress = true; break; }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(observedProgress, true);
    assert.equal((await call(`/api/google/imports/${slowId}/cancel`, token1, { method: "POST" })).status, 200);
    assert.equal((await pool.query("select status from google_drive_imports where id = $1", [slowId])).rows[0].status, "CANCELED");
    assert.equal((await pool.query("select count(*)::int as count from attachments where project_id = $1 and name = 'slow.bin'", [project.id])).rows[0].count, 0);
    const key = Buffer.alloc(32, 1);
    const switchingRequest = await call("/api/google/imports", token1, { method: "POST", body: JSON.stringify({ projectId: project.id, requestId: randomUUID(), confidential: false, files: [{ id: "file-slow", name: "slow.bin" }] }) });
    const switchingId = (await switchingRequest.json()).jobs[0].id;
    for (let attempt = 0; attempt < 100; attempt++) {
      const [job] = await pool.query("select status, bytes_loaded from google_drive_imports where id = $1", [switchingId]).then((result) => result.rows);
      if (job?.status === "RUNNING" && Number(job.bytes_loaded) > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await pool.query("update google_drive_accounts set refresh_token = $1 where user_id = $2", [encryptGoogleSecret("different-account", key), user1.rows[0].id]);
    for (let attempt = 0; attempt < 100; attempt++) {
      const [job] = await pool.query("select status from google_drive_imports where id = $1", [switchingId]).then((result) => result.rows);
      if (job?.status === "FAILED") break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal((await pool.query("select status from google_drive_imports where id = $1", [switchingId])).rows[0].status, "FAILED");
    assert.equal((await pool.query("select count(*)::int as count from attachments where project_id = $1 and name = 'slow.bin'", [project.id])).rows[0].count, 0);
    await pool.query("update google_drive_accounts set access_token = $1, access_expires_at = now() + interval '1 hour' where user_id = $2", [encryptGoogleSecret("test-access-token-revoked", key), user1.rows[0].id]);
    assert.equal((await call("/api/google/files", token1)).status, 401);
    assert.equal((await (await call("/api/google/status", token1)).json()).reconnectRequired, true);
    await pool.query("update google_drive_accounts set reconnect_required = false where user_id = $1", [user1.rows[0].id]);
    await pool.query("update google_drive_accounts set refresh_token = $1, access_expires_at = now() - interval '1 minute' where user_id = $2", [encryptGoogleSecret("revoked", key), user1.rows[0].id]);
    const revoked = await call("/api/google/files", token1);
    assert.equal(revoked.status, 401);
    assert.equal((await (await call("/api/google/status", token1)).json()).reconnectRequired, true);
    const switchStart = await call("/api/google/oauth/start", token1, { method: "POST", body: JSON.stringify({ returnPath: "/profile", telegram: false }) });
    const switchState = new URL((await switchStart.json()).url).searchParams.get("state");
    assert.equal((await fetch(`${origin}/api/google/oauth/callback?state=${switchState}&code=switch`)).status, 200);
    assert.equal((await (await call("/api/google/status", token1)).json()).email, "two@example.com");
    const interrupted = await call("/api/google/imports", token1, { method: "POST", body: JSON.stringify({ projectId: project.id, requestId: randomUUID(), confidential: false, files: [{ id: "file-slow", name: "slow.bin" }] }) });
    const interruptedId = (await interrupted.json()).jobs[0].id;
    for (let attempt = 0; attempt < 100; attempt++) {
      const [job] = await pool.query("select status, bytes_loaded from google_drive_imports where id = $1", [interruptedId]).then((result) => result.rows);
      if (job.status === "RUNNING" && Number(job.bytes_loaded) > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal((await pool.query("select status from google_drive_imports where id = $1", [interruptedId])).rows[0].status, "RUNNING");
    child.kill("SIGKILL");
    await new Promise((resolve) => child.once("exit", resolve));
    assert.equal((await pool.query("select status from google_drive_imports where id = $1", [interruptedId])).rows[0].status, "RUNNING");
    await writeFile(join(attachmentsDir, ".pending", `${interruptedId}.part`), "incomplete");
    const [waiting] = await pool.query("insert into google_drive_imports (user_id, project_id, request_id, file_id, confidential, name) values ($1, $2, $3, 'file-small', false, 'queued.txt') returning id", [user1.rows[0].id, project.id, randomUUID()]).then((result) => result.rows);
    child = spawnApi();
    await waitReady();
    for (let attempt = 0; attempt < 100; attempt++) {
      const [job] = await pool.query("select status from google_drive_imports where id = $1", [waiting.id]).then((result) => result.rows);
      if (job.status === "DONE") break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal((await pool.query("select status from google_drive_imports where id = $1", [waiting.id])).rows[0].status, "DONE");
    const [stale] = await pool.query("select status, error from google_drive_imports where id = $1", [interruptedId]).then((result) => result.rows);
    assert.equal(stale.status, "FAILED");
    assert.match(stale.error, /перезапуском/);
    await assert.rejects(readFile(join(attachmentsDir, ".pending", `${interruptedId}.part`)));
    const beforeRetry = (await pool.query("select count(*)::int as count from attachments where project_id = $1 and name = 'slow.bin'", [project.id])).rows[0].count;
    assert.equal(beforeRetry, 0);
    assert.equal((await call(`/api/google/imports/${interruptedId}/retry`, token1, { method: "POST" })).status, 200);
    assert.equal((await call(`/api/google/imports/${waiting.id}/retry`, token1, { method: "POST" })).status, 200);
    for (let attempt = 0; attempt < 200; attempt++) {
      const [job] = await pool.query("select status from google_drive_imports where id = $1", [interruptedId]).then((result) => result.rows);
      if (job.status === "DONE") break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal((await pool.query("select status from google_drive_imports where id = $1", [interruptedId])).rows[0].status, "DONE");
    assert.equal((await pool.query("select count(*)::int as count from attachments where project_id = $1 and name = 'slow.bin'", [project.id])).rows[0].count, 1);
    assert.equal((await pool.query("select count(*)::int as count from attachments where project_id = $1 and name = 'plan.txt'", [project.id])).rows[0].count, 2);
    assert.equal((await call("/api/google/account", token1, { method: "DELETE" })).status, 200);
    assert.equal((await (await call("/api/google/status", token1)).json()).connected, false);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await new Promise((resolve) => child.once("exit", resolve));
    }
    await pool.end();
    await rm(attachmentsDir, { recursive: true, force: true });
  }
});
