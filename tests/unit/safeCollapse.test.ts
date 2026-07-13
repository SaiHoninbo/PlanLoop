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

    session!.restore();
    expect(element.getAttribute(COLLAPSED_ATTRIBUTE)).toBeNull();
  });

  it("disposes an old conversation control without restoring detached content", () => {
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
    expect(dom.window.document.querySelector("[data-planloop-companion-restore-control-v1]")).toBeNull();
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
    expect(session?.revealMessageForNavigation("missing")).toBe("NOT_FOUND");
  });
});
it("moves focus out of any affected proposal, not only the first",()=>{const dom=new JSDOM('<main><article><button>one</button></article><article><button>two</button></article><textarea></textarea></main>',{pretendToBeVisual:true});Object.assign(globalThis,{window:dom.window,document:dom.window.document});dom.window.scrollBy=vi.fn();const elements=[...dom.window.document.querySelectorAll<HTMLElement>("article")],button=elements[1]!.querySelector("button")!;button.focus();const session=collapseMessages(dom.window.document,elements.map((element,ordinal)=>({id:String(ordinal),element,ordinal,collapsed:false})));expect(session).not.toBeNull();expect(dom.window.document.activeElement).not.toBe(button);});
