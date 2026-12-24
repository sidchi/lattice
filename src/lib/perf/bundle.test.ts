// @vitest-environment node
import { randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import { loadBudgets } from "./budgets";
import {
  type AppBuildManifest,
  checkBudgets,
  formatReport,
  gzipSize,
  measureRoutes,
  routeOfPageEntry,
  staleOverrides,
} from "./bundle";

/** Incompressible bytes, so a file's gzip size is predictable (a little over its length). */
const files: Record<string, Buffer> = {
  "static/chunks/framework.js": randomBytes(4_000),
  "static/chunks/main-app.js": randomBytes(1_000),
  "static/css/app.css": randomBytes(500),
  "static/chunks/app/history/page.js": randomBytes(2_000),
  "static/chunks/app/practice/[id]/page.js": randomBytes(6_000),
};
const read = (file: string) => files[file] ?? Buffer.alloc(0);

const manifest: AppBuildManifest = {
  pages: {
    "/layout": ["static/chunks/framework.js", "static/chunks/main-app.js", "static/css/app.css"],
    "/history/page": [
      "static/chunks/framework.js",
      "static/chunks/main-app.js",
      "static/css/app.css",
      "static/chunks/app/history/page.js",
    ],
    "/practice/[id]/page": ["static/chunks/app/practice/[id]/page.js"],
    "/page": [],
    "/api/health/route": ["static/chunks/framework.js"],
  },
};

describe("routeOfPageEntry", () => {
  it.each([
    ["/page", "/"],
    ["/history/page", "/history"],
    ["/practice/[id]/page", "/practice/[id]"],
    ["/api/health/route", null],
    ["/layout", null],
    ["/questions/[slug]/not-found", null],
  ])("%s → %s", (entry, route) => {
    expect(routeOfPageEntry(entry)).toBe(route);
  });
});

describe("measureRoutes", () => {
  const sizes = measureRoutes(manifest, read);
  const byRoute = Object.fromEntries(sizes.map((size) => [size.route, size]));

  it("measures pages only, in route order", () => {
    expect(sizes.map((size) => size.route)).toEqual(["/", "/history", "/practice/[id]"]);
  });

  it("adds the root layout's files to each page's own and counts a file once", () => {
    const framework = gzipSize(files["static/chunks/framework.js"]!);
    const main = gzipSize(files["static/chunks/main-app.js"]!);
    const history = gzipSize(files["static/chunks/app/history/page.js"]!);
    expect(byRoute["/history"]!.jsBytes).toBe(framework + main + history);
    expect(byRoute["/history"]!.files).toHaveLength(4);
    expect(byRoute["/"]!.jsBytes).toBe(framework + main);
  });

  it("reports CSS separately from JavaScript", () => {
    expect(byRoute["/history"]!.cssBytes).toBe(gzipSize(files["static/css/app.css"]!));
    expect(byRoute["/history"]!.jsBytes).not.toBe(0);
  });

  it("grows with a route's own chunks", () => {
    expect(byRoute["/practice/[id]"]!.jsBytes).toBeGreaterThan(byRoute["/history"]!.jsBytes);
  });
});

describe("checkBudgets", () => {
  const sizes = measureRoutes(manifest, read);
  const budget = (jsDefault: number, overrides: Record<string, number> = {}, css = 10_000) => ({
    routes: { default: jsDefault, overrides },
    css,
  });

  it("passes when every route is within budget", () => {
    expect(checkBudgets(sizes, budget(100_000)).every((row) => row.ok)).toBe(true);
  });

  it("flags only the routes over the default", () => {
    const rows = checkBudgets(sizes, budget(9_000));
    expect(rows.filter((row) => !row.ok).map((row) => row.route)).toEqual(["/practice/[id]"]);
  });

  it("lets an override raise a single route", () => {
    const rows = checkBudgets(sizes, budget(9_000, { "/practice/[id]": 20_000 }));
    expect(rows.every((row) => row.ok)).toBe(true);
    expect(rows.find((row) => row.route === "/practice/[id]")!.jsBudget).toBe(20_000);
  });

  it("fails on CSS even when the JavaScript fits", () => {
    const rows = checkBudgets(sizes, budget(100_000, {}, 100));
    expect(rows.find((row) => row.route === "/history")!.ok).toBe(false);
  });

  it("names overrides that match no route", () => {
    expect(staleOverrides(sizes, budget(1, { "/history": 1, "/gone": 1 }))).toEqual(["/gone"]);
  });
});

describe("formatReport", () => {
  it("renders a Markdown table with the verdict per route", () => {
    const rows = checkBudgets(measureRoutes(manifest, read), {
      routes: { default: 9_000, overrides: {} },
      css: 10_000,
    });
    const report = formatReport(rows);
    expect(report).toContain("| Route | JS (gzip) |");
    expect(report).toMatch(/`\/history` \|.*\| ok \|/);
    expect(report).toMatch(/`\/practice\/\[id\]` \|.*\*\*over budget\*\* \|/);
  });
});

describe("perf/budgets.json", () => {
  it("parses, and its overrides are above the default they override", () => {
    const { bundle, queries } = loadBudgets();
    for (const limit of Object.values(bundle.routes.overrides)) {
      expect(limit).toBeGreaterThan(bundle.routes.default);
    }
    expect(queries.historyFiltered).toBeGreaterThanOrEqual(queries.history);
  });
});
