import { isVerifiedDiscussionRoute } from "../shared/discussionProtocol.js";
import type { DiscussionBinding, DiscussionLayoutSnapshot, DiscussionRouteCandidate } from "../shared/discussionProtocol.js";

export interface WindowBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface DisplayGeometry {
  availLeft: number;
  availTop: number;
  availWidth: number;
  availHeight: number;
}

export interface DiscussionWindowRecord {
  id: number;
  type?: chrome.windows.WindowType;
  incognito?: boolean;
  state?: chrome.windows.WindowState;
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  tabs?: Array<{ id?: number; index?: number; pinned?: boolean; groupId?: number; url?: string }>;
}

export interface DiscussionWindowApi {
  get(windowId: number): Promise<DiscussionWindowRecord>;
  create(options: { tabId?: number; url?: string; left?: number; top?: number; width?: number; height?: number; focused?: boolean }): Promise<DiscussionWindowRecord>;
  update(windowId: number, options: { left?: number; top?: number; width?: number; height?: number; state?: chrome.windows.WindowState; focused?: boolean }): Promise<DiscussionWindowRecord>;
  remove?: (windowId: number) => Promise<void>;
}

export interface DiscussionTabsApi {
  move(tabId: number, options: { windowId: number; index: number }): Promise<unknown>;
}

export interface DiscussionLayoutApi {
  windows: DiscussionWindowApi;
  tabs: DiscussionTabsApi;
}

export type LayoutResult =
  | { ok: true; snapshot: DiscussionLayoutSnapshot; bWindowId: number }
  | { ok: false; code: "LAYOUT_MANUAL_ASSIST_REQUIRED" | "LAYOUT_UNSAFE"; message: string };

export function computeSideBySideBounds(geometry: DisplayGeometry): { a: WindowBounds; b: WindowBounds } | null {
  if (!Number.isFinite(geometry.availLeft) || !Number.isFinite(geometry.availTop)
    || !Number.isSafeInteger(geometry.availWidth) || !Number.isSafeInteger(geometry.availHeight)
    || geometry.availWidth < 800 || geometry.availHeight < 480) return null;
  const leftWidth = Math.floor(geometry.availWidth / 2);
  const rightWidth = geometry.availWidth - leftWidth;
  return {
    a: { left: geometry.availLeft, top: geometry.availTop, width: leftWidth, height: geometry.availHeight },
    b: { left: geometry.availLeft + leftWidth, top: geometry.availTop, width: rightWidth, height: geometry.availHeight },
  };
}

function boundsForWindow(record: DiscussionWindowRecord): WindowBounds | undefined {
  if ([record.left, record.top, record.width, record.height].every(value => typeof value === "number" && Number.isFinite(value))) {
    return { left: record.left as number, top: record.top as number, width: record.width as number, height: record.height as number };
  }
  return undefined;
}

function snapshotWindow(record: DiscussionWindowRecord): { windowId: number; bounds?: WindowBounds; state?: chrome.windows.WindowState } {
  const bounds = boundsForWindow(record);
  return {
    windowId: record.id,
    ...(bounds === undefined ? {} : { bounds }),
    ...(record.state === undefined ? {} : { state: record.state }),
  };
}

type DiscussionLayoutTarget = DiscussionBinding | DiscussionRouteCandidate;

export type OpenDiscussionRouteResolution =
  | { kind: "NONE" }
  | { kind: "ONE"; tabId: number; windowId: number; pinned: boolean; grouped: boolean; url: string }
  | { kind: "AMBIGUOUS" }
  | { kind: "UNSAFE" };

function normalizeChatGptPath(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/u, "") : path;
}

/**
 * Resolve an already-open catalog route without treating a stale tab hint as
 * authority.  Multiple matching conversations are intentionally ambiguous:
 * silently opening another copy would violate the no-duplicate-conversation
 * binding rule, so the caller must surface manual assistance instead.
 */
