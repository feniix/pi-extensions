import type { ThemeStyle } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import {
  buildStatusLines,
  formatCompactNumber,
  formatModelLabel,
  formatTokenPair,
  stripAnsi,
} from "../extensions/format.js";
import { claudePalette, defaultPalette } from "../extensions/palette.js";
import type { StatuslineLinesInput } from "../extensions/types.js";

const example = {
  expanded: true,
  modelLabel: "Model: Opus 5.5",
  thinkingLabel: "Thinking: high",
  contextLabel: "Ctx: 234K/400K (58%)",
  tokenLabel: "↑18K/↓4K",
  costLabel: "Cost: $1.23",
  branchLabel: "⎇ EVA-919-merge-guard-inline-fix",
  syncLabel: " ↑5 ↓2",
  dirtyLabel: "dirty: +0",
  worktreeLabel: "𖠰 review-2",
  pr: { number: 409, url: "https://github.com/example/project/pull/409", state: "OPEN", branch: "feature" },
  provider: "openai-codex",
  repoLabel: "project",
  cwdLabel: "cwd: ~/src/company/project/lib",
  skillLabel: "Skill: tdd",
  extensionStatuses: ["Ready"],
} satisfies StatuslineLinesInput;
const rows = (width: number, changes: Partial<StatuslineLinesInput> = {}) =>
  buildStatusLines({ ...example, ...changes }, width).map(stripAnsi);

