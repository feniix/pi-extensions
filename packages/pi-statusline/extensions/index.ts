import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { defaults, loadStatuslineSettings } from "./config.js";
import { stripAnsi } from "./format.js";
import { monitorGit } from "./git.js";
import { resultUrl, targetsPR, watchPullRequests } from "./github.js";
import { buildLines } from "./lines.js";
import { createRenderScheduler } from "./render-scheduler.js";
import { contextDetails, createUsageTracker, formatUsageLabel, getModelLabel, getThinkingLabel } from "./session.js";
import { createInitialState, getActivityLabel } from "./state.js";
import type { ActivityPhase, AssistantUsageLike, CommandLike, GitSnapshot, StatuslineSettings } from "./types.js";
import { createUiOnlyHandler } from "./ui-mode.js";

export { buildLines, getBranchLabel, getDirtyLabel, getWorktreeLabel } from "./lines.js";
export { createInitialGitSnapshot, createInitialState, getActivityLabel } from "./state.js";

const FOOTER_RENDER_THROTTLE_MS = 100;
const READ_ONLY_TOOLS = new Set(["read", "ls", "grep", "find", "fffind", "ffgrep", "statusline"]);
const STALE_EXTENSION_CONTEXT_MESSAGE = "This extension ctx is stale after session replacement or reload";

type DynamicCtx = Pick<ExtensionContext, "model" | "sessionManager" | "getContextUsage" | "hasUI" | "mode">;
type SkillToolEvent = { args?: { skill?: string }; tool_input?: { skill?: string } };
type AssistantMessageEventLike = { type?: string };
type AssistantMessageLike = { role?: string; usage?: AssistantUsageLike };

function isStaleExtensionContextError(error: unknown): boolean {
  return error instanceof Error && error.message.includes(STALE_EXTENSION_CONTEXT_MESSAGE);
}

export function extractSkillName(text: string, commands: ReadonlyArray<CommandLike>): string | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) {
    return null;
  }

  const firstToken = trimmed.split(/\s+/, 1)[0]?.slice(1);
  if (!firstToken) {
    return null;
  }

  if (firstToken.startsWith("skill:")) {
    const name = firstToken.slice("skill:".length).trim();
    return name.length > 0 ? name : null;
  }

  const matchingSkill = commands.find((command) => command.source === "skill" && command.name === firstToken);
  if (!matchingSkill) {
    return null;
  }

  return matchingSkill.name.replace(/^skill:/, "");
}

