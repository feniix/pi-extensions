import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import {
  getCapabilities,
  getTerminalColorMode,
  hyperlink,
  parseColor,
  stripTerminalSequences,
  styleText,
} from "@earendil-works/pi-tui";
import { layoutRows, separator } from "./layout.js";
import { defaultPalette } from "./palette.js";
import type { MinimalModel, StatuslineLinesInput, StatuslinePalette } from "./types.js";

type SegmentColor = keyof StatuslinePalette;

export type StatuslineTheme = Pick<Theme, "style">;
const themeColors: Record<SegmentColor, ThemeColor> = {
  background: "text",
  model: "accent",
  repo: "accent",
  thinking: "thinkingText",
  skill: "accent",
  context: "muted",
  branch: "text",
  dirty: "warning",
  token: "dim",
  separators: "dim",
  cwd: "muted",
  worktree: "accent",
  provider: "accent",
  warning: "error",
  cost: "success",
  open: "success",
  merged: "accent",
  closed: "dim",
};

export function formatCompactNumber(value: number): string {
  const absValue = Math.abs(value);
  if (absValue >= 1_000_000) {
    return `${Number((value / 1_000_000).toFixed(1))}M`;
  }
  if (absValue >= 1_000) {
    return `${Number((value / 1_000).toFixed(1))}K`;
  }
  return String(value);
}

export function formatTokenPair(input: number, output: number): string {
  return `↑${formatCompactNumber(input)}/↓${formatCompactNumber(output)}`;
}

export function formatModelLabel(model?: MinimalModel): string {
  return `Model: ${model?.name?.trim() || model?.id?.trim() || "none"}`;
}

export function stripAnsi(text: string): string {
  return stripTerminalSequences(text);
}

export function colorize(
  text: string,
  color: SegmentColor,
  palette: Partial<StatuslinePalette> = {},
  theme?: StatuslineTheme,
): string {
  const override = palette[color];
  if (theme) {
    return theme.style(text, { fg: override ? parseColor(override) : themeColors[color] });
  }
  return styleText(text, { fg: parseColor(override ?? defaultPalette[color]) }, getTerminalColorMode());
}

export function buildStatusLines(
  input: StatuslineLinesInput,
  width?: number,
  palette: Partial<StatuslinePalette> = {},
  theme?: StatuslineTheme,
): string[] {
  // Apply links only after fitting. The fallback branch and separators are never clickable.
  return layoutRows(input, width).map((row) =>
    row
      .map(({ text, color, href, prefix, suffix }, index) => {
        const divider = index ? colorize(separator, "separators", palette, theme) : "";
        const source = prefix ? colorize(prefix, "branch", palette, theme) : "";
        const value = text + (suffix ?? "");
        const styled = color ? colorize(value, color, palette, theme) : value;
        const label = href && width !== undefined && getCapabilities().hyperlinks ? hyperlink(styled, href) : styled;
        return divider + source + label;
      })
      .join(""),
  );
}
