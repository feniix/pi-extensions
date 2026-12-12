import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { TerminalSession } from "./terminal-harness.js";

let session: TerminalSession | undefined;
const modes = ["fullscreen", "regular"] as const;
const themes = ["dark", "light"] as const;
const cases = modes.flatMap((mode) => themes.map((theme) => ({ mode, theme })));

afterEach(async () => {
  await session?.close();
  session = undefined;
});

it.each(modes)("renders expanded linked PRs across resizes in %s mode", async (mode) => {
  session = await TerminalSession.start({ mode, theme: "dark", expanded: true, name: "expanded" });
  await session.waitFor("expanded footer", () => session?.footer(3)[1]?.includes("PR #142") ?? false);
  expect(session.footer(3)[2]).toContain("Provider: statusline-smoke");
  expect(session.footer(3).join("\n")).not.toMatch(/Act:|Skill:|𖠰/);
  expect(session.hasPRLink()).toBe(true);
  expect(session.screen().join("\n")).not.toContain("github.com");
  await session.resize(40);
  await session.waitFor("narrow expanded", () => session?.footer(3)[0]?.includes("Ctx: 0%") ?? false);
  expect(session.footer(3)[0]).toMatch(/^Model:/);
  expect(session.footer(3)[1]).toContain("⎇ smoke | dirty: +0 | PR #142");
  expect(session.footer(3)[2]).toContain("repo");
});

it.each(cases)("renders the local statusline using workspace pi: $mode / $theme", async (options) => {
  session = await TerminalSession.start({ ...options, name: "startup" });
  await session.waitFor(
    "startup footer",
    (screen) => screen.includes("Model: Smoke Model") && screen.includes("⎇ smoke"),
  );
  expect(session.version).toMatch(/^1\./);
  expect(session.footer()).toHaveLength(2);
});

it.each(cases)("reflows narrow and wide terminal columns: $mode / $theme", async (options) => {
  session = await TerminalSession.start({ ...options, name: "resize" });
  await session.waitFor("startup", (screen) => screen.includes("⎇ smoke"));
  for (const width of [80, 40, 20, 120, 140]) {
    await session.resize(width);
    await session.waitFor(`width-${width}`, () => {
      const footer = session?.footer() ?? [];
      return (
        footer.length === 2 &&
        footer[0].startsWith("Model:") &&
        footer[0].includes("Ctx:") &&
        footer[1].includes("repo") &&
        (width > 80 ? footer[0].includes("Thinking: medium") : footer[0].includes("Ctx: 0%"))
      );
    });
    expect(session.footer()).toHaveLength(2);
    expect(session.footer().join("\n")).not.toMatch(/Act:|Skill: none|\.\.\./);
  }
});

it.each(cases)("preserves Unicode statuses and removes them: $mode / $theme", async (options) => {
  session = await TerminalSession.start({ ...options, name: "statuses" });
  await session.waitFor("startup", (screen) => screen.includes("⎇ smoke"));
  await session.command("/smoke-status");
  await session.waitFor("statuses", (screen) => screen.includes("SMOKE READY") && screen.includes("SECOND STATUS"));
  expect(session.footer()[1]).toContain("🧪 项目 é — SMOKE READY");
  expect(session.cellWidth("🧪")).toBe(2);
  await session.resize(40);
  await session.waitFor("statuses dropped", () =>
    Boolean(session?.footer()[1]?.includes("repo") && !session.footer()[1].includes("🧪")),
  );
  await session.resize(140);
  await session.waitFor("statuses returned", () => session?.footer()[1]?.includes("🧪") ?? false);
  await session.command("/smoke-clear");
  await session.waitFor(
    "statuses-cleared",
    (screen) => !screen.includes("SMOKE READY") && !screen.includes("SECOND STATUS"),
  );
});

it.each(cases)("leaves prompts to Pi and refreshes thinking: $mode / $theme", async (options) => {
  session = await TerminalSession.start({ ...options, name: "lifecycle" });
  await session.waitFor("startup", (screen) => screen.includes("⎇ smoke"));
  await session.command("/smoke-prompt");
  await session.waitFor("waiting", (screen) => screen.includes("SMOKE CONFIRM") && !screen.includes("Act:"));
  session.key("\x1b");
  await session.waitFor("dismissed", (screen) => screen.includes("⎇ smoke") && !screen.includes("SMOKE CONFIRM"));
  await session.command("/smoke-thinking");
  await session.waitFor("thinking", (screen) => screen.includes("Thinking: high"));
  expect(session.footer()[0]).toContain("↑0/↓0");
});

it.each(cases)("normalizes multiline statuses into the footer: $mode / $theme", async (options) => {
  session = await TerminalSession.start({ ...options, name: "multiline" });
  await session.waitFor("startup", (screen) => screen.includes("⎇ smoke"));
  await session.command("/smoke-multiline");
  await session.waitFor("multiline", () => session?.footer()[1]?.includes("MULTILINE SECOND DONE") ?? false);
  expect(session.footer()).toHaveLength(2);
  expect(session.screen().filter((line) => line.includes("MULTILINE SECOND DONE"))).toHaveLength(1);
  await session.resize(40);
  await session.waitFor("narrow multiline status dropped", () =>
    Boolean(session?.footer()[1]?.includes("repo") && !session.footer()[1].includes("MULTILINE")),
  );
});

it.each(modes)("uses distinct native dark/light footer colors in %s mode", async (mode) => {
  const colors: number[] = [];
  for (const theme of themes) {
    session = await TerminalSession.start({ mode, theme, name: "palette" });
    await session.waitFor("startup", (screen) => screen.includes("Model: Smoke Model"));
    const color = session.modelColor();
    expect(color?.rgb).toBe(true);
    expect(color?.value).toBeTypeOf("number");
    if (color) colors.push(color.value);
    await session.close();
    session = undefined;
  }
  expect(colors).toHaveLength(2);
  expect(colors[0]).not.toBe(colors[1]);
});

it("rejects an attempted model request instead of silently invoking a real provider", async () => {
  session = await TerminalSession.start({ mode: "fullscreen", theme: "dark", name: "request-guard" });
  await session.waitFor("startup", (screen) => screen.includes("⎇ smoke"));
  await session.command("Deliberate smoke guard probe");
  await expect(session.waitFor("request-guard", () => false)).rejects.toThrow("Unexpected runtime error");
  expect(session.modelRequestAttempted()).toBe(true);
});

it("fails bounded screen waits and saves readable screen and ANSI evidence", async () => {
  session = await TerminalSession.start({ mode: "fullscreen", theme: "dark", name: "timeout-artifacts" });
  await session.waitFor("startup", (screen) => screen.includes("⎇ smoke"));
  await expect(session.waitFor("deliberate-timeout", () => false, 100)).rejects.toThrow("Timed out");
  const directory = resolve(import.meta.dirname, "../../../../coverage/terminal/fullscreen-dark/timeout-artifacts");
  expect(await readFile(join(directory, "FAILED-deliberate-timeout.txt"), "utf8")).toContain("Model: Smoke Model");
  expect(await readFile(join(directory, "terminal.ansi"), "utf8")).toContain("\u001B[");
});
