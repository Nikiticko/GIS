export function canUseNativeDownload() {
  const telegram = window.Telegram?.WebApp;
  return Boolean(telegram?.initData && telegram.downloadFile);
}

export function downloadFile(url: string, fileName: string) {
  const absoluteUrl = new URL(url, window.location.origin).href;
  const telegram = window.Telegram?.WebApp;
  if (canUseNativeDownload() && telegram?.downloadFile) {
    telegram.downloadFile({ url: absoluteUrl, file_name: fileName });
    return;
  }
  const link = document.createElement("a");
  link.href = absoluteUrl;
  link.download = fileName;
  link.target = "_blank";
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
}
