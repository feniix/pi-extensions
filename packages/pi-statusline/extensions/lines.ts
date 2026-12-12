import { buildStatusLines, type StatuslineTheme } from "./format.js";
import { getCwdLabel, getRepoFallbackLabel } from "./session.js";
import type { StatuslinePalette, StatuslineSettings, StatuslineState } from "./types.js";

type StatuslineInput = {
  modelLabel: string;
  thinkingLabel: string;
  contextLabel: string;
  branchLabel: string;
  dirtyLabel: string;
  tokenLabel: string;
  repoLabel: string;
  cwdLabel: string;
  worktreeLabel: string;
  skillLabel: string;
};

export function getBranchLabel(branch: string | null | undefined): string {
  return `⎇ ${branch || "no git"}`;
}

export function getWorktreeLabel(directory: string | null, branch?: string | null): string {
  if (!directory) return "";
  return directory === branch ? "𖠰" : `𖠰 ${directory}`;
}

export function getDirtyLabel(dirtyCount: number): string {
  return `dirty: +${dirtyCount}`;
}

export function buildLines(
  cwd: string,
  state: StatuslineState,
  branchLabel: string | null,
  width?: number,
  palette: Partial<StatuslinePalette> = {},
  extensionStatuses: ReadonlyMap<string, string> = new Map(),
  theme?: StatuslineTheme,
  settings?: StatuslineSettings,
): string[] {
  const { ahead, behind } = state.gitSnapshot;
  const sync = settings?.showGitSync ? `${ahead ? ` ↑${ahead}` : ""}${behind ? ` ↓${behind}` : ""}` : "";
  const input: StatuslineInput = {
    modelLabel: state.modelLabel,
    thinkingLabel: state.thinkingLabel,
    contextLabel: state.contextLabel,
    branchLabel: getBranchLabel(branchLabel),
    dirtyLabel: getDirtyLabel(state.gitSnapshot.dirtyCount),
    tokenLabel: state.tokenLabel,
    repoLabel: state.gitSnapshot.repoName || getRepoFallbackLabel(cwd),
    cwdLabel: getCwdLabel(cwd),
    worktreeLabel: getWorktreeLabel(state.gitSnapshot.worktreeLabel, state.gitSnapshot.detached ? null : branchLabel),
    skillLabel: state.lastSkill ? `Skill: ${state.lastSkill}` : "",
  };

  return buildStatusLines(
    {
      ...input,
      syncLabel: sync,
      atRoot: cwd === state.gitSnapshot.root,
      pr: state.pr,
      expanded: state.expanded,
      provider: settings?.showProvider ? state.provider : undefined,
      accountLabel: settings?.showProvider ? state.accountLabel : undefined,
      hasGit: Boolean(state.gitSnapshot.repoName || branchLabel),
      warning: state.warning,
      costLabel: state.costLabel,
      extensionStatuses: [...extensionStatuses.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([, text]) =>
          text
            .replace(/[\r\n\t]/g, " ")
            .replace(/ +/g, " ")
            .trim(),
        )
        .filter(Boolean),
    },
    width,
    palette,
    theme,
  );
}
