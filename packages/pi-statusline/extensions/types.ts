export interface TokenTotals {
  input: number;
  output: number;
}

export interface UsageTotals extends TokenTotals {
  cacheRead: number;
  cacheWrite: number;
  cost: number;
}

export interface GitSnapshot {
  root?: string;
  head?: string;
  detached?: boolean;
  ahead?: number;
  behind?: number;
  repoName: string | null;
  branch: string | null;
  dirtyCount: number;
  worktreeLabel: string;
}

export interface AssistantUsageLike {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  cost?: { total?: number };
}

export type ActivityPhase = "idle" | "queued" | "running" | "thinking" | "responding" | "tool";

export interface StatuslinePalette {
  background: string;
  model: string;
  repo: string;
  thinking: string;
  skill: string;
  context: string;
  branch: string;
  dirty: string;
  token: string;
  separators: string;
  cwd: string;
  worktree: string;
  activity: string;
  provider: string;
  warning: string;
  cost: string;
  open: string;
  merged: string;
  closed: string;
}

export type StatuslinePaletteInput = Partial<Record<keyof StatuslinePalette, unknown>>;

export interface StatuslineConfig extends Partial<Omit<StatuslineSettings, "palette">> {
  palette?: StatuslinePaletteInput;
}

export interface StatuslineSettings {
  palette: Partial<StatuslinePalette>;
  showCost: boolean;
  showCache: boolean;
  layout: "compact" | "expanded";
  preset: "theme" | "claude";
  showProvider: boolean;
  showGitSync: boolean;
  showPullRequest: boolean;
  trackSessionPullRequest: boolean;
}

export interface PullRequest {
  fallback?: boolean;
  number: number;
  url: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  branch: string;
  head?: string;
}

interface DisplayDetails {
  pr?: PullRequest;
  provider?: string;
  costLabel?: string;
  warning?: boolean;
  expanded?: boolean;
}

export interface StatuslineState extends DisplayDetails {
  modelLabel: string;
  thinkingLabel: string;
  contextLabel: string;
  tokenLabel: string;
  gitSnapshot: GitSnapshot;
  lastSkill: string | null;
  activityLabel: string;
  activityPhase: ActivityPhase;
  activeToolCount: number;
  activeToolName: string | null;
  liveAssistantUsage: AssistantUsageLike | null;
}

export interface StatuslineLinesInput extends DisplayDetails {
  hasGit?: boolean;
  extensionStatuses?: string[];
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
  activityLabel: string;
}

export interface MinimalModel {
  provider?: string;
  id?: string;
  name?: string;
  contextWindow?: number;
}

export interface ContextUsageLike {
  tokens?: number | null;
  percent?: number | null;
  contextWindow?: number | null;
}

export interface SessionEntryLike {
  id?: string;
  type?: string;
  usage?: AssistantUsageLike;
  message?: {
    role?: string;
    usage?: AssistantUsageLike;
  };
}

export interface CommandLike {
  name: string;
  source: string;
}
