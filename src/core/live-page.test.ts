import { describe, expect, it } from "vitest";
import {
  livePageDoc,
  pageKeyAccepted,
  shortenAddress,
} from "./live-page";

describe("stage 88: livePageDoc", () => {
  it("swaps each shared library in either quote style, with or without a version", () => {
    const cases: Array<[string, string]> = [
      [
        `<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>`,
        "../lib/chart.js",
      ],
      [
        `<script src='https://unpkg.com/chart.js@3.9.1/dist/chart.min.js'></script>`,
        "../lib/chart.js",
      ],
      [
        `<script src="https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js"></script>`,
        "../lib/chart.js",
      ],
      [
        `<script src="https://cdn.jsdelivr.net/npm/chart.js"></script>`,
        "../lib/chart.js",
      ],
      [
        `<script src="https://cdn.jsdelivr.net/npm/d3@7.9.0/dist/d3.min.js"></script>`,
        "../lib/d3.js",
      ],
      [`<script src='https://unpkg.com/d3@5'></script>`, "../lib/d3.js"],
      [
        `<script src="https://cdnjs.cloudflare.com/ajax/libs/d3/7.8.5/d3.min.js"></script>`,
        "../lib/d3.js",
      ],
      [`<script src="https://d3js.org/d3.v7.min.js"></script>`, "../lib/d3.js"],
      [`<script src="https://d3js.org/d3.min.js"></script>`, "../lib/d3.js"],
      [
        `<script src="https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4.3.5/dist/index.global.js"></script>`,
        "../lib/tailwind.js",
      ],
      [`<script src="https://cdn.tailwindcss.com"></script>`, "../lib/tailwind.js"],
      [
        `<script defer src="https://cdn.tailwindcss.com?plugins=forms"></script>`,
        "../lib/tailwind.js",
      ],
    ];
    for (const [html, expected] of cases) {
      const result = livePageDoc(html);
      expect(result.text, html).toMatch(new RegExp(`src=["']${expected.replace(/[.]/g, "\\.")}["']`));
      expect(result.missing, html).toEqual([]);
    }
  });

  it("drops integrity and crossorigin when swapping and leaves comments alone", () => {
    const html =
      `<!-- <script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script> -->` +
      `<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js" integrity="sha384-abc" crossorigin="anonymous"></script>`;
    const result = livePageDoc(html);
    expect(result.text).toContain("<!-- <script src=\"https://cdn.jsdelivr.net/npm/chart.js@4.4.1");
    expect(result.text).toContain('../lib/chart.js');
    expect(result.text).not.toContain("integrity");
    expect(result.text).not.toContain("crossorigin");
  });

  it("lists missing sites without repeats and leaves Google Fonts out", () => {
    const html = [
      `<script src="https://unpkg.com/other-lib.js"></script>`,
      `<script src="https://unpkg.com/other-lib-2.js"></script>`,
      `<link rel="stylesheet" href="https://${["fonts","googleapis","com"].join(".")}/css2?family=Inter">`,
      `<link rel="stylesheet" href="https://${["fonts","gstatic","com"].join(".")}/x.css">`,
      `<link rel="stylesheet" href="https://example.com/site.css">`,
      `<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>`,
    ].join("");
    const result = livePageDoc(html);
    expect(result.missing).toEqual(["unpkg.com", "example.com"]);
  });

  it("does not swap unknown chart versions or old d3 versions", () => {
    const html = `<script src="https://cdn.jsdelivr.net/npm/chart.js@2.9.4/dist/chart.min.js"></script>`;
    const result = livePageDoc(html);
    expect(result.text).toBe(html);
    expect(result.missing).toEqual(["cdn.jsdelivr.net"]);
    const oldD3 = `<script src="https://d3js.org/d3.v4.min.js"></script>`;
    expect(livePageDoc(oldD3).text).toBe(oldD3);
  });
});

describe("stage 88: page keys and link shortening", () => {
  it("accepts only the shortcuts the main view handles", () => {
    for (const key of ["n", "t", "k", ",", "w", "1", "9"]) {
      expect(pageKeyAccepted(key, true, false), key).toBe(key);
    }
    expect(pageKeyAccepted("[", true, true)).toBe("[");
    expect(pageKeyAccepted("]", true, true)).toBe("]");
    expect(pageKeyAccepted("{", true, true)).toBe("[");
    expect(pageKeyAccepted("n", true, true)).toBeNull();
    expect(pageKeyAccepted("c", true, false)).toBeNull();
    expect(pageKeyAccepted("n", false, false)).toBeNull();
    expect(pageKeyAccepted("0", true, false)).toBeNull();
  });

  it("shortens long addresses in the middle and keeps the site name", () => {
    const url = `https://example.com/${"path/".repeat(30)}end?q=${"x".repeat(40)}`;
    const short = shortenAddress(url, 60);
    expect(short.length).toBeLessThanOrEqual(60);
    expect(short.startsWith("https://example.com/")).toBe(true);
    expect(short).toContain("…");
    expect(short.endsWith(url.slice(-8))).toBe(true);
    expect(shortenAddress("https://example.com/a", 60)).toBe("https://example.com/a");
  });
});
