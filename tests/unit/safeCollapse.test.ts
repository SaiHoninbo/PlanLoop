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
});
it("moves focus out of any affected proposal, not only the first",()=>{const dom=new JSDOM('<main><article><button>one</button></article><article><button>two</button></article><textarea></textarea></main>',{pretendToBeVisual:true});Object.assign(globalThis,{window:dom.window,document:dom.window.document});dom.window.scrollBy=vi.fn();const elements=[...dom.window.document.querySelectorAll<HTMLElement>("article")],button=elements[1]!.querySelector("button")!;button.focus();const session=collapseMessages(dom.window.document,elements.map((element,ordinal)=>({id:String(ordinal),element,ordinal,collapsed:false})));expect(session).not.toBeNull();expect(dom.window.document.activeElement).not.toBe(button);});
