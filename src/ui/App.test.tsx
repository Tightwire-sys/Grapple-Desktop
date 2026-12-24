// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import App from "./App";
import { getAppInfo } from "../ipc/app";

vi.mock("../ipc/app", () => ({ getAppInfo: vi.fn() }));

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(getAppInfo).mockResolvedValue({ name: "Grapple", version: "0.1.0" });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function topTabs() {
  return within(screen.getByRole("tablist", { name: "Tabs" }));
}

describe("App shell", () => {
  it("shows Home in the top bar and no wordmark", () => {
    render(<App />);
    expect(screen.getByRole("tab", { name: "Home" })).toBeTruthy();
    expect(document.querySelector(".shell-wordmark")).toBeNull();
    expect(document.querySelector(".rd-home")).toBeTruthy();
  });

  it("has exactly one tab, Home, selected", () => {
    render(<App />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(1);
    const tab = tabs[0];
    expect(tab?.getAttribute("aria-label")).toBe("Home");
    expect(tab?.getAttribute("aria-selected")).toBe("true");
  });

  it("gives Home no close button", () => {
    render(<App />);
    const tab = screen.getByRole("tab", { name: "Home" });
    expect(tab.querySelector("button")).toBeNull();
  });

  it("still renders, without a version, when getAppInfo rejects", async () => {
    vi.mocked(getAppInfo).mockRejectedValue(new Error("no bridge"));
    render(<App />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.querySelector(".rd-home")).toBeTruthy();
    expect(screen.queryByText(/^v\d/)).toBeNull();
  });
});

describe("closing tabs", () => {
  it("closes the active tab with Cmd+W but never closes Home", () => {
    render(<App />);
    fireEvent.keyDown(window, { key: "w", metaKey: true });
    expect(screen.getByRole("tab", { name: "Home" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const top = topTabs();
    const tab = top.getByRole("tab", { name: "New chat" });
    expect(tab.getAttribute("aria-selected")).toBe("true");

    fireEvent.keyDown(window, { key: "w", metaKey: true });
    expect(top.queryByRole("tab", { name: "New chat" })).toBeNull();
    expect(top.getByRole("tab", { name: "Home" }).getAttribute("aria-selected")).toBe("true");
  });

  it("closes the tab that is active after the tabs changed", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    expect(screen.getByRole("tab", { name: "New tab" }).getAttribute("aria-selected")).toBe(
      "true",
    );

    fireEvent.click(screen.getByRole("tab", { name: "New chat" }));
    fireEvent.keyDown(window, { key: "w", metaKey: true });

    expect(screen.queryByRole("tab", { name: "New chat" })).toBeNull();
    expect(screen.getByRole("tab", { name: "New tab" })).toBeTruthy();
  });

  it("closes a tab on a middle click", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const top = topTabs();
    const tab = top.getByRole("tab", { name: "New chat" });

    fireEvent(tab, new MouseEvent("auxclick", { bubbles: true, button: 1 }));

    expect(top.queryByRole("tab", { name: "New chat" })).toBeNull();
  });

  it("gives the close control a full-size target", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    const top = topTabs();
    const close = top.getByRole("button", { name: "Close New chat" });
    expect(close.classList.contains("rd-tab-close")).toBe(true);
  });
});
