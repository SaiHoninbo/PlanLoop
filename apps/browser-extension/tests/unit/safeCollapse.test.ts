import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import { collapseMessages } from "../../src/content/chatgpt/safeCollapse.js";

const COLLAPSED_ATTRIBUTE = "data-planloop-companion-collapsed-v1";

describe("safe collapse", () => {
  it("uses only the reversible extension data attribute on a collapsed host message", () => {
    const dom = new JSDOM(
      '<main><article data-message-id="1"><button>one</button></article><article id="anchor">two</article></main>',
      { url: "https://chatgpt.com/c/x", pretendToBeVisual: true },
    );
    Object.assign(globalThis, { window: dom.window, document: dom.window.document });
    dom.window.scrollBy = vi.fn();
    const element = dom.window.document.querySelector<HTMLElement>("article")!;
    const originalClassName = element.className;

    const session = collapseMessages(dom.window.document, [{ id: "1", element, ordinal: 0, collapsed: false }]);

    expect(session).not.toBeNull();
    expect(element.getAttribute(COLLAPSED_ATTRIBUTE)).toBe("true");
    expect(element.className).toBe(originalClassName);
    expect(element.getAttribute("inert")).toBeNull();
    expect(element.getAttribute("aria-hidden")).toBeNull();
    expect(element.getAttribute("tabindex")).toBeNull();
    expect(element.getAttribute("hidden")).toBeNull();

    expect(session!.collapsedCount).toBe(1);
    expect(session!.isActive()).toBe(true);
    session!.restore();
    expect(element.getAttribute(COLLAPSED_ATTRIBUTE)).toBeNull();
    expect(session!.collapsedCount).toBe(0);
    expect(session!.isActive()).toBe(false);
  });

  it("disposes an old conversation session without restoring detached content", () => {
    const dom = new JSDOM(
      '<main><article data-message-id="1">one</article><article>two</article></main>',
      { url: "https://chatgpt.com/c/x", pretendToBeVisual: true },
    );
    Object.assign(globalThis, { window: dom.window, document: dom.window.document });
    dom.window.scrollBy = vi.fn();
    const element = dom.window.document.querySelector<HTMLElement>("article")!;
    const session = collapseMessages(dom.window.document, [{ id: "1", element, ordinal: 0, collapsed: false }]);

    session!.dispose();

    expect(element.getAttribute(COLLAPSED_ATTRIBUTE)).toBe("true");
    expect(session!.isActive()).toBe(false);
    expect(session!.collapsedCount).toBe(0);
  });

  it("reveals only the targeted message and keeps the rest collapsed", () => {
    const dom = new JSDOM(
      '<main><article data-message-id="1">one</article><article data-message-id="2">two</article><article data-message-id="3">three</article></main>',
      { url: "https://chatgpt.com/c/x", pretendToBeVisual: true },
    );
    Object.assign(globalThis, { window: dom.window, document: dom.window.document });
    dom.window.scrollBy = vi.fn();
    const elements = [...dom.window.document.querySelectorAll<HTMLElement>("article")];
    for (const element of elements) element.scrollIntoView = vi.fn();
    const session = collapseMessages(dom.window.document, elements.map((element, ordinal) => ({ id: String(ordinal + 1), element, ordinal, collapsed: false })));

    expect(session?.revealMessageForNavigation("2")).toBe("REVEALED");
    expect(elements[0].getAttribute(COLLAPSED_ATTRIBUTE)).toBe("true");
    expect(elements[1].getAttribute(COLLAPSED_ATTRIBUTE)).toBeNull();
    expect(elements[2].getAttribute(COLLAPSED_ATTRIBUTE)).toBe("true");
    expect(elements[1].scrollIntoView).toHaveBeenCalled();
    expect(session?.collapsedCount).toBe(2);
    expect(session?.revealMessageForNavigation("missing")).toBe("NOT_FOUND");
  });

  it("moves focus to the caller-provided launcher before collapsing any affected message", () => {
    const dom = new JSDOM(
      '<main><article><button>one</button></article><article><button>two</button></article><button id="launcher">launcher</button></main>',
      { pretendToBeVisual: true },
    );
    Object.assign(globalThis, { window: dom.window, document: dom.window.document });
    dom.window.scrollBy = vi.fn();
    const elements = [...dom.window.document.querySelectorAll<HTMLElement>("article")];
    const affectedButton = elements[1]!.querySelector("button")!;
    const launcher = dom.window.document.querySelector<HTMLButtonElement>("#launcher")!;
    affectedButton.focus();

    const session = collapseMessages(dom.window.document, elements.map((element, ordinal) => ({
      id: String(ordinal), element, ordinal, collapsed: false,
    })), { focusTarget: launcher });

    expect(session).not.toBeNull();
    expect(dom.window.document.activeElement).toBe(launcher);
    expect(elements.every(element => element.getAttribute(COLLAPSED_ATTRIBUTE) === "true")).toBe(true);
  });

  it("fails open when the focus target is unavailable", () => {
    const dom = new JSDOM(
      '<main><article><button>one</button></article><article><button>two</button></article></main>',
      { pretendToBeVisual: true },
    );
    Object.assign(globalThis, { window: dom.window, document: dom.window.document });
    dom.window.scrollBy = vi.fn();
    const elements = [...dom.window.document.querySelectorAll<HTMLElement>("article")];
    elements[0]!.querySelector("button")!.focus();
    const detached = dom.window.document.createElement("button");

    const session = collapseMessages(dom.window.document, elements.map((element, ordinal) => ({
      id: String(ordinal), element, ordinal, collapsed: false,
    })), { focusTarget: detached });

    expect(session).toBeNull();
    expect(elements.every(element => element.hasAttribute(COLLAPSED_ATTRIBUTE))).toBe(false);
  });
});
