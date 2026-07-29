import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { captureSelectedContext } from "../../src/content/chatgpt/selectedContextCapture.js";

function selectedDocument(text: string, url = "https://chatgpt.com/c/example"): Document {
  const dom = new JSDOM(`<main><p id="selected">${text}</p></main>`, { url });
  const paragraph = dom.window.document.querySelector("#selected")!;
  const range = dom.window.document.createRange();
  range.selectNodeContents(paragraph);
  dom.window.getSelection()!.removeAllRanges();
  dom.window.getSelection()!.addRange(range);
  return dom.window.document;
}

describe("selected context capture", () => {
  it("reads only the explicit window selection", () => {
    const document = selectedDocument("Selected answer");
    expect(captureSelectedContext(document)).toEqual({ ok: true, text: "Selected answer" });
  });

  it("rejects an empty selection", () => {
    const dom = new JSDOM("<main>Visible conversation</main>", { url: "https://chatgpt.com/c/example" });
    expect(captureSelectedContext(dom.window.document)).toEqual({ ok: false, code: "EMPTY_SELECTION" });
  });

  it("rejects unsupported pages before reading selection", () => {
    const document = selectedDocument("Private text", "https://example.com/page");
    expect(captureSelectedContext(document)).toEqual({ ok: false, code: "UNSUPPORTED_PAGE" });
  });

  it("fails closed when the selected text exceeds the limit", () => {
    const document = selectedDocument("x".repeat(50_001));
    expect(captureSelectedContext(document)).toEqual({ ok: false, code: "SELECTION_TOO_LARGE" });
  });
});