describe("shared footer layout", () => {
  it("keeps independent row budgets, positions, and Claude colors", () => {
    expect(rows(160)).toEqual([
      "Model: Opus 5.5 | Thinking: high | Ctx: 234K/400K (58%) | ↑18K/↓4K | Cost: $1.23",
      "⎇ EVA-919-merge-guard-inline-fix ↑5 ↓2 | dirty: +0 | PR #409 | 𖠰 review-2",
      "Provider: openai-codex | project | cwd: ~/src/company/project/lib | Skill: tdd | Ready",
    ]);
    expect(claudePalette).toMatchObject({
      model: "#008787",
      repo: "#008787",
      thinking: "#875F87",
      branch: "#875F87",
      skill: "#875F87",
      context: "#5F5F5F",
      separators: "#5F5F5F",
      token: "#D7D7D7",
      dirty: "#D7D7D7",
      cost: "#5FAF00",
      open: "#5FAF00",
      merged: "#875FD7",
      closed: "#5F5F5F",
      cwd: "#87AFFF",
      worktree: "#005FD7",
      warning: "#D75F5F",
      provider: "#5F87AF",
    });
    expect(defaultPalette.provider).toBe("#D7875F");
    for (let width = 0; width <= 130; width++) {
      const lines = rows(width);
      expect(lines).toHaveLength(3);
      for (const line of lines) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
        expect(line).not.toMatch(/\.\.\.|\| $/);
      }
    }
  });
  it("collapses context, then sacrifices cost, thinking and tokens in order", () => {
    expect(rows(68)[0]).toBe("Model: Opus 5.5 | Thinking: high | Ctx: 58% | ↑18K/↓4K | Cost: $1.23");
    expect(rows(56)[0]).toBe("Model: Opus 5.5 | Thinking: high | Ctx: 58% | ↑18K/↓4K");
    expect(rows(40)[0]).toBe("Model: Opus 5.5 | Ctx: 58% | ↑18K/↓4K");
    expect(rows(28)[0]).toBe("Model: Opus 5.5 | Ctx: 58%");
    expect(rows(24, { modelLabel: "Model: Extremely long model name" })[0]).toMatch(/^Model: E.*… \| Ctx: 58%$/);
  });
  it("shortens the branch before sync and protects PR state and distinguishing checkout", () => {
    expect(rows(48)[1]).toMatch(/^⎇ EVA-919-.*… ↑5 ↓2 \| PR #409 \| 𖠰 review-2$/);
    expect(rows(46, { dirtyLabel: "dirty: +3" })[1]).toContain("PR #409 | 𖠰 review-2");
    const pr = { ...example.pr, fallback: true, state: "MERGED" as const, branch: "feature/this-is-a-long-name" };
    const input = { ...example, branchLabel: "⎇ dev", worktreeLabel: "", pr };
    const theme = { style: (text: string, style: ThemeStyle) => `[${style.fg}:${text}]` };
    expect(stripAnsi(buildStatusLines(input, 100, {}, theme)[1])).toContain(
      `[text:↗ ${pr.branch}: ][accent:PR #409 merged]`,
    );
    expect(rows(55, input)[1]).toMatch(/dirty: \+0 \| ↗ feat.*…: PR #409 merged$/);
    expect(rows(32, input)[1]).toBe("⎇ dev ↑5 ↓2 | ↗ PR #409 merged");
    for (let width = 1; width <= 80; width++) {
      const line = rows(width, input)[1];
      expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      expect(line).toContain("↗");
    }
  });
  it("keeps the branch visible without a PR even in a tiny pane", () => {
    expect(rows(8, { pr: undefined })[1]).toMatch(/^⎇ .*…$/);
    expect(rows(8, { pr: undefined, syncLabel: "" })[1]).toBe("⎇ EVA-9…");
  });
  it("uses space freed by dropping a field for the branch and model names", () => {
    expect(rows(46, { dirtyLabel: "dirty: +3" })[1]).toMatch(/^⎇ EVA-919-merge.*… ↑5 ↓2/);
    expect(rows(46, { modelLabel: "Model: OpenAI GPT-5.5" })[0]).toBe("Model: OpenAI GPT-5.5 | Ctx: 58% | ↑18K/↓4K");
  });
  it("keeps the sync suffix in the branch colour after cutting the name", () => {
    const theme = { style: (text: string, style: ThemeStyle) => (style.fg === "text" ? `[${text}]` : text) };
    const git = buildStatusLines(example, 48, {}, theme)[1];
    expect(git).toMatch(/\[⎇ EVA-919-.*… ↑5 ↓2\]/);
  });
  it("drops statuses first, shortens cwd and preserves a distinct directory", () => {
    expect(rows(72)[2]).toBe("Provider: openai-codex | project | cwd: …/project/lib | Skill: tdd");
    expect(rows(28)[2]).toBe("project | cwd: …/project/lib");
    expect(rows(48, { atRoot: true, cwdLabel: "cwd: ~/src/company/project" })[2]).toBe(
      "Provider: openai-codex | project | Skill: tdd",
    );
  });
});

describe("pi-statusline format helpers", () => {
  it("uses semantic theme colors and preserves only explicit concrete overrides", () => {
    const styles: ThemeStyle[] = [];
    let appearance = "dark";
    const theme = {
      style: (text: string, style: ThemeStyle) => {
        styles.push(style);
        return `${appearance}:${text}`;
      },
    };
    const input = {
      modelLabel: "Model: opus",
      thinkingLabel: "Thinking: high",
      contextLabel: "Ctx: 10%",
      branchLabel: "⎇ main",
      dirtyLabel: "dirty: +0",
      tokenLabel: "↑1/↓2",
      repoLabel: "repo",
      cwdLabel: "cwd: /tmp",
      worktreeLabel: "",
      skillLabel: "",
    };
    buildStatusLines(input, undefined, { model: "#112233" }, theme);
    expect(styles[0]?.fg).toEqual({ kind: "rgb", r: 17, g: 34, b: 51 });
    expect(styles).toContainEqual({ fg: "muted" });
    expect(styles).toContainEqual({ fg: "thinkingText" });
    appearance = "light";
    expect(buildStatusLines(input, undefined, {}, theme)[0]).toContain("light:Model: opus");
  });
  it("fits Unicode and ANSI text into terminal columns across resizes", () => {
    const input = {
      modelLabel: "Model: 模型🤖e\u0301",
      thinkingLabel: "Thinking: medium",
      contextLabel: "Ctx: 11.0%",
      branchLabel: "⎇ main",
      dirtyLabel: "dirty: +0",
      tokenLabel: "↑18.2k/↓14.2k",
      repoLabel: "\u001B[31m项目🤖\u001B[0m",
      cwdLabel: "cwd: /项目",
      worktreeLabel: "",
      skillLabel: "Skill: release",
    };
    for (const width of [0, 1, 2, 3, 7, 12, 20, 80, 200]) {
      const lines = buildStatusLines(input, width);
      expect(lines).toHaveLength(2);
      for (const line of lines) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
        expect(stripAnsi(line)).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
      }
    }
  });
  it("formats compact numbers", () => {
    expect(formatCompactNumber(999)).toBe("999");
    expect(formatCompactNumber(1_200)).toBe("1.2K");
    expect(formatCompactNumber(1_000_000)).toBe("1M");
  });

  it("formats token pairs", () => {
    expect(formatTokenPair(18_200, 14_200)).toBe("↑18.2K/↓14.2K");
  });

  it("leaves the window capacity to the context segment", () => {
    expect(formatModelLabel({ name: "Opus 4.6", contextWindow: 1_000_000 })).toBe("Model: Opus 4.6");
  });

  it("exposes the default palette", () => {
    expect(defaultPalette.model).toBe("#008787");
    expect(defaultPalette.cost).toBe("#5FAF00");
  });

  it("builds two colorized status lines", () => {
    const lines = buildStatusLines({
      modelLabel: "Model: Opus 4.6",
      thinkingLabel: "Thinking: medium",
      contextLabel: "Ctx: 11.0%",
      branchLabel: "⎇ main",
      dirtyLabel: "dirty: +0",
      tokenLabel: "↑18.2k/↓14.2k",
      repoLabel: "evie-platform",
      cwdLabel: "cwd: /tmp/repo",
      worktreeLabel: "𖠰 none",
      skillLabel: "Skill: release",
    });

    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("\u001B[");
    expect(stripAnsi(lines[0])).toContain("Thinking: medium");
    expect(stripAnsi(lines[1])).toContain("Skill: release");
    expect(stripAnsi(lines[1])).not.toContain("Act:");
  });
});
