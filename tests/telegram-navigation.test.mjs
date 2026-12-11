import assert from "node:assert/strict";
import test from "node:test";
import { installTelegramEdgeBack, isEdgeBackSwipe, isTelegramMobileWebApp } from "../src/lib/telegram-navigation.ts";

test("custom navigation is enabled only in Telegram on iOS and Android", () => {
  assert.equal(isTelegramMobileWebApp({ initData: "signed", platform: "ios" }), true);
  assert.equal(isTelegramMobileWebApp({ initData: "signed", platform: "android" }), true);
  assert.equal(isTelegramMobileWebApp({ initData: "signed", platform: "tdesktop" }), false);
  assert.equal(isTelegramMobileWebApp({ initData: "", platform: "ios" }), false);
  assert.equal(isTelegramMobileWebApp(undefined), false);
});

test("a horizontal swipe from the left edge triggers back", () => {
  assert.equal(isEdgeBackSwipe({ startX: 20, startY: 100, endX: 110, endY: 112 }), true);
});

test("short, vertical, multi-touch and excluded gestures do not trigger back", () => {
  assert.equal(isEdgeBackSwipe({ startX: 20, startY: 100, endX: 90, endY: 105 }), false);
  assert.equal(isEdgeBackSwipe({ startX: 20, startY: 100, endX: 110, endY: 190 }), false);
  assert.equal(isEdgeBackSwipe({ startX: 30, startY: 100, endX: 130, endY: 100 }), false);
  assert.equal(isEdgeBackSwipe({ startX: 20, startY: 100, endX: 120, endY: 100, touchCount: 2 }), false);
  assert.equal(isEdgeBackSwipe({ startX: 20, startY: 100, endX: 120, endY: 100, excluded: true }), false);
});

test("edge swipe listeners are installed only on mobile Telegram and are cleaned up", () => {
  const added = [], removed = [];
  const root = {
    addEventListener: (name, handler) => added.push([name, handler]),
    removeEventListener: (name, handler) => removed.push([name, handler]),
  };
  const cleanup = installTelegramEdgeBack({ webApp: { initData: "signed", platform: "ios" }, onBack: () => undefined, root });
  assert.deepEqual(added.map(([name]) => name), ["touchstart", "touchend", "touchcancel"]);
  cleanup();
  assert.deepEqual(removed, added);

  const desktopRoot = { addEventListener: () => assert.fail("desktop listener must not be installed"), removeEventListener: () => undefined };
  installTelegramEdgeBack({ webApp: { initData: "signed", platform: "tdesktop" }, onBack: () => undefined, root: desktopRoot });
});
