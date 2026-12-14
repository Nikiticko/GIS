import assert from "node:assert/strict";
import test from "node:test";
import { api } from "../src/lib/api.ts";

test("Google Drive import sends only the file fields accepted by the API", async () => {
  const originalFetch = globalThis.fetch;
  let sent;
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "/api/google/imports");
    sent = JSON.parse(options.body);
    return new Response(JSON.stringify({ jobs: [] }), { status: 202, headers: { "Content-Type": "application/json" } });
  };
  try {
    await api.googleImport("00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002", false, [
      { id: "drive-file", name: "Звіт.docx", mimeType: "application/vnd.google-apps.document", size: null, canDownload: true, supported: true, hasThumbnail: false },
    ]);
    assert.deepEqual(sent.files, [{ id: "drive-file", name: "Звіт.docx" }]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
