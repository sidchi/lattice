import { readFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";

import type { Budgets } from "./budgets";

/**
 * Bundle sizes from a finished `next build`, for the budget in `perf/budgets.json`
 * (roadmap item 19).
 *
 * "First-load" for a route is what a cold visitor downloads to render and hydrate it: the
 * root layout's chunks (framework, webpack runtime, `main-app`) plus the route's own. Both
 * come from `.next/app-build-manifest.json`. The `nomodule` polyfills are left out because
 * every browser that can run the app skips them. Sizes are gzip level 9 of each file, summed;
 * a CDN usually serves brotli, which is smaller, so the budget is conservative.
 */

export type AppBuildManifest = { pages: Record<string, string[]> };

export type RouteSize = {
  /** The route as users type it: `/history`, `/practice/[id]`. */
  route: string;
  jsBytes: number;
  cssBytes: number;
  files: string[];
};

const ROOT_LAYOUT = "/layout";
const PAGE_SUFFIX = "/page";

/** `/history/page` → `/history`, `/page` → `/`. Entries that are not pages (routes, layouts) → null. */
export function routeOfPageEntry(entry: string): string | null {
  if (entry !== PAGE_SUFFIX && !entry.endsWith(PAGE_SUFFIX)) return null;
  return entry.slice(0, -PAGE_SUFFIX.length) || "/";
}

export function gzipSize(contents: Buffer): number {
  return gzipSync(contents, { level: 9 }).length;
}

/**
 * Measures every page in the manifest. `read` returns a built file's bytes by its path
 * relative to the build directory; it is a parameter so tests need no build.
 */
export function measureRoutes(
  manifest: AppBuildManifest,
  read: (file: string) => Buffer,
): RouteSize[] {
  const shared = manifest.pages[ROOT_LAYOUT] ?? [];
  const cache = new Map<string, number>();
  const size = (file: string) => {
    let bytes = cache.get(file);
    if (bytes === undefined) cache.set(file, (bytes = gzipSize(read(file))));
    return bytes;
  };

  const sizes: RouteSize[] = [];
  for (const [entry, own] of Object.entries(manifest.pages)) {
    const route = routeOfPageEntry(entry);
    if (route === null) continue;
    const files = [...new Set([...shared, ...own])];
    const sum = (extension: string) =>
      files
        .filter((file) => file.endsWith(extension))
        .reduce((total, file) => total + size(file), 0);
    sizes.push({ route, jsBytes: sum(".js"), cssBytes: sum(".css"), files });
  }
  return sizes.sort((a, b) => a.route.localeCompare(b.route));
}

export function measureBuild(buildDir: string): RouteSize[] {
  const manifest = JSON.parse(
    readFileSync(path.join(buildDir, "app-build-manifest.json"), "utf8"),
  ) as AppBuildManifest;
  return measureRoutes(manifest, (file) => readFileSync(path.join(buildDir, file)));
}

export type BudgetRow = RouteSize & {
  jsBudget: number;
  cssBudget: number;
  ok: boolean;
};

export function checkBudgets(sizes: RouteSize[], budgets: Budgets["bundle"]): BudgetRow[] {
  return sizes.map((size) => {
    const jsBudget = budgets.routes.overrides[size.route] ?? budgets.routes.default;
    const cssBudget = budgets.css;
    return {
      ...size,
      jsBudget,
      cssBudget,
      ok: size.jsBytes <= jsBudget && size.cssBytes <= cssBudget,
    };
  });
}

/** Budget overrides that name a route the build no longer has: they would silently never apply. */
export function staleOverrides(sizes: RouteSize[], budgets: Budgets["bundle"]): string[] {
  const routes = new Set(sizes.map((size) => size.route));
  return Object.keys(budgets.routes.overrides).filter((route) => !routes.has(route));
}

const kb = (bytes: number) => `${(bytes / 1000).toFixed(1)} kB`;

/** A Markdown table, for the terminal and the CI job summary. */
export function formatReport(rows: BudgetRow[]): string {
  const lines = [
    "| Route | JS (gzip) | JS budget | CSS (gzip) | CSS budget | |",
    "| --- | ---: | ---: | ---: | ---: | --- |",
    ...rows.map(
      (row) =>
        `| \`${row.route}\` | ${kb(row.jsBytes)} | ${kb(row.jsBudget)} | ${kb(row.cssBytes)} | ${kb(row.cssBudget)} | ${row.ok ? "ok" : "**over budget**"} |`,
    ),
  ];
  return `${lines.join("\n")}\n`;
}
