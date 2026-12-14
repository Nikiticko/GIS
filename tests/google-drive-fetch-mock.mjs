const realFetch = globalThis.fetch;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
let flakyAttempts = 0;

globalThis.fetch = async (input, options = {}) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.origin === "https://oauth2.googleapis.com" && url.pathname === "/token") {
    const body = new URLSearchParams(options.body);
    if (body.get("grant_type") === "refresh_token" && body.get("refresh_token") === "revoked") return json({ error: "invalid_grant" }, 400);
    if (body.get("code") === "switch") return json({ access_token: "test-access-token-switch", refresh_token: "test-refresh-token-switch", expires_in: 3600, scope: "https://www.googleapis.com/auth/drive.readonly" });
    return json({ access_token: "test-access-token", refresh_token: "test-refresh-token", expires_in: 3600, scope: "https://www.googleapis.com/auth/drive.readonly" });
  }
  if (url.origin === "https://oauth2.googleapis.com" && url.pathname === "/revoke") return new Response("", { status: 200 });
  if (url.origin === "https://www.googleapis.com" && url.pathname === "/drive/v3/about") return json({ user: { emailAddress: options.headers?.Authorization === "Bearer test-access-token-switch" ? "two@example.com" : "one@example.com" } });
  if (url.origin === "https://www.googleapis.com" && options.headers?.Authorization === "Bearer test-access-token-revoked") return json({ error: "Unauthorized" }, 401);
  if (url.origin === "https://lh3.googleusercontent.com") {
    if (options.headers?.Authorization !== "Bearer test-access-token") return json({ error: "Unauthorized" }, 401);
    return new Response("thumbnail", { status: 200, headers: { "Content-Type": "image/jpeg" } });
  }
  if (url.origin === "https://www.googleapis.com" && url.pathname === "/drive/v3/files") return json({ files: [
    { id: "file-small", name: "plan.txt", mimeType: "text/plain", size: "4", thumbnailLink: "https://lh3.googleusercontent.com/test-thumbnail", capabilities: { canDownload: true } },
    { id: "file-large", name: "large.bin", mimeType: "application/octet-stream", size: String(8 * 1024 * 1024), capabilities: { canDownload: true } },
    { id: "file-doc", name: "Звіт", mimeType: "application/vnd.google-apps.document", capabilities: { canDownload: true } },
  ] });
  if (url.origin === "https://www.googleapis.com" && url.pathname.startsWith("/drive/v3/files/")) {
    const id = decodeURIComponent(url.pathname.split("/")[4]);
    if (url.pathname.endsWith("/export")) return new Response("docx-content", { status: 200, headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document" } });
    if (url.searchParams.has("fields")) {
      if (url.searchParams.get("fields")?.includes("thumbnailLink")) return json({ id, thumbnailLink: id === "file-small" ? "https://lh3.googleusercontent.com/test-thumbnail" : id === "file-evil" ? "https://evil.example/thumbnail" : undefined, trashed: false });
      const file = id === "file-doc" ? { name: "Звіт", mimeType: "application/vnd.google-apps.document" } : id === "file-large" ? { name: "large.bin", mimeType: "application/octet-stream", size: String(8 * 1024 * 1024) } : id === "file-slow" ? { name: "slow.bin", mimeType: "application/octet-stream", size: String(32 * 1024 * 1024) } : id === "file-flaky" ? { name: "flaky.txt", mimeType: "text/plain", size: "5" } : { name: "plan.txt", mimeType: "text/plain", size: "4" };
      return json({ id, ...file, capabilities: { canDownload: true }, trashed: false });
    }
    if (url.searchParams.get("alt") === "media") {
      if (id === "file-small") return new Response("plan", { status: 200 });
      if (id === "file-flaky") {
        flakyAttempts += 1;
        if (flakyAttempts === 1) throw new Error("Temporary network failure");
        return new Response("retry", { status: 200 });
      }
      if (id === "file-slow") {
        let sent = 0;
        return new Response(new ReadableStream({ async pull(controller) {
          await new Promise((resolve) => setTimeout(resolve, 20));
          if (sent >= 32 * 1024 * 1024) { controller.close(); return; }
          controller.enqueue(new Uint8Array(256 * 1024));
          sent += 256 * 1024;
        } }), { status: 200 });
      }
      if (id === "file-large") {
        let sent = 0;
        return new Response(new ReadableStream({ pull(controller) {
          if (sent >= 8 * 1024 * 1024) { controller.close(); return; }
          controller.enqueue(new Uint8Array(256 * 1024));
          sent += 256 * 1024;
        } }), { status: 200 });
      }
    }
  }
  return realFetch(input, options);
};