export function resolveOpenDiscussionRouteTabs(
  tabs: Array<{ id?: number; windowId?: number; url?: string; pinned?: boolean; groupId?: number }>,
  route: string,
  aTabId: number,
): OpenDiscussionRouteResolution {
  const matches = tabs.filter(tab => {
    if (typeof tab.id !== "number" || tab.id === aTabId || typeof tab.windowId !== "number" || typeof tab.url !== "string") return false;
    try {
      const parsed = new URL(tab.url);
      return parsed.protocol === "https:" && parsed.hostname === "chatgpt.com"
        && normalizeChatGptPath(parsed.pathname) === normalizeChatGptPath(route);
    } catch { return false; }
  });
  if (matches.length === 0) return { kind: "NONE" };
  if (matches.length > 1) return { kind: "AMBIGUOUS" };
  const match = matches[0];
  if (!match || match.id === undefined || match.windowId === undefined || match.url === undefined) return { kind: "UNSAFE" };
  if (match.pinned === true || (typeof match.groupId === "number" && match.groupId >= 0)) return { kind: "UNSAFE" };
  return { kind: "ONE", tabId: match.id, windowId: match.windowId, pinned: false, grouped: false, url: match.url };
}

function unsafeExistingBTab(record: DiscussionWindowRecord, b: DiscussionBinding): boolean {
  const tab = record.tabs?.find(item => item.id === b.tabId);
  const path = chatGptConversationPath(tab?.url);
  return record.type !== "normal"
    || record.incognito === true
    || !tab || tab.pinned === true || (typeof tab.groupId === "number" && tab.groupId >= 0)
    || path !== normalizeChatGptPath(b.route);
}

function chatGptConversationPath(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.hostname !== "chatgpt.com") return undefined;
    return normalizeChatGptPath(parsed.pathname);
  } catch { return undefined; }
}

function conversationIdentity(route: string): string {
  const match = /\/c\/([A-Za-z0-9_-]+)\/?$/u.exec(route);
  return match?.[1] ?? route.replace(/\/+$/u, "");
}

/** Moves only the selected B tab into a dedicated normal window; failures are manual-assist, never destructive. */
export async function createDiscussionLayout(
  api: DiscussionLayoutApi,
  a: DiscussionBinding,
  b: DiscussionLayoutTarget,
  aWindowId: number,
  bWindowId: number | undefined,
  geometry: DisplayGeometry,
): Promise<LayoutResult> {
  // A must be a verified source conversation. B may still be the one-time
  // provisional root route and will be promoted after its exact relay receipt.
  if (a.route === "/" || conversationIdentity(a.route) === conversationIdentity(b.route)
    || ("tabId" in b && a.tabId === b.tabId)) return { ok: false, code: "LAYOUT_UNSAFE", message: "A and B must be distinct conversations." };
  const layout = computeSideBySideBounds(geometry);
  if (!layout) return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "Display geometry is unavailable or unsafe." };
  let snapshot: DiscussionLayoutSnapshot | undefined;
  let targetB: DiscussionWindowRecord | undefined;
  let existingBWasMoved = false;
  try {
    const aWindow = await api.windows.get(aWindowId);
    snapshot = {
      originalA: snapshotWindow(aWindow),
      originalATabId: a.tabId,
      laidOutABounds: layout.a,
      laidOutBBounds: layout.b,
      originalARoute: a.route,
      originalABindingGeneration: a.bindingGeneration,
      bWasOpen: bWindowId !== undefined,
      capturedAt: Date.now(),
    };
    if ("tabId" in b && bWindowId === undefined) {
      return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "B tab window identity is unavailable." };
    }
    if (bWindowId !== undefined && "tabId" in b) {
      const existing = await api.windows.get(bWindowId);
      if (unsafeExistingBTab(existing, b)) return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "B tab is pinned, grouped, missing, or unsafe to move." };
      snapshot.originalB = snapshotWindow(existing);
      snapshot.originalBRoute = b.route;
      snapshot.originalBBindingGeneration = b.bindingGeneration;
      snapshot.originalBTabId = b.tabId;
      snapshot.originalBTabIndex = existing.tabs?.find(item => item.id === b.tabId)?.index;
      targetB = await api.windows.create({ tabId: b.tabId, ...layout.b, focused: false });
      existingBWasMoved = true;
    } else {
      // A catalog-selected conversation that is not open gets its own tab
      // directly in the new normal window; never create an empty window and
      // pretend it is bound to B.
      targetB = await api.windows.create({ url: `https://chatgpt.com${b.route}`, ...layout.b, focused: false });
      // windows.create does not guarantee an inline `tabs` array unless the
      // provider requested population. Re-read the new window so the exact
      // B tab identity is never silently lost.
      if (!targetB.tabs?.some(tab => typeof tab.id === "number")) {
        targetB = await api.windows.get(targetB.id);
      }
      snapshot.createdBWindowId = targetB.id;
      const createdTab = targetB.tabs?.find(tab => typeof tab.id === "number");
      if (createdTab?.id === undefined) {
        try { if (api.windows.remove) await api.windows.remove(targetB.id); } catch { /* manual assist below */ }
        try { if (snapshot.originalA.bounds) await api.windows.update(aWindowId, { ...snapshot.originalA.bounds, ...(snapshot.originalA.state ? { state: snapshot.originalA.state } : {}) }); } catch { /* manual assist below */ }
        return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "新建 B window 的 tab identity 無法確認。" };
      }
      snapshot.createdBTabId = createdTab.id;
      snapshot.createdBRoute = b.route;
      const createdBounds = boundsForWindow(targetB);
      if (createdBounds) snapshot.createdBBounds = createdBounds;
    }
    await api.windows.update(aWindowId, { ...layout.a, focused: true });
    return { ok: true, snapshot, bWindowId: targetB.id };
  } catch {
    // A window operation can succeed before a later resize/reprobe fails. Try
    // to undo only the temporary B move/window and restore A's original
    // bounds; never touch unrelated tabs or windows. If the provider rejects
    // rollback, return manual-assist rather than guessing topology.
    try {
      if (snapshot?.originalA.bounds) await api.windows.update(snapshot.originalA.windowId, { ...snapshot.originalA.bounds, ...(snapshot.originalA.state ? { state: snapshot.originalA.state } : {}) });
      if (existingBWasMoved && snapshot?.originalB && snapshot.originalBTabId !== undefined && snapshot.originalBTabIndex !== undefined) {
        await api.tabs.move(snapshot.originalBTabId, { windowId: snapshot.originalB.windowId, index: snapshot.originalBTabIndex });
      }
      if (targetB && api.windows.remove && targetB.id !== snapshot?.originalB?.windowId) await api.windows.remove(targetB.id);
    } catch {
      // Best-effort rollback only; manual assist remains the safe result.
    }
    return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "Browser window operation was rejected." };
  }
}

