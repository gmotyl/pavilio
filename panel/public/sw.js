/*
 * Pavilio panel service worker — notification-only.
 *
 * It exists so the panel can raise system notifications through a
 * registration (required on Android and by installed web apps), show the ones
 * the panel server pushes while no panel window is visible, and route a
 * notification click back to the right session.
 *
 * Deliberately NO network interception and NO caching: the panel is a live
 * view of local terminals, and a stale cached shell or API answer would be
 * worse than none. Do not add a network-interception handler or Cache Storage
 * here without revisiting that decision (a test guards it).
 */

// Take over at once: there is no cached state an older worker could be
// relying on, so waiting for every tab to close buys nothing.
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

/*
 * A tapped notification arrives at its session.
 *
 * The page owns everything past "which window": navigating to the project,
 * focusing the cell and dismissing its attention all happen there
 * (`notificationClickTarget.ts`), because a cell is a position in a grid, not
 * a route the worker could open. So the worker closes the notification and
 * then either focuses a panel window and posts it the session, or — with no
 * window running — opens one at the session's project, with the session in
 * the URL so the cold-started page can still arrive at it.
 *
 * This file cannot import from `src/`, so the message type and the paths below
 * are copies of `NOTIFICATION_CLICK_MESSAGE_TYPE`, `projectTerminalsPath` and
 * `notificationArrivalPath` in `notificationClickTarget.ts`;
 * `notificationClickTarget.test.ts` runs this very file and holds them to
 * each other.
 */
const NOTIFICATION_CLICK_MESSAGE_TYPE = "pavilio-notification-click";

function projectTerminalsPath(project) {
  return "/project/" + encodeURIComponent(project) + "/iterm";
}

function notificationArrivalPath(project, sessionId) {
  return projectTerminalsPath(project) + "?notification=" + encodeURIComponent(sessionId);
}

/** Panel windows only: never a client of another origin. */
async function panelWindows() {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  return windows.filter((client) => {
    try {
      return new URL(client.url).origin === self.location.origin;
    } catch {
      return false;
    }
  });
}

/** Focused, then visible, first. */
function pickPanelWindow(ours) {
  return (
    ours.find((client) => client.focused) ||
    ours.find((client) => client.visibilityState === "visible") ||
    ours[0] ||
    null
  );
}

async function arriveAt(data) {
  const sessionId = data && typeof data.sessionId === "string" ? data.sessionId : null;
  const project = data && typeof data.project === "string" ? data.project : null;

  const client = pickPanelWindow(await panelWindows());

  if (client) {
    // Focus can be refused (no user activation left, platform policy); the
    // page can still move to the session, so post either way.
    let target = client;
    try {
      target = (await client.focus()) || client;
    } catch {
      // Keep the unfocused client.
    }
    if (sessionId && project) {
      target.postMessage({ type: NOTIFICATION_CLICK_MESSAGE_TYPE, sessionId, project });
    }
    return;
  }

  const path = !project
    ? "/"
    : sessionId
      ? notificationArrivalPath(project, sessionId)
      : projectTerminalsPath(project);
  await self.clients.openWindow(path);
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  // Keep the worker alive until the window is focused or opened.
  event.waitUntil(
    arriveAt(event.notification.data).catch(() => {
      // matchAll/openWindow can reject (no window allowed, worker shutting
      // down); there is nothing left to do, but never surface it unhandled.
    }),
  );
});

/*
 * A push from the panel server becomes a notification.
 *
 * The payload is `PushPayload` in `shared/api/push.ts`. The phone may not
 * reach the panel at all (Tailscale off), so the text never waits on the
 * network for longer than the icon limit, and the browser is only ever handed
 * data URLs: one it had to load itself could hold the notification back.
 */
const ICON_LIMIT_MS = 2000;
const ICON_SIZE = 192;
const PANEL_ICON_URL = "/icon-192.png";