export default function statuslineExtension(pi: ExtensionAPI) {
  let state = createInitialState();
  let git: ReturnType<typeof monitorGit> | undefined;
  let pulls: ReturnType<typeof watchPullRequests> | undefined;
  const displayedState = () => ({ ...state, pr: pulls?.current(state.gitSnapshot) });
  const footerRenderScheduler = createRenderScheduler(FOOTER_RENDER_THROTTLE_MS, isStaleExtensionContextError);
  let settings: StatuslineSettings = defaults;
  let footerCwd = "";
  let sessionEpoch = 0;
  let statuslineToolRegistered = false;
  let promptDepth = 0;
  const activeTools = new Map<string, { name: string; trackPR: boolean }>();
  const usageTracker = createUsageTracker();

  const updateActivity = (
    phase: ActivityPhase,
    activeToolName = state.activeToolName,
    activeToolCount = state.activeToolCount,
  ) => {
    state = {
      ...state,
      activityPhase: phase,
      activeToolName,
      activeToolCount,
      activityLabel:
        promptDepth > 0 ? "Act: waiting for user" : getActivityLabel(phase, activeToolName, activeToolCount),
    };
  };

  const updateToolActivity = () => {
    const toolName = [...activeTools.values()].at(-1)?.name ?? null;
    updateActivity(activeTools.size > 0 ? "tool" : "running", toolName, activeTools.size);
  };

  const updateLiveUsage = (message?: AssistantMessageLike) => {
    if (message?.role !== "assistant" || !message.usage) {
      return;
    }
    usageTracker.update(message);

    state = {
      ...state,
      liveAssistantUsage: {
        input: message.usage.input ?? 0,
        output: message.usage.output ?? 0,
      },
    };
  };

  const clearLiveUsage = () => {
    usageTracker.clear();
    state = {
      ...state,
      liveAssistantUsage: null,
    };
  };

  const usageLabels = (totals: ReturnType<typeof usageTracker.read>) => {
    const expanded = settings.layout === "expanded";
    return {
      expanded,
      tokenLabel: formatUsageLabel(totals, { showCache: settings.showCache, showCost: !expanded && settings.showCost }),
      costLabel: expanded && settings.showCost ? `Cost: $${totals.cost.toFixed(2)}` : undefined,
    };
  };
  const readDynamicState = (ctx: Pick<ExtensionContext, "model" | "sessionManager" | "getContextUsage">) => {
    return {
      modelLabel: getModelLabel(ctx.model),
      provider: ctx.model?.provider,
      thinkingLabel: getThinkingLabel(pi.getThinkingLevel()),
      ...contextDetails(ctx.getContextUsage(), ctx.model),
      ...usageLabels(usageTracker.read(ctx.sessionManager)),
    };
  };

  const refreshDynamicState = (ctx: Pick<ExtensionContext, "model" | "sessionManager" | "getContextUsage">) => {
    state = {
      ...state,
      ...readDynamicState(ctx),
    };
  };

  const applyGitSnapshot = (gitSnapshot: GitSnapshot) => {
    pulls?.update(gitSnapshot);
    state = {
      ...state,
      gitSnapshot,
    };
    rerenderFooter();
  };

  const setSkill = (skillName: string | null | undefined) => {
    if (!skillName) {
      return;
    }
    state = {
      ...state,
      lastSkill: skillName,
    };
  };

  const rerenderFooter = (immediate = false) => footerRenderScheduler.rerender(immediate);

  const refreshDynamicFooter = (ctx: DynamicCtx, immediate = false) => {
    refreshDynamicState(ctx);
    if (ctx.hasUI) {
      rerenderFooter(immediate);
    }
  };

  const registerStatuslineTool = () => {
    if (statuslineToolRegistered) {
      return;
    }

    statuslineToolRegistered = true;
    pi.registerTool({
      name: "statusline",
      label: "Statusline",
      description:
        "Show the current status line with model, thinking effort, context, git info, token counts, and live activity",
      parameters: Type.Object({}),
      async execute(_toolCallId, _params, _signal, _onUpdate, ctx: ExtensionContext) {
        const unavailable = () => ({
          content: [{ type: "text" as const, text: "Statusline is unavailable in non-UI sessions." }],
          details: {},
        });

        try {
          if (!ctx.hasUI) {
            return unavailable();
          }
        } catch (error) {
          if (!isStaleExtensionContextError(error)) {
            throw error;
          }
          return unavailable();
        }

        const cwd = ctx.cwd;
        const epoch = sessionEpoch;
        refreshDynamicState(ctx);
        await git?.read();
        if (epoch === sessionEpoch) await pulls?.read();
        if (epoch !== sessionEpoch) {
          return unavailable();
        }

        const text = stripAnsi(
          buildLines(
            cwd,
            displayedState(),
            state.gitSnapshot.branch,
            undefined,
            settings.palette,
            undefined,
            undefined,
            settings,
          ).join("\n"),
        );
        return {
          content: [{ type: "text", text }],
          details: {},
        };
      },
    });
  };

  pi.on("session_start", async (_event, ctx) => {
    const epoch = ++sessionEpoch;
    const cwd = ctx.cwd;
    const hasUI = ctx.hasUI;
    const mode = ctx.mode;
    const ui = ctx.ui;

    state = createInitialState();
    settings = defaults;
    usageTracker.clear();
    promptDepth = 0;
    activeTools.clear();
    footerCwd = cwd;
    git?.stop();
    git = undefined;
    pulls?.stop();
    pulls = undefined;
    footerRenderScheduler.clear();

    if (!hasUI) {
      return;
    }

    registerStatuslineTool();
    const monitor = monitorGit(pi, cwd, applyGitSnapshot);
    git = monitor;
    if (mode === "tui") {
      refreshDynamicState(ctx);
      monitor.start();
    }
    const usage = mode === "tui" ? usageTracker.read(ctx.sessionManager) : undefined;
    const loadedSettings = await loadStatuslineSettings(cwd);
    if (epoch !== sessionEpoch) {
      return;
    }

    settings = loadedSettings;
    const watcher = settings.showPullRequest ? watchPullRequests(pi, cwd, rerenderFooter) : undefined;
    pulls = watcher;
    if (!usage) return;
    watcher?.update(state.gitSnapshot);
    state = { ...state, ...usageLabels(usage) };

    ui.setFooter((tui, theme, footerData) => {
      footerRenderScheduler.setRenderCallback(() => tui.requestRender());
      const disposeBranchChange = footerData.onBranchChange(() => {
        watcher?.invalidate();
        monitor.branchChanged();
      });

      return {
        dispose() {
          if (epoch === sessionEpoch) footerRenderScheduler.clear();
          monitor.stop();
          watcher?.stop();
          disposeBranchChange();
        },
        invalidate() {},
        render(width: number): string[] {
          return buildLines(
            footerCwd,
            displayedState(),
            state.gitSnapshot.branch,
            width,
            settings.palette,
            footerData.getExtensionStatuses(),
            theme,
            settings,
          );
        },
      };
    });
  });

  pi.on("session_shutdown", async () => {
    sessionEpoch += 1;
    git?.stop();
    git = undefined;
    pulls?.stop();
    pulls = undefined;
    footerRenderScheduler.clear();
    footerCwd = "";
    usageTracker.clear();
    promptDepth = 0;
    activeTools.clear();
  });

  pi.on(
    "ui_prompt_start",
    createUiOnlyHandler(async (_event, ctx) => {
      promptDepth += 1;
      updateActivity(state.activityPhase);
      refreshDynamicFooter(ctx, true);
    }),
  );
  pi.on(
    "ui_prompt_end",
    createUiOnlyHandler(async (_event, ctx) => {
      promptDepth = Math.max(0, promptDepth - 1);
      updateActivity(state.activityPhase);
      refreshDynamicFooter(ctx, true);
    }),
  );

  const handleUiInput = createUiOnlyHandler(async (event: { text: string }, ctx: DynamicCtx) => {
    clearLiveUsage();
    updateActivity("queued", null, 0);
    refreshDynamicFooter(ctx, true);

    const skillName = extractSkillName(event.text, pi.getCommands() as CommandLike[]);
    if (!skillName) {
      return { action: "continue" as const };
    }

    setSkill(skillName);
    rerenderFooter(true);
    return { action: "continue" as const };
  });

  pi.on("input", async (event, ctx) => {
    return (await handleUiInput(event, ctx)) ?? { action: "continue" as const };
  });

  pi.on(
    "agent_start",
    createUiOnlyHandler(async (_event, ctx) => {
      clearLiveUsage();
      activeTools.clear();
      updateActivity("running", null, 0);
      refreshDynamicFooter(ctx, true);
    }),
  );

  pi.on(
    "turn_start",
    createUiOnlyHandler(async (_event, ctx) => {
      updateActivity("thinking", null, state.activeToolCount);
      refreshDynamicFooter(ctx, true);
    }),
  );

  pi.on(
    "message_start",
    createUiOnlyHandler(async (event, ctx) => {
      updateLiveUsage((event as { message?: AssistantMessageLike }).message);

      const message = (event as { message?: AssistantMessageLike }).message;
      if (message?.role === "assistant") {
        updateActivity("responding", null, state.activeToolCount);
      }

      refreshDynamicFooter(ctx, true);
    }),
  );

  pi.on(
    "message_update",
    createUiOnlyHandler(async (event, ctx) => {
      updateLiveUsage((event as { message?: AssistantMessageLike }).message);

      const assistantMessageEvent = (event as { assistantMessageEvent?: AssistantMessageEventLike })
        .assistantMessageEvent;
      if (assistantMessageEvent?.type?.startsWith("thinking")) {
        updateActivity("thinking", null, state.activeToolCount);
      } else {
        updateActivity("responding", null, state.activeToolCount);
      }

      refreshDynamicFooter(ctx);
    }),
  );

  pi.on(
    "message_end",
    createUiOnlyHandler(async (event, ctx) => {
      usageTracker.finish(event.message, ctx.sessionManager);
      updateActivity(state.activeToolCount > 0 ? "tool" : "running", state.activeToolName, state.activeToolCount);
      refreshDynamicFooter(ctx, true);
    }),
  );

  pi.on(
    "tool_execution_start",
    createUiOnlyHandler(async (event, ctx) => {
      activeTools.set(event.toolCallId, {
        name: event.toolName,
        trackPR: Boolean(
          pulls && settings.trackSessionPullRequest && event.toolName === "bash" && targetsPR(event.args?.command),
        ),
      });
      updateToolActivity();
      refreshDynamicFooter(ctx, true);

      if (event.toolName !== "Skill" && event.toolName !== "skill") {
        return;
      }

      const args = (event as SkillToolEvent).args;
      const toolInput = args ?? (event as SkillToolEvent).tool_input;
      if (typeof toolInput?.skill === "string" && toolInput.skill.length > 0) {
        setSkill(toolInput.skill);
        rerenderFooter(true);
      }
    }),
  );

  pi.on(
    "tool_execution_update",
    createUiOnlyHandler(async (event, ctx) => {
      if (!activeTools.has(event.toolCallId)) {
        return;
      }
      updateToolActivity();
      refreshDynamicFooter(ctx);
    }),
  );

  pi.on(
    "tool_execution_end",
    createUiOnlyHandler(async (event, ctx) => {
      const tool = activeTools.get(event.toolCallId);
      if (!tool) return;
      activeTools.delete(event.toolCallId);
      if (tool.trackPR && event.isError === false) {
        const url = resultUrl(event.result);
        if (url) pulls?.track(url);
      }
      updateToolActivity();
      refreshDynamicFooter(ctx, true);
      if (!READ_ONLY_TOOLS.has(tool.name)) void git?.refresh();
    }),
  );

  pi.on(
    "agent_end",
    createUiOnlyHandler(async (_event, ctx) => {
      clearLiveUsage();
      activeTools.clear();
      updateActivity("running", null, 0);
      refreshDynamicFooter(ctx, true);
      void git?.refresh();
    }),
  );

  pi.on(
    "agent_settled",
    createUiOnlyHandler(async (_event, ctx) => {
      clearLiveUsage();
      activeTools.clear();
      updateActivity("idle", null, 0);
      refreshDynamicFooter(ctx, true);
    }),
  );

  pi.on(
    "model_select",
    createUiOnlyHandler(async (_event, ctx) => {
      refreshDynamicFooter(ctx, true);
    }),
  );

  pi.on(
    "thinking_level_select",
    createUiOnlyHandler(async (_event, ctx) => {
      refreshDynamicFooter(ctx, true);
    }),
  );
  const refreshContext = createUiOnlyHandler(async (_event: unknown, ctx: ExtensionContext) => {
    clearLiveUsage();
    refreshDynamicFooter(ctx, true);
  });
  pi.on("session_compact", refreshContext);
  pi.on("session_tree", refreshContext);
}
