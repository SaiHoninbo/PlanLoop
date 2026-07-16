import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import { createRouteObserver } from "../../src/content/chatgpt/routeObserver.js";

describe("ChatGPT SPA route observer", () => {
  it("detects pushState conversation switches that do not emit popstate", () => {
    vi.useFakeTimers();
    const dom = new JSDOM("<!doctype html>", {
      url: "https://chatgpt.com/c/first",
    });
    const onRouteChange = vi.fn();
    const stop = createRouteObserver(dom.window, onRouteChange, 50);

    dom.window.history.pushState({}, "", "/c/second");
    expect(onRouteChange).not.toHaveBeenCalled();

    vi.advanceTimersByTime(50);
    expect(onRouteChange).toHaveBeenCalledTimes(1);

    stop();
    vi.useRealTimers();
    dom.window.close();
  });
});