// The panel icon's lit dot and halo, white on transparent: Android draws the
// badge from its alpha channel alone. 96 px PNG.
const BADGE_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgBAMAAAAQtmoLAAAAMFBMVEVMaXH////////////////////////////////////////////////////////////6w4mEAAAAD3RSTlMAF9r4ju9TI7V2OcydB2WScMTwAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAC5klEQVR42u1XT4hNURi/d4pn3sy8hA0KZYGiV0qSqZtMlBKTMsXiWZCNzMSMsiJrGilZYYiVhZFs1PQmSlZINpoNG6WUvPtmzLh61/n3nXPuOd99736T5Xyrc75zfuf7e875viBYosXSuvPf7317UHR3+ONFKujku5VF9j+qppoahzoffyvN0LYOQkr7U4f6R9qe/zr1qL+NjL7bKUJ7PuQCHsKevdcHBt4+h9nLvP3dkdyw/aycX3ol5/HNHAPGpSvvGNZl6eJ53IwLcnHC5pXlIVuw/eWavx8Qs5hvHwt9Trns5UKrE3kCDvsLn3JEjHH+cUzXM3xlyHMRl5yg3gjrXFd3aQU/5gbu7/V87arDvM89lJMDfdxTC47JkS0gPH3t2K6tB7QWMzzcWX/P2BasrcuUSL6CCM6Y8jQaVOM1EWRdvM9yYUankAdBxexzzWR2fFdFj4fC9lMvYzTVnavbdyFRATvCxtMW4CKb77DCZEiF8iMb7rYA77VGlci5b1+0Tk3LBLZrXg5/uhe0JfksFLExopst/NEnOSQlP2Ujc/G6dOjHfMCQTp1NGsDhEzpCDiUiYcpaCeW0htbNI6lJ1ba6CnFcjQEGs4dyJzHubx0fj+TBV9gI3FQBg8IIA0h3dpnkEYkxnWuCil2vlRw9AO7BAZMQoUkFWMbGIsk24oBfIinZ4KgCsH2xGAzjgDmxGCmkjFuS7yRwU9VEbhhSbxwH6MW5QGfoXzgEowZcgZYBSKk1HDAL+rbMC9AEu9DIAWBhsQCySmSjyW4lB46cGuTkI6e3vhuVgheIfEXJjwD5maE/ZOSnkvwYk5978odC/rLonyL52yV/7OTSIVucbChQnIjyZ4pQ/pALLFnCPSOUcLJIRHuFElokBquIZWhQoha65FJaicCL9cbI/2gHdMNx0LBG2zYc5JYmCJ5A1u3kTdPmjk0TvS0jN3701pLevNLbYy7kHDTgbwo14PQWf4k8+ge5m6f+XHWQXQAAAABJRU5ErkJggg==";

// A push must show something, even one that cannot be read. The tag is needed
// because `showNotification` throws on `renotify` without one.
const PLAIN_PAYLOAD = {
  title: "Pavilio",
  body: "A session needs you",
  tag: "pavilio-push",
};

function readPayload(event) {
  try {
    const payload = event.data.json();
    const readable =
      typeof payload.title === "string" &&
      typeof payload.body === "string" &&
      typeof payload.tag === "string" &&
      payload.tag !== "";
    return readable ? payload : PLAIN_PAYLOAD;
  } catch {
    return PLAIN_PAYLOAD;
  }
}

function toDataUrl(buffer, type) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  // In chunks: spreading a whole image can exceed the argument limit.
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return "data:" + type + ";base64," + btoa(binary);
}

async function loadIcon(url, signal) {
  const response = await fetch(url, { signal });
  const type = response.headers.get("content-type") || "";
  // The panel can answer a path with its HTML shell; that is not a mark.
  if (!response.ok || !type.startsWith("image/")) throw new Error("no image at " + url);
  return toDataUrl(await response.arrayBuffer(), type);
}

/** The emoji in the phone's own emoji font, on the project's colour. */
async function drawEmoji({ emoji, color }) {
  const canvas = new OffscreenCanvas(ICON_SIZE, ICON_SIZE);
  const context = canvas.getContext("2d");
  context.fillStyle = color;
  context.fillRect(0, 0, ICON_SIZE, ICON_SIZE);
  // Colour emoji ignore this; a glyph drawn as plain text would vanish without it.
  context.fillStyle = "#fff";
  context.font = Math.round(ICON_SIZE * 0.6) + "px sans-serif";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(emoji, ICON_SIZE / 2, ICON_SIZE / 2);
  const blob = await canvas.convertToBlob({ type: "image/png" });
  return toDataUrl(await blob.arrayBuffer(), "image/png");
}

/** The icon as a data URL, or null when it fails or is not ready in time. Never rejects. */
async function iconWithinLimit(icon) {
  const controller = new AbortController();
  let timer;
  // Raced as well as aborted, so the limit covers the body and the drawing too.
  const limit = new Promise((resolve) => {
    timer = setTimeout(() => {
      resolve(null);
      controller.abort();
    }, ICON_LIMIT_MS);
  });
  try {
    const ready =
      icon && icon.emoji
        ? drawEmoji(icon)
        : loadIcon((icon && icon.url) || PANEL_ICON_URL, controller.signal);
    return await Promise.race([ready, limit]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** False when the windows cannot be listed: showing is then the safe side. */
async function panelIsVisible() {
  const windows = await panelWindows().catch(() => []);
  return windows.some((client) => client.visibilityState === "visible");
}

async function showPush(event) {
  // Browsers excuse a silent push only while a window of the site is visible.
  if (await panelIsVisible()) return;

  const payload = readPayload(event);
  const options = {
    body: payload.body,
    tag: payload.tag,
    // A replaced notification alerts again instead of changing silently.
    renotify: true,
    data: payload.data,
    badge: BADGE_DATA_URL,
  };
  const icon = await iconWithinLimit(payload.icon);
  if (icon) options.icon = icon;
  // The panel may have been opened while the icon loaded.
  if (await panelIsVisible()) return;
  await self.registration.showNotification(payload.title, options);
}

self.addEventListener("push", (event) => {
  // Keep the worker alive until the notification is shown.
  event.waitUntil(
    showPush(event).catch(() => {
      // showNotification rejects when permission was revoked; nothing is left to do.
    }),
  );
});
