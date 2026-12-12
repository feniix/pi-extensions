import { describe, expect, it } from "vitest";
import { createInitialGitSnapshot, createInitialState } from "../extensions/state.js";

describe("statusline state helpers", () => {
  it("creates initial git and runtime state", () => {
    expect(createInitialGitSnapshot()).toEqual({
      repoName: null,
      branch: null,
      dirtyCount: 0,
      worktreeLabel: null,
    });

    expect(createInitialState()).toMatchObject({
      modelLabel: "Model: none",
      thinkingLabel: "",
      contextLabel: "Ctx: n/a",
      tokenLabel: "↑0/↓0",
      lastSkill: null,
      liveAssistantUsage: null,
    });
  });
});
