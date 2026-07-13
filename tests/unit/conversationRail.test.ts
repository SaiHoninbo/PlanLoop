import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { createConversationRail } from "../../src/content/chatgpt/conversationRail.js";
import type { ConversationNode } from "../../src/shared/navigationTypes.js";
import type { ConversationNavigationIndex } from "../../src/content/chatgpt/navigationIndex.js";

function node(ordinal: number, role: ConversationNode["role"], identityQuality: ConversationNode["identityQuality"] = "stable"): ConversationNode {
  return {
    nodeKey: `m${ordinal}`,
    ...(identityQuality === "stable" ? { messageId: `m${ordinal}` } : {}),
    role,
    preview: `${role}-preview-${ordinal}`,
    ordinal,
    identityQuality,
    canScroll: true,
    canPin: identityQuality === "stable" && role === "assistant",
    canNavigateAcrossConversation: identityQuality === "stable",
  };
}

function index(nodes: readonly ConversationNode[]): ConversationNavigationIndex {
  return { nodes: [...nodes], elements: new Map() };
}

function railMarkup(buttonCount = 3, inside = "main", withStableTargets = false): string {
  const buttons = Array.from({ length: buttonCount }, (_, ordinal) =>
    `<button type="button" aria-label="Prompt ${ordinal + 1}"${withStableTargets ? ` data-target="m${ordinal}"` : ""}></button>`,
  ).join("");
  return `<${inside}><div class="qMYqUG_convSearchResultHighlightRoot" style="display:block;width:40px;height:600px">
    <div class="relative flex items-start"><div class="no-scrollbar" style="display:block;width:40px;height:600px">${buttons}</div></div>
    <div role="tooltip" data-state="open"><span>原生預覽</span></div>
  </div></${inside}>`;
}

function installRects(dom: JSDOM, buttonHeight = 12): void {
  const root = dom.window.document.querySelector<HTMLElement>(".qMYqUG_convSearchResultHighlightRoot")!;
  const track = dom.window.document.querySelector<HTMLElement>(".no-scrollbar")!;
  const buttons = [...dom.window.document.querySelectorAll<HTMLButtonElement>("button[aria-label^='Prompt ']")];
  const rect = (top: number, height: number, width = 40): DOMRect => ({
    top,
    bottom: top + height,
    left: 700,
    right: 700 + width,
    width,
    height,
    x: 700,
    y: top,
    toJSON: () => ({}),
  } as DOMRect);
  Object.defineProperty(root, "getBoundingClientRect", { configurable: true, value: () => rect(0, 600) });
  Object.defineProperty(track, "getBoundingClientRect", { configurable: true, value: () => rect(0, 600) });
  buttons.forEach((button, ordinal) => {
    Object.defineProperty(button, "getBoundingClientRect", {
      configurable: true,
      value: () => rect(20 + ordinal * 40, buttonHeight),
    });
  });
}

function pointerMove(dom: JSDOM, element: Element, clientY: number): void {
  const event = new dom.window.Event("pointermove", { bubbles: true });
  Object.defineProperty(event, "clientY", { value: clientY });
  element.dispatchEvent(event);
}

async function flush(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 5));
}

