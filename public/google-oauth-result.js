try {
  window.history.replaceState(null, "", "/api/google/oauth/callback");
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel("gis-google-drive");
    channel.postMessage("refresh");
    channel.close();
  }
  if (document.body.dataset.success === "1" && document.body.dataset.telegram === "0") {
    window.close();
    window.setTimeout(() => window.location.replace(document.getElementById("return").href), 100);
  }
} catch { /* The return link remains available. */ }
