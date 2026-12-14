declare global {
  interface Window {
    Telegram?: { WebApp: { initData: string; platform?: string; ready: () => void; expand: () => void; openLink?: (url: string, options?: { try_instant_view?: boolean }) => void; downloadFile?: (params: { url: string; file_name: string }, callback?: (accepted: boolean) => void) => void; BackButton?: { show: () => void; hide: () => void; onClick: (callback: () => void) => void; offClick: (callback: () => void) => void } } };
  }
}

const telegramParameters = /(?:[?#&])tgWebApp(?:Data|Version|Platform|ThemeParams)=/;

export const telegramSdkReady: Promise<void> = telegramParameters.test(window.location.href)
  ? new Promise((resolve) => {
      const script = document.createElement("script");
      script.src = "https://telegram.org/js/telegram-web-app.js?64";
      script.onload = () => resolve();
      script.onerror = () => resolve();
      document.head.append(script);
    })
  : Promise.resolve();