describe("Native Rail Lite preview navigator", () => {
  it("binds only one visible native candidate and preserves marker geometry", () => {
    const dom = new JSDOM(`<!doctype html><body>${railMarkup(5)}</body>`);
    installRects(dom);
    const buttons = [...dom.window.document.querySelectorAll<HTMLButtonElement>("button[aria-label^='Prompt ']")];
    const nativeBefore = buttons.map(button => ({ aria: button.getAttribute("aria-label"), style: button.getAttribute("style") }));
    const rail = createConversationRail(dom.window.document);

    rail.sync(index([node(0, "user"), node(1, "assistant"), node(2, "user")]), "m0");

    expect(dom.window.document.querySelectorAll("[data-planloop-native-conversation-rail]")).toHaveLength(1);
    expect(dom.window.document.querySelectorAll("[data-planloop-native-conversation-track]")).toHaveLength(1);
    expect(buttons.map(button => ({ aria: button.getAttribute("aria-label"), style: button.getAttribute("style") }))).toEqual(nativeBefore);
    rail.destroy();
  });

  it("rejects a rail inside an excluded aside and creates no fallback", () => {
    const dom = new JSDOM(`<!doctype html><body><main><aside>${railMarkup(3, "div")}</aside></main></body>`);
    installRects(dom);
    const rail = createConversationRail(dom.window.document);
    rail.sync(index([node(0, "user")]), "m0");

    expect(dom.window.document.querySelector("[data-planloop-native-conversation-rail]")).toBeNull();
    expect(dom.window.document.querySelector("[data-planloop-rail-preview]")).toBeNull();
    rail.destroy();
  });

  it("does not learn or show a preview when the clicked marker keeps the same active node", async () => {
    const dom = new JSDOM(`<!doctype html><body>${railMarkup()}</body>`);
    installRects(dom);
    const rail = createConversationRail(dom.window.document);
    const buttons = [...dom.window.document.querySelectorAll<HTMLButtonElement>("button[aria-label^='Prompt ']")];
    rail.sync(index([node(0, "user"), node(1, "assistant"), node(2, "user")]), "m0");

    buttons[0].dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    rail.setActive("m0");
    pointerMove(dom, buttons[0].parentElement!, 25);
    await flush();

    expect(dom.window.document.querySelector("[data-planloop-rail-preview][data-visible='true']")).toBeNull();
    expect(dom.window.document.querySelector("[data-planloop-preview-card]" )).toBeNull();
    rail.destroy();
  });

  it("shows the current marker with two learned neighbors on each side", async () => {
    const dom = new JSDOM(`<!doctype html><body>${railMarkup(5)}</body>`);
    installRects(dom);
    const rail = createConversationRail(dom.window.document);
    const buttons = [...dom.window.document.querySelectorAll<HTMLButtonElement>("button[aria-label^='Prompt ']")];
    const currentIndex = index([
      node(0, "user"),
      node(1, "assistant"),
      node(2, "user"),
      node(3, "assistant"),
      node(4, "user"),
    ]);
    rail.sync(currentIndex, "m0");

    buttons[2].dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    rail.setActive("m2");
    pointerMove(dom, buttons[2].parentElement!, 105);
    await flush();

    const preview = dom.window.document.querySelector<HTMLElement>("[data-planloop-rail-preview][data-visible='true']");
    expect(preview).not.toBeNull();
    expect(preview!.querySelectorAll("[data-planloop-preview-card]")).toHaveLength(5);
    expect(preview!.querySelector("[data-card-index='0']")?.textContent).toContain("user-preview-0");
    expect(preview!.querySelector("[data-card-index='1']")?.textContent).toContain("assistant-preview-1");
    expect(preview!.querySelector("[data-card-index='2']")?.textContent).toContain("user-preview-2");
    expect(preview!.querySelector("[data-card-index='3']")?.textContent).toContain("assistant-preview-3");
    expect(preview!.querySelector("[data-card-index='4']")?.textContent).toContain("user-preview-4");
    expect(preview!.querySelector("[data-card-index='2']")?.getAttribute("data-role")).toBe("user");
    expect(preview!.querySelector("[data-card-index='1'] [data-planloop-preview-role]")?.textContent).toBe("GPT");
    expect(preview!.querySelector("[data-card-index='2'] [data-planloop-preview-role]")?.textContent).toBe("我");
    rail.destroy();
  });

  it("shows five cards after a stable native click changes the active node", async () => {
    const dom = new JSDOM(`<!doctype html><body>${railMarkup(5, "main", true)}</body>`);
    installRects(dom);
    const rail = createConversationRail(dom.window.document);
    const buttons = [...dom.window.document.querySelectorAll<HTMLButtonElement>("button[aria-label^='Prompt ']")];
    const currentIndex = index([
      node(0, "user"),
      node(1, "assistant"),
      node(2, "user"),
      node(3, "assistant"),
      node(4, "user"),
    ]);
    rail.sync(currentIndex, "m0");

    buttons[2].click();
    rail.setActive("m2");
    pointerMove(dom, buttons[2].parentElement!, 105);
    await flush();

    const preview = dom.window.document.querySelector<HTMLElement>("[data-planloop-rail-preview][data-visible='true']");
    expect(preview).not.toBeNull();
    expect(preview!.querySelectorAll("[data-planloop-preview-card]")).toHaveLength(5);
    expect(preview!.querySelector("[data-card-index='2']")?.textContent).toContain("user-preview-2");
    expect(dom.window.document.querySelector("[role='tooltip']")?.getAttribute("data-planloop-native-preview-suppressed"))
      .toBe("true");

    rail.destroy();
  });

  it("does not learn an ephemeral active node", () => {
    const dom = new JSDOM(`<!doctype html><body>${railMarkup()}</body>`);
    installRects(dom);
    const rail = createConversationRail(dom.window.document);
    const buttons = [...dom.window.document.querySelectorAll<HTMLButtonElement>("button[aria-label^='Prompt ']")];
    rail.sync(index([node(0, "user"), node(1, "assistant", "ephemeral")]), "m0");
    buttons[1].click();
    rail.setActive("m1");
    pointerMove(dom, buttons[1].parentElement!, 65);

    expect(dom.window.document.querySelector("[data-planloop-rail-preview][data-visible='true']")).toBeNull();
    rail.destroy();
  });

  it("delegates a gap click to only the nearest native marker", () => {
    const dom = new JSDOM(`<!doctype html><body>${railMarkup()}</body>`);
    installRects(dom);
    const rail = createConversationRail(dom.window.document);
    const track = dom.window.document.querySelector<HTMLElement>(".no-scrollbar")!;
    const buttons = [...track.querySelectorAll<HTMLButtonElement>("button[aria-label^='Prompt ']")];
    const clicks = buttons.map(button => {
      let count = 0;
      button.addEventListener("click", () => { count += 1; });
      return () => count;
    });
    rail.sync(index([node(0, "user"), node(1, "assistant"), node(2, "user")]), "m0");

    track.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, clientY: 63 }));

    expect(clicks.map(getCount => getCount())).toEqual([0, 1, 0]);
    rail.destroy();
  });

  it("limits hover animation to the local fifteen-marker window and clears it on leave", async () => {
    const dom = new JSDOM(`<!doctype html><body>${railMarkup(30)}</body>`);
    installRects(dom);
    const rail = createConversationRail(dom.window.document);
    const track = dom.window.document.querySelector<HTMLElement>(".no-scrollbar")!;
    rail.sync(index([node(0, "user")]), "m0");

    pointerMove(dom, track, 600);
    await flush();
    expect(dom.window.document.querySelectorAll("[data-planloop-hover-distance]").length).toBeLessThanOrEqual(15);
    expect(dom.window.document.querySelectorAll("[style*='--planloop-rail-hover-scale']").length).toBeLessThanOrEqual(15);

    track.dispatchEvent(new dom.window.Event("pointerleave", { bubbles: false }));
    expect(dom.window.document.querySelectorAll("[data-planloop-hover-distance]")).toHaveLength(0);
    rail.destroy();
  });

  it("cleans preview, listeners, and extension attributes on destroy", async () => {
    const dom = new JSDOM(`<!doctype html><body>${railMarkup()}</body>`);
    installRects(dom);
    const rail = createConversationRail(dom.window.document);
    const track = dom.window.document.querySelector<HTMLElement>(".no-scrollbar")!;
    const buttons = [...track.querySelectorAll<HTMLButtonElement>("button[aria-label^='Prompt ']")];
    rail.sync(index([node(0, "user"), node(1, "assistant"), node(2, "user")]), "m0");
    buttons[1].click();
    rail.setActive("m1");
    pointerMove(dom, buttons[1].parentElement!, 65);
    await flush();
    rail.destroy();

    expect(dom.window.document.querySelector("[data-planloop-rail-preview]")).toBeNull();
    expect(dom.window.document.querySelector("[data-planloop-native-conversation-rail]")).toBeNull();
    expect(dom.window.document.querySelector("[data-planloop-native-conversation-track]")).toBeNull();
    expect(dom.window.document.querySelector("[data-planloop-rail-button]")).toBeNull();
  });
});