export async function restoreDiscussionLayout(api: DiscussionLayoutApi, snapshot: DiscussionLayoutSnapshot, currentBWindowId?: number, bTabId?: number, expectedBRoute?: string): Promise<LayoutResult> {
  try {
    const currentA = await api.windows.get(snapshot.originalA.windowId).catch(() => undefined);
    if (!currentA || currentA.type !== "normal" || currentA.incognito === true
      || (snapshot.originalATabId !== undefined && !currentA.tabs?.some(tab => tab.id === snapshot.originalATabId))) {
      return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "A window topology changed; original layout requires manual assist." };
    }
    if (snapshot.originalARoute !== undefined && snapshot.originalATabId !== undefined) {
      const currentATab = currentA.tabs?.find(tab => tab.id === snapshot.originalATabId);
      if (!currentATab?.url) return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "A tab route is unavailable; manual restore required." };
      const currentAPath = chatGptConversationPath(currentATab.url);
      if (currentAPath !== normalizeChatGptPath(snapshot.originalARoute)) return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "A tab route changed; manual restore required." };
    }
    if (snapshot.laidOutABounds) {
      const currentABounds = boundsForWindow(currentA);
      if (!currentABounds || !Object.entries(snapshot.laidOutABounds).every(([key, value]) => currentABounds[key as keyof WindowBounds] === value)) {
        return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "A window was modified; manual restore required." };
      }
    }
    // Validate every topology precondition before mutating either window. A
    // stale B tab must result in manual assist without partially moving A.
    let currentB: DiscussionWindowRecord | undefined;
    let removeWindow: DiscussionWindowApi["remove"];
    let currentTab: { id?: number; index?: number; pinned?: boolean; groupId?: number; url?: string } | undefined;
    if (snapshot.originalB) {
      if (snapshot.originalBTabId === undefined || bTabId !== snapshot.originalBTabId || currentBWindowId === undefined) {
        return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "B tab topology changed; original layout requires manual assist." };
      }
      currentB = await api.windows.get(currentBWindowId);
      currentTab = currentB.tabs?.find(item => item.id === bTabId);
      if (!currentTab) return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "B tab is no longer in the expected window." };
      if (currentTab.pinned === true || (typeof currentTab.groupId === "number" && currentTab.groupId >= 0)) {
        return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "B tab topology changed; manual restore required." };
      }
      if (!currentB.tabs || currentB.tabs.length !== 1 || currentB.tabs[0]?.id !== bTabId) {
        return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "B window contains unexpected tabs; manual restore required." };
      }
      if (currentB.type !== "normal" || currentB.incognito === true) {
        return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "B window topology is no longer safe." };
      }
      if (snapshot.originalBRoute !== undefined && currentTab.url !== undefined) {
        const currentPath = chatGptConversationPath(currentTab.url);
        const promotedRoute = snapshot.originalBRoute === "/" && expectedBRoute !== undefined
          && expectedBRoute !== "/" && isVerifiedDiscussionRoute(expectedBRoute);
        const expectedRoute = promotedRoute ? expectedBRoute : snapshot.originalBRoute;
        if (currentPath !== normalizeChatGptPath(expectedRoute)) {
          return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "B tab route changed; original layout requires manual assist." };
        }
      }
      if (snapshot.originalBRoute !== undefined && !currentTab.url) return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "B tab route is unavailable; manual restore required." };
      if (snapshot.laidOutBBounds) {
        const currentBBounds = boundsForWindow(currentB);
        if (!currentBBounds || !Object.entries(snapshot.laidOutBBounds).every(([key, value]) => currentBBounds[key as keyof WindowBounds] === value)) {
          return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "B window was modified; manual restore required." };
        }
      }
    }
    if (!snapshot.bWasOpen && snapshot.createdBWindowId !== undefined) {
      if (!api.windows.remove) return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "Created B window requires manual restore." };
      removeWindow = api.windows.remove;
      const currentCreated = await api.windows.get(snapshot.createdBWindowId).catch(() => undefined);
      if (!currentCreated) return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "Created B window topology changed." };
      if (currentCreated.type !== "normal" || currentCreated.incognito === true
        || !currentCreated.tabs || currentCreated.tabs.length !== 1
        || (snapshot.createdBTabId !== undefined && currentCreated.tabs[0]?.id !== snapshot.createdBTabId)) {
        return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "Created B tab topology changed." };
      }
      const createdTabUrl = currentCreated.tabs[0]?.url;
      if (!createdTabUrl || snapshot.createdBRoute === undefined) return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "Created B tab route is unavailable; manual restore required." };
      const createdPath = chatGptConversationPath(createdTabUrl);
      if (createdPath !== normalizeChatGptPath(snapshot.createdBRoute) || currentCreated.tabs[0]?.pinned === true
        || (typeof currentCreated.tabs[0]?.groupId === "number" && (currentCreated.tabs[0]?.groupId as number) >= 0)) {
        return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "Created B tab route or topology changed; manual restore required." };
      }
      if (!snapshot.createdBBounds) return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "Created B window bounds are unknown; manual restore required." };
      const currentCreatedBounds = boundsForWindow(currentCreated);
      if (!currentCreatedBounds || !Object.entries(snapshot.createdBBounds).every(([key, value]) => currentCreatedBounds[key as keyof WindowBounds] === value)) {
        return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "Created B window was modified; manual restore required." };
      }
    }
    const restore = async (windowSnapshot: DiscussionLayoutSnapshot["originalA"]): Promise<void> => {
      if (windowSnapshot.bounds) await api.windows.update(windowSnapshot.windowId, { ...windowSnapshot.bounds, ...(windowSnapshot.state ? { state: windowSnapshot.state } : {}) });
    };
    if (!snapshot.bWasOpen && snapshot.createdBWindowId !== undefined) {
      await restore(snapshot.originalA);
      await removeWindow!(snapshot.createdBWindowId);
      return { ok: true, snapshot, bWindowId: snapshot.originalA.windowId };
    }
    if (snapshot.originalB) {
      const originalB = snapshot.originalB as NonNullable<DiscussionLayoutSnapshot["originalB"]>;
      const originalBTabId = snapshot.originalBTabId;
      const originalBWindowId = currentBWindowId;
      if (originalBTabId === undefined || originalBWindowId === undefined) return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "B tab topology changed; original layout requires manual assist." };
      await restore(snapshot.originalA);
      await restore(originalB);
      if (snapshot.originalBTabIndex !== undefined) {
        await api.tabs.move(originalBTabId, { windowId: originalB.windowId, index: snapshot.originalBTabIndex });
      }
      return { ok: true, snapshot, bWindowId: originalBWindowId };
    }
    await restore(snapshot.originalA);
    return { ok: true, snapshot, bWindowId: currentBWindowId ?? snapshot.originalA.windowId };
  } catch {
    return { ok: false, code: "LAYOUT_MANUAL_ASSIST_REQUIRED", message: "Original layout cannot be restored safely." };
  }
}
