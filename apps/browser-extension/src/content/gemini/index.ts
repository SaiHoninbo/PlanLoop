import {
  createDiscussionId,
  discussionConversationIdentity,
  discussionProviderForUrl,
} from "../../shared/discussionProtocol.js";
import type { PanelSnapshot, RuntimeMessage } from "../../shared/panelProtocol.js";
import { installDiscussionContentRuntime } from "../discussion/runtime.js";
import { createGeminiDiscussionBridge } from "./discussionBridge.js";

const contentRuntimeId = createDiscussionId("content");
const bridge = createGeminiDiscussionBridge(document, contentRuntimeId);
const disposeDiscussionRuntime = installDiscussionContentRuntime(bridge);
let snapshotRevision = 0;
let lastPublishedRoute: string | null = null;
let contentReadySent = false;
let publishHandle: ReturnType<typeof setTimeout> | null = null;

function currentSnapshot(): PanelSnapshot | null {
  const probe = bridge.probe();
  if (discussionProviderForUrl(location.href) !== "gemini"
    || !probe.verifiedRoute
    || probe.route === "/"
    || !document.querySelector("main")) return null;
  return {
    tabId: -1,
    providerId: "gemini",
    conversationIdentity: discussionConversationIdentity(probe.route),
    conversationKey: probe.route,
    // This legacy field now means the tab is a supported discussion provider page.
    supportedChatGptPage: true,
    contentRuntimeId,
    snapshotRevision,
    nodes: [],
    pinned: [],
  };
}

function publishSnapshot(force = false): PanelSnapshot | null {
  const snapshot = currentSnapshot();
  if (!snapshot) return null;
  const routeChanged = lastPublishedRoute !== snapshot.conversationKey;
  if (!force && contentReadySent && !routeChanged) return null;
  if (routeChanged || snapshotRevision === 0) {
    snapshotRevision += 1;
    lastPublishedRoute = snapshot.conversationKey;
  }
  const revised = { ...snapshot, snapshotRevision };
  const message: RuntimeMessage = contentReadySent
    ? { type: "FULL_SNAPSHOT", snapshot: revised }
    : { type: "CONTENT_READY", snapshot: revised };
  try {
    void chrome.runtime.sendMessage(message);
    contentReadySent = true;
  } catch {
    // Extension reloads can invalidate a content context while the page remains open.
  }
  return revised;
}

function scheduleSnapshot(): void {
  if (publishHandle !== null) return;
  publishHandle = globalThis.setTimeout(() => {
    publishHandle = null;
    publishSnapshot();
  }, 100);
}

const onRuntimeMessage = (
  message: RuntimeMessage,
  _sender: chrome.runtime.MessageSender,
  sendResponse: (response?: unknown) => void,
): boolean => {
  if (message.type !== "PANEL_REQUEST_SNAPSHOT" && message.type !== "PANEL_REQUESTED_RESYNC") return false;
  const snapshot = publishSnapshot(true);
  sendResponse({ type: "PANEL_SNAPSHOT", snapshot });
  return false;
};

chrome.runtime.onMessage.addListener(onRuntimeMessage);
publishSnapshot(true);

const routeObserver = new MutationObserver(scheduleSnapshot);
if (document.documentElement) routeObserver.observe(document.documentElement, { childList: true, subtree: true });
window.addEventListener("popstate", scheduleSnapshot);
window.addEventListener("hashchange", scheduleSnapshot);

// Keep cleanup reachable for extension reload and page teardown in tests.
window.addEventListener("pagehide", () => {
  if (publishHandle !== null) globalThis.clearTimeout(publishHandle);
  routeObserver.disconnect();
  window.removeEventListener("popstate", scheduleSnapshot);
  window.removeEventListener("hashchange", scheduleSnapshot);
  chrome.runtime.onMessage.removeListener(onRuntimeMessage);
  disposeDiscussionRuntime();
}, { once: true });
