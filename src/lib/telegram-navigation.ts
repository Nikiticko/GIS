export interface TelegramBackButton {
  show(): void;
  hide(): void;
  onClick(callback: () => void): void;
  offClick(callback: () => void): void;
}

export interface TelegramWebAppNavigation {
  initData: string;
  platform?: string;
  BackButton?: TelegramBackButton;
}

export function isTelegramMobileWebApp(webApp: TelegramWebAppNavigation | undefined) {
  return Boolean(webApp?.initData && (webApp.platform === "ios" || webApp.platform === "android"));
}

export function isEdgeBackSwipe({ startX, startY, endX, endY, touchCount = 1, excluded = false }: {
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  touchCount?: number;
  excluded?: boolean;
}) {
  const horizontal = endX - startX;
  const vertical = Math.abs(endY - startY);
  return !excluded && touchCount === 1 && startX <= 25 && horizontal >= 80 && horizontal > vertical * 1.25;
}

export function installTelegramEdgeBack({ webApp, onBack, root = document }: {
  webApp: TelegramWebAppNavigation | undefined;
  onBack: () => void;
  root?: Document;
}) {
  if (!isTelegramMobileWebApp(webApp)) return () => undefined;
  let gesture: { x: number; y: number; excluded: boolean; touchCount: number } | null = null;
  let locked = false;
  const excludedTarget = (target: EventTarget | null) => target instanceof Element && Boolean(target.closest(".production-month-scroll, .production-calendar, [data-edge-swipe-ignore]"));
  const start = (event: TouchEvent) => {
    const touch = event.touches[0];
    gesture = touch ? { x: touch.clientX, y: touch.clientY, excluded: excludedTarget(event.target), touchCount: event.touches.length } : null;
  };
  const end = (event: TouchEvent) => {
    const touch = event.changedTouches[0];
    if (!gesture || !touch || locked || !isEdgeBackSwipe({ startX: gesture.x, startY: gesture.y, endX: touch.clientX, endY: touch.clientY, touchCount: gesture.touchCount, excluded: gesture.excluded })) { gesture = null; return; }
    gesture = null;
    locked = true;
    onBack();
    window.setTimeout(() => { locked = false; }, 450);
  };
  const cancel = () => { gesture = null; };
  root.addEventListener("touchstart", start, { passive: true });
  root.addEventListener("touchend", end, { passive: true });
  root.addEventListener("touchcancel", cancel, { passive: true });
  return () => {
    root.removeEventListener("touchstart", start);
    root.removeEventListener("touchend", end);
    root.removeEventListener("touchcancel", cancel);
  };
}
