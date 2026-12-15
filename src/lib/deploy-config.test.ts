// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import nextConfig, { securityHeaders } from "../../next.config";

const root = path.resolve(__dirname, "../..");
const vercel = JSON.parse(readFileSync(path.join(root, "vercel.json"), "utf8")) as {
  buildCommand: string;
  crons: { path: string; schedule: string }[];
};
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
  scripts: Record<string, string>;
};

describe("vercel.json", () => {
  it("builds with the vercel-build script, which migrates and seeds before building", () => {
    expect(vercel.buildCommand).toBe("npm run vercel-build");
    const script = pkg.scripts["vercel-build"];
    expect(script).toBeDefined();
    const steps = script!.split("&&").map((step) => step.trim());
    expect(steps).toEqual([
      "prisma generate",
      "prisma migrate deploy",
      "prisma db seed",
      "next build",
    ]);
  });

  it.each(vercel.crons)("schedules $path, which exists as a GET route", ({ path: route }) => {
    const file = path.join(root, "src/app", route, "route.ts");
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8")).toMatch(/export (async function|const) GET\b/);
  });

  it("runs crons at most daily (the Vercel Hobby limit)", () => {
    for (const { schedule } of vercel.crons) {
      const [minute, hour] = schedule.split(" ");
      expect(minute).toMatch(/^\d+$/);
      expect(hour).toMatch(/^\d+$/);
    }
  });
});

describe("next.config security headers", () => {
  it("applies the baseline headers to every path", async () => {
    const rules = await nextConfig.headers!();
    expect(rules).toEqual([{ source: "/:path*", headers: [...securityHeaders] }]);
    expect(Object.fromEntries(securityHeaders.map(({ key, value }) => [key, value]))).toMatchObject(
      {
        "X-Frame-Options": "DENY",
        "X-Content-Type-Options": "nosniff",
      },
    );
  });
});
