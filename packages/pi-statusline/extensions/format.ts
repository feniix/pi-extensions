import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import {
  getCapabilities,
  getTerminalColorMode,
  hyperlink,
  parseColor,
  stripTerminalSequences,
  styleText,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { defaultPalette } from "./palette.js";
import type { MinimalModel, StatuslineLinesInput, StatuslinePalette } from "./types.js";

type SegmentColor = keyof StatuslinePalette;

type StyledSegment = {
  text: string;
  color?: SegmentColor;
  href?: string;
  suffix?: string;
};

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
  activity: "success",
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

function truncatePlainText(text: string, width: number): string {
  return truncateToWidth(text, width, width <= 3 ? ".".repeat(Math.max(0, width)) : "...");
}

function buildStyledLine(
  segments: StyledSegment[],
  width?: number,
  palette: Partial<StatuslinePalette> = {},
  theme?: StatuslineTheme,
): string {
  if (width !== undefined && width <= 0) {
    return "";
  }

  const rendered: string[] = [];
  let usedWidth = 0;

  for (const [index, segment] of segments.entries()) {
    const isFirst = index === 0;
    const separator = isFirst ? "" : " | ";
    const separatorWidth = separator.length;
    const fullText = segment.text + (segment.suffix ?? "");
    const segmentWidth = visibleWidth(fullText);

    if (width === undefined) {
      if (!isFirst) {
        rendered.push(colorize(separator, "separators", palette, theme));
      }
      rendered.push(segment.color ? colorize(fullText, segment.color, palette, theme) : fullText);
      continue;
    }

    const availableWidth = width - usedWidth;
    if (availableWidth <= 0) {
      break;
    }

    if (!isFirst) {
      if (availableWidth < separatorWidth) {
        rendered.push(truncatePlainText(separator, availableWidth));
        break;
      }
      rendered.push(colorize(separator, "separators", palette, theme));
      usedWidth += separatorWidth;
    }

    const segmentAvailableWidth = width - usedWidth;
    if (segmentAvailableWidth <= 0) {
      break;
    }

    const needsTruncation = segmentWidth > segmentAvailableWidth;
    const nextText = needsTruncation ? truncatePlainText(fullText, segmentAvailableWidth) : fullText;
    const linkLabel = segment.suffix && nextText.startsWith(segment.text) ? segment.text : nextText;
    const styled = segment.color ? colorize(linkLabel, segment.color, palette, theme) : linkLabel;
    rendered.push(
      segment.href && getCapabilities().hyperlinks ? hyperlink(styled, segment.href) : styled,
      nextText.slice(linkLabel.length),
    );
    usedWidth += visibleWidth(nextText);

    if (needsTruncation) {
      break;
    }
  }

  return rendered.join("");
}

export function buildStatusLines(
  input: StatuslineLinesInput,
  width?: number,
  palette: Partial<StatuslinePalette> = {},
  theme?: StatuslineTheme,
): string[] {
  const firstSegments: StyledSegment[] = [
    { text: input.modelLabel, color: "model" },
    { text: input.thinkingLabel, color: "thinking" },
    { text: input.contextLabel, color: input.warning ? "warning" : "context" },
  ];
  const git: StyledSegment[] =
    input.hasGit === false
      ? []
      : [
          { text: input.branchLabel, color: "branch" },
          { text: input.dirtyLabel, color: "dirty" },
        ];
  if (input.pr) {
    const { state, number, url } = input.pr;
    const color = state === "OPEN" ? "open" : state === "MERGED" ? "merged" : "closed";
    const suffix = input.pr.fallback ? ` (${stripAnsi(truncateToWidth(input.pr.branch, 32, "…"))})` : "";
    git.push({ text: `PR #${number}${color === "open" ? "" : ` ${color}`}`, color, href: url, suffix });
  }
  if (!input.expanded) firstSegments.push(...git);
  firstSegments.push({ text: input.tokenLabel, color: "token" });
  if (input.costLabel) firstSegments.push({ text: input.costLabel, color: "cost" });
  const statusSegments: StyledSegment[] = (input.extensionStatuses ?? []).map((text) => ({ text }));
  const environment: StyledSegment[] = [];
  if (input.provider) environment.push({ text: `Provider: ${input.provider}`, color: "provider" });
  if (input.hasGit !== false) environment.push({ text: input.repoLabel, color: "repo" });
  const cwd: StyledSegment = { text: input.cwdLabel.replace(/[\r\n\t]/g, " "), color: "cwd" };
  environment.push(cwd);
  if (input.hasGit !== false)
    (input.expanded ? git : environment).push({ text: input.worktreeLabel, color: "worktree" });
  environment.push({ text: input.skillLabel, color: "skill" });
  const activity: StyledSegment[] = [{ text: input.activityLabel, color: "activity" }, ...statusSegments];
  const secondSegments = [...environment, ...activity];
  const fits = (segments: StyledSegment[]) =>
    width === undefined || visibleWidth(segments.map(({ text, suffix }) => text + (suffix ?? "")).join(" | ")) <= width;
  const line1 = buildStyledLine(
    fits(firstSegments)
      ? firstSegments
      : [...firstSegments.slice(2, 3), ...firstSegments.slice(0, 2), ...firstSegments.slice(3)],
    width,
    palette,
    theme,
  );
  const narrow = !fits(secondSegments);
  if (narrow) cwd.text = cwd.text.replace(/^cwd: .+[\\/]/, "cwd: …/");
  const line2 = buildStyledLine(narrow ? [...activity, ...environment] : secondSegments, width, palette, theme);

  return input.expanded && git.length ? [line1, buildStyledLine(git, width, palette, theme), line2] : [line1, line2];
}
