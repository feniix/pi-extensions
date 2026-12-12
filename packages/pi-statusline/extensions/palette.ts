import type { StatuslinePalette } from "./types.js";

export const defaultPalette: StatuslinePalette = {
  background: "#0E2A35",
  model: "#008787",
  repo: "#008787",
  thinking: "#875F87",
  skill: "#875F87",
  context: "#5F5F5F",
  branch: "#D7D7D7",
  dirty: "#D7D7D7",
  token: "#D7D7D7",
  separators: "#D7D7D7",
  cwd: "#87AFFF",
  worktree: "#005FD7",
  activity: "#5FAF00",
  provider: "#D7875F",
  warning: "#D75F5F",
  cost: "#5FAF00",
  open: "#5FAF00",
  merged: "#875FD7",
  closed: "#5F5F5F",
};

export const claudePalette = { ...defaultPalette, branch: "#875F87", separators: "#5F5F5F" };
