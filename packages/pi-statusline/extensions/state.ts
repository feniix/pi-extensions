import type { GitSnapshot, StatuslineState } from "./types.js";

export function createInitialGitSnapshot(): GitSnapshot {
  return {
    repoName: null,
    branch: null,
    dirtyCount: 0,
    worktreeLabel: null,
  };
}

export function createInitialState(): StatuslineState {
  return {
    modelLabel: "Model: none",
    thinkingLabel: "",
    contextLabel: "Ctx: n/a",
    tokenLabel: "↑0/↓0",
    gitSnapshot: createInitialGitSnapshot(),
    lastSkill: null,
    liveAssistantUsage: null,
  };
}
