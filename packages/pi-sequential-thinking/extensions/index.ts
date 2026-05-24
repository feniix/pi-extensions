/**
 * Sequential Thinking Extension for pi
 *
 * Provides structured progressive thinking through defined cognitive stages.
 * This is a native TypeScript implementation with no external dependencies.
 */

import { join } from "node:path";
import type { AgentToolUpdateCallback, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { ThoughtAnalyzer } from "./analyzer.js";
import {
  getHomeDir,
  loadConfigWithSources,
  normalizeNumber,
  normalizeString,
  resolveEffectiveConfig,
} from "./config.js";
import { formatToolOutput, resolveEffectiveLimits, splitParams } from "./output.js";
import {
  type EffectiveConfigStatus,
  type ExportSessionResult,
  type ImportSessionResult,
  type SessionOperationResult,
  ThoughtStorage,
} from "./storage.js";
import {
  DEFAULT_HISTORY_LIMIT,
  generateUuid,
  MAX_HISTORY_LIMIT,
  normalizeSessionId,
  normalizeThoughtInput,
  type ThoughtData,
  ThoughtStage,
  ThoughtValidationError,
} from "./types.js";

function sessionIdFromArgs(args: Record<string, unknown>): string | null {
  const snake = args.session_id;
  const camel = args.sessionId;
  if (snake !== undefined && camel !== undefined) {
    const snakeSession = normalizeSessionId(snake);
    const camelSession = normalizeSessionId(camel);
    if (snakeSession.sessionId !== camelSession.sessionId) {
      throw new ThoughtValidationError([{ field: "session_id", message: "Conflicting aliases for session_id" }]);
    }
    return snakeSession.sessionId;
  }
  return normalizeSessionId(snake ?? camel).sessionId;
}

function includeFullThoughtsFromArgs(args: Record<string, unknown>): boolean {
  const snake = args.include_full_thoughts;
  const camel = args.includeFullThoughts;
  const hasSnake = snake !== undefined;
  const hasCamel = camel !== undefined;

  if (hasSnake && typeof snake !== "boolean") {
    throw new ThoughtValidationError([
      { field: "include_full_thoughts", message: "include_full_thoughts must be a boolean" },
    ]);
  }
  if (hasCamel && typeof camel !== "boolean") {
    throw new ThoughtValidationError([
      { field: "include_full_thoughts", message: "include_full_thoughts must be a boolean" },
    ]);
  }
  if (hasSnake && hasCamel && snake !== camel) {
    throw new ThoughtValidationError([
      { field: "include_full_thoughts", message: "Conflicting aliases for include_full_thoughts" },
    ]);
  }

  return hasSnake ? (snake as boolean) : hasCamel ? (camel as boolean) : true;
}

function toReceipt(
  operation: string,
  result: SessionOperationResult | ExportSessionResult | ImportSessionResult,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const receipt: Record<string, unknown> = {
    operation,
    sessionId: result.sessionId,
    sessionLabel: result.sessionLabel,
    preCount: result.preCount,
    postCount: result.postCount,
    changed: result.changed,
    savedAt: result.savedAt,
    stateFingerprint: result.stateFingerprint,
    ...extra,
  };

  if ("exportedAt" in result) receipt.exportedAt = result.exportedAt;
  if ("importedAt" in result) receipt.importedAt = result.importedAt;
  if ("overwroteExistingFile" in result) receipt.overwroteExistingFile = result.overwroteExistingFile;
  if ("filePath" in result) receipt.filePath = result.filePath;
  if (result.warnings && result.warnings.length > 0) receipt.warnings = result.warnings;

  return receipt;
}

// =============================================================================
// Tool Parameters
// =============================================================================

const sessionParams = {
  session_id: Type.Optional(Type.String({ description: "Session to use. Omit for the default session." })),
  sessionId: Type.Optional(Type.String({ description: "camelCase alias for session_id." })),
};

const outputLimitParams = {
  piMaxBytes: Type.Optional(Type.Integer({ description: "Client-side max bytes override (clamped by config)." })),
  piMaxLines: Type.Optional(Type.Integer({ description: "Client-side max lines override (clamped by config)." })),
};

const processThoughtParams = Type.Object(
  {
    thought: Type.String({ description: "The content of your thought." }),
    thought_number: Type.Optional(
      Type.Integer({
        minimum: 1,
        description:
          "Position in your sequence. Required at runtime — supply this field or its camelCase alias thoughtNumber.",
      }),
    ),
    thoughtNumber: Type.Optional(
      Type.Integer({
        minimum: 1,
        description: "camelCase alias for thought_number. Required at runtime — supply either form.",
      }),
    ),
    total_thoughts: Type.Optional(
      Type.Integer({
        minimum: 1,
        description:
          "Expected total thoughts in the sequence. Required at runtime — supply this field or its camelCase alias totalThoughts.",
      }),
    ),
    totalThoughts: Type.Optional(
      Type.Integer({
        minimum: 1,
        description: "camelCase alias for total_thoughts. Required at runtime — supply either form.",
      }),
    ),
    next_thought_needed: Type.Optional(
      Type.Boolean({
        description:
          "Whether more thoughts are needed after this one. Required at runtime — supply this field or its camelCase alias nextThoughtNeeded.",
      }),
    ),
    nextThoughtNeeded: Type.Optional(
      Type.Boolean({
        description: "camelCase alias for next_thought_needed. Required at runtime — supply either form.",
      }),
    ),
    stage: Type.Union(
      [
        Type.Literal("Problem Definition"),
        Type.Literal("Research"),
        Type.Literal("Analysis"),
        Type.Literal("Synthesis"),
        Type.Literal("Conclusion"),
      ],
      { description: "The thinking stage." },
    ),
    tags: Type.Optional(Type.Array(Type.String(), { description: "Keywords or categories for your thought." })),
    axioms_used: Type.Optional(
      Type.Array(Type.String(), { description: "Principles or axioms applied in your thought." }),
    ),
    axiomsUsed: Type.Optional(Type.Array(Type.String(), { description: "camelCase alias for axioms_used." })),
    assumptions_challenged: Type.Optional(
      Type.Array(Type.String(), { description: "Assumptions your thought questions or challenges." }),
    ),
    assumptionsChallenged: Type.Optional(
      Type.Array(Type.String(), { description: "camelCase alias for assumptions_challenged." }),
    ),
    ...sessionParams,
    ...outputLimitParams,
  },
  { additionalProperties: true },
);

const sessionScopedParams = Type.Object({ ...sessionParams, ...outputLimitParams }, { additionalProperties: true });

const clearHistoryParams = sessionScopedParams;

const exportSessionParams = Type.Object(
  {
    file_path: Type.String({ description: "Path to save the exported session JSON file." }),
    ...sessionParams,
    ...outputLimitParams,
  },
  { additionalProperties: true },
);

const importSessionParams = Type.Object(
  {
    file_path: Type.String({ description: "Path to the JSON file to import." }),
    ...sessionParams,
    ...outputLimitParams,
  },
  { additionalProperties: true },
);

const getThinkingHistoryParams = Type.Object(
  {
    ...sessionParams,
    limit: Type.Optional(
      Type.Integer({ minimum: 1, maximum: MAX_HISTORY_LIMIT, description: "Maximum thoughts to return." }),
    ),
    offset: Type.Optional(Type.Integer({ minimum: 0, description: "Number of thoughts to skip from the start." })),
    include_full_thoughts: Type.Optional(
      Type.Boolean({
        description: "Whether to include full thought text. Default true; pass false to receive 120-char snippets.",
      }),
    ),
    includeFullThoughts: Type.Optional(
      Type.Boolean({ description: "camelCase alias for include_full_thoughts. Default true." }),
    ),
    ...outputLimitParams,
  },
  { additionalProperties: true },
);

const getThinkingStatusParams = Type.Object({ ...outputLimitParams }, { additionalProperties: true });

const sequentialThinkParams = Type.Object(
  {
    topic: Type.String({ description: "The topic or question to think through." }),
    num_thoughts: Type.Optional(
      Type.Integer({ minimum: 3, maximum: 10, description: "Number of thoughts to generate (default: 5)." }),
    ),
    ...sessionParams,
    ...outputLimitParams,
  },
  { additionalProperties: true },
);

// =============================================================================
// Extension Entry Point
// =============================================================================

export { ThoughtStorage } from "./storage.js";

export default function sequentialThinking(pi: ExtensionAPI) {
  // Register CLI flags
  pi.registerFlag("--seq-think-storage-dir", {
    description: "Storage directory for thought sessions.",
    type: "string",
  });
  pi.registerFlag("--seq-think-config-file", {
    description: "Path to custom JSON config file (overrides settings.json lookup).",
    type: "string",
  });
  pi.registerFlag("--seq-think-max-bytes", {
    description: "Max bytes to keep from tool output (default: 51200).",
    type: "string",
  });
  pi.registerFlag("--seq-think-max-lines", {
    description: "Max lines to keep from tool output (default: 2000).",
    type: "string",
  });

  const getConfiguredFile = (): string | undefined => {
    const configFileFlag = pi.getFlag("--seq-think-config-file");
    return typeof configFileFlag === "string" ? configFileFlag : undefined;
  };

  const getEffectiveConfig = (): EffectiveConfigStatus => {
    const config = loadConfigWithSources(getConfiguredFile());
    return resolveEffectiveConfig({
      flags: {
        storageDir: pi.getFlag("--seq-think-storage-dir"),
        maxBytes: pi.getFlag("--seq-think-max-bytes"),
        maxLines: pi.getFlag("--seq-think-max-lines"),
      },
      env: process.env,
      config,
    });
  };

  const initialConfig = getEffectiveConfig();
  const storage = new ThoughtStorage(initialConfig.storageDir);
  const analyzer = new ThoughtAnalyzer();

  const getMaxLimits = (): { maxBytes: number; maxLines: number } => {
    const config = getEffectiveConfig();
    return { maxBytes: config.maxBytes, maxLines: config.maxLines };
  };

  const effectiveConfigForStatus = (): EffectiveConfigStatus => {
    const config = getEffectiveConfig();
    return {
      ...config,
      storageDir: config.storageDir ?? join(getHomeDir(), ".mcp_sequential_thinking"),
    };
  };

  // Helper to execute a tool
  const executeTool = (
    toolName: string,
    pendingMessage: string,
    executeFn: () => unknown,
    onUpdate: AgentToolUpdateCallback<unknown> | undefined,
    params: Record<string, unknown>,
  ) => {
    onUpdate?.({
      content: [{ type: "text" as const, text: pendingMessage }],
      details: { status: "pending" },
    });

    try {
      const { requestedLimits } = splitParams(params);
      const maxLimits = getMaxLimits();
      const effectiveLimits = resolveEffectiveLimits(requestedLimits, maxLimits);
      const result = executeFn();
      const { text, details } = formatToolOutput(toolName, result, effectiveLimits);
      return { content: [{ type: "text" as const, text }], details, isError: false };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const validationErrors = error instanceof ThoughtValidationError ? error.errors : undefined;
      return {
        content: [{ type: "text" as const, text: `Sequential Thinking error: ${message}` }],
        isError: true,
        details: { tool: toolName, truncated: false, error: message, validationErrors },
      };
    }
  };

  // =============================================================================
  // Tool Implementations
  // =============================================================================

  function processThought(args: Record<string, unknown>): {
    thoughtAnalysis: unknown;
    receipt: Record<string, unknown>;
  } {
    const normalized = normalizeThoughtInput(args);
    const storageResult = storage.addThought(normalized.thought, normalized.session.sessionId);
    const allThoughts = storage.getAllThoughts(normalized.session.sessionId);
    const analysis = analyzer.analyzeThought(normalized.thought, allThoughts);

    return {
      ...analysis,
      receipt: toReceipt("process_thought", storageResult, { ...normalized.adjustments }),
    };
  }

  function generateSummary(args: Record<string, unknown>): {
    sessionId: string | null;
    sessionLabel: string;
    summary: unknown;
  } {
    const sessionId = sessionIdFromArgs(args);
    const session = normalizeSessionId(sessionId);
    const thoughts = storage.getAllThoughts(session.sessionId);
    return { sessionId: session.sessionId, sessionLabel: session.sessionLabel, ...analyzer.generateSummary(thoughts) };
  }

  function clearHistory(args: Record<string, unknown>): {
    status: string;
    message: string;
    receipt: Record<string, unknown>;
  } {
    const sessionId = sessionIdFromArgs(args);
    const result = storage.clearHistory(sessionId);
    return { status: "success", message: "Thought history cleared", receipt: toReceipt("clear_history", result) };
  }

  function exportSession(args: Record<string, unknown>): {
    status: string;
    message: string;
    receipt: Record<string, unknown>;
  } {
    const filePath = normalizeString(args.file_path);
    if (!filePath) {
      throw new ThoughtValidationError([{ field: "file_path", message: "file_path is required" }]);
    }
    const sessionId = sessionIdFromArgs(args);
    const result = storage.exportSession(filePath, sessionId);
    return {
      status: "success",
      message: `Session exported to ${result.filePath}`,
      receipt: toReceipt("export_session", result),
    };
  }

  function importSession(args: Record<string, unknown>): {
    status: string;
    message: string;
    receipt: Record<string, unknown>;
  } {
    const filePath = normalizeString(args.file_path);
    if (!filePath) {
      throw new ThoughtValidationError([{ field: "file_path", message: "file_path is required" }]);
    }
    const sessionId = sessionIdFromArgs(args);
    const result = storage.importSession(filePath, sessionId);
    return {
      status: "success",
      message: `Session imported from ${filePath}`,
      receipt: toReceipt("import_session", result),
    };
  }

  function getThinkingHistory(args: Record<string, unknown>) {
    const sessionId = sessionIdFromArgs(args);
    const includeFullThoughts = includeFullThoughtsFromArgs(args);
    return storage.getHistory({
      sessionId,
      limit: normalizeNumber(args.limit) ?? DEFAULT_HISTORY_LIMIT,
      offset: normalizeNumber(args.offset) ?? 0,
      includeFullThoughts,
    });
  }

  function getThinkingStatus() {
    return storage.getStatus({ effectiveConfig: effectiveConfigForStatus() });
  }

  function sequentialThink(args: Record<string, unknown>): {
    sessionId: string | null;
    sessionLabel: string;
    summary: unknown;
    receipt: Record<string, unknown>;
  } {
    const topic = normalizeString(args.topic);
    if (!topic) {
      throw new ThoughtValidationError([{ field: "topic", message: "topic cannot be empty" }]);
    }
    const requestedThoughts = normalizeNumber(args.num_thoughts) ?? 5;
    const numThoughts = Math.min(Math.max(requestedThoughts, 3), 10);
    const sessionId = sessionIdFromArgs(args);
    const session = normalizeSessionId(sessionId);
    const preCount = storage.getAllThoughts(session.sessionId).length;

    const stages: ThoughtStage[] = [
      ThoughtStage.PROBLEM_DEFINITION,
      ThoughtStage.RESEARCH,
      ThoughtStage.ANALYSIS,
      ThoughtStage.SYNTHESIS,
      ThoughtStage.CONCLUSION,
    ];

    const stagePrompts: Record<ThoughtStage, string> = {
      [ThoughtStage.PROBLEM_DEFINITION]: `Define the problem: What exactly needs to be decided or solved regarding "${topic}"? What are the constraints and success criteria?`,
      [ThoughtStage.RESEARCH]: `Research options for "${topic}": What are the available choices? What are their tradeoffs? What does the evidence say?`,
      [ThoughtStage.ANALYSIS]: `Analyze "${topic}": Examine each option in detail. What are the pros and cons? What are the risks?`,
      [ThoughtStage.SYNTHESIS]: `Synthesize insights about "${topic}": How do the pieces fit together? What is the overall assessment?`,
      [ThoughtStage.CONCLUSION]: `Draw a conclusion about "${topic}": What is the recommendation? What is the final verdict?`,
    };

    let lastResult: SessionOperationResult | undefined;
    const thoughtCount = Math.min(numThoughts, stages.length);
    for (let i = 0; i < thoughtCount; i++) {
      const stage = stages[i];
      const thoughtData: ThoughtData = {
        thought: stagePrompts[stage],
        thought_number: i + 1,
        total_thoughts: thoughtCount,
        next_thought_needed: i < thoughtCount - 1,
        stage,
        tags: [topic.toLowerCase().split(/\s+/)[0]],
        axioms_used: [],
        assumptions_challenged: [],
        timestamp: new Date().toISOString(),
        id: generateUuid(),
      };
      lastResult = storage.addThought(thoughtData, session.sessionId);
    }

    const thoughts = storage.getAllThoughts(session.sessionId);
    const summary = analyzer.generateSummary(thoughts);
    const fallbackResult: SessionOperationResult = {
      sessionId: session.sessionId,
      sessionLabel: session.sessionLabel,
      preCount,
      postCount: thoughts.length,
      changed: thoughts.length !== preCount,
      savedAt: new Date().toISOString(),
      stateFingerprint: lastResult?.stateFingerprint ?? "",
    };

    return {
      sessionId: session.sessionId,
      sessionLabel: session.sessionLabel,
      ...summary,
      receipt: toReceipt("sequential_think", lastResult ? { ...lastResult, preCount } : fallbackResult),
    };
  }

  // =============================================================================
  // Register Tools
  // =============================================================================

  type ToolDef = {
    name: string;
    label: string;
    description: string;
    parameters: Parameters<ExtensionAPI["registerTool"]>[0]["parameters"];
    pendingMessage: string;
    run: (toolArgs: Record<string, unknown>) => unknown;
  };

  const registerThinkingTool = (def: ToolDef): void => {
    pi.registerTool({
      name: def.name,
      label: def.label,
      description: def.description,
      parameters: def.parameters,
      async execute(_toolCallId, params, _signal, onUpdate, _ctx) {
        const { toolArgs } = splitParams(params as Record<string, unknown>);
        return executeTool(
          def.name,
          def.pendingMessage,
          () => def.run(toolArgs),
          onUpdate,
          params as Record<string, unknown>,
        );
      },
    });
  };

  registerThinkingTool({
    name: "process_thought",
    label: "Process Thought",
    description:
      "Record and analyze a sequential thought with metadata. Use this to break down complex problems " +
      "into structured steps through stages: Problem Definition, Research, Analysis, Synthesis, Conclusion. " +
      "Accepts snake_case fields and MCP-style camelCase aliases. Content-bearing: stores thought text in local plaintext JSON.",
    parameters: processThoughtParams,
    pendingMessage: "Processing thought...",
    run: processThought,
  });

  registerThinkingTool({
    name: "generate_summary",
    label: "Generate Thinking Summary",
    description:
      "Generate a summary of one thinking session. Content-bearing: summaries derive from stored thought content.",
    parameters: sessionScopedParams,
    pendingMessage: "Generating summary...",
    run: generateSummary,
  });

  registerThinkingTool({
    name: "clear_history",
    label: "Clear Thought History",
    description: "Reset one thinking session by clearing recorded thoughts.",
    parameters: clearHistoryParams,
    pendingMessage: "Clearing history...",
    run: clearHistory,
  });

  registerThinkingTool({
    name: "export_session",
    label: "Export Thinking Session",
    description:
      "Export one thinking session to a JSON file. Content-bearing: exported files include thought text. Parent directories are created automatically.",
    parameters: exportSessionParams,
    pendingMessage: "Exporting session...",
    run: exportSession,
  });

  registerThinkingTool({
    name: "import_session",
    label: "Import Thinking Session",
    description:
      "Import a previously exported thinking session from a JSON file. Treats imported thought text as inert content.",
    parameters: importSessionParams,
    pendingMessage: "Importing session...",
    run: importSession,
  });

  registerThinkingTool({
    name: "get_thinking_history",
    label: "Get Thinking History",
    description:
      "Read recorded thoughts for one session with bounded pagination. Content-bearing: may return full thought text unless include_full_thoughts=false.",
    parameters: getThinkingHistoryParams,
    pendingMessage: "Getting thinking history...",
    run: getThinkingHistory,
  });

  registerThinkingTool({
    name: "get_thinking_status",
    label: "Get Thinking Status",
    description:
      "Read content-free storage and configuration diagnostics for sequential thinking sessions. " +
      "Returns storage writability, per-session thought counts and state fingerprints, corrupt-session flags with error strings, " +
      "backup file names, effectiveConfig.sources labels (flag/env/project_settings/global_settings/config_file/default), " +
      "and a statusCompleteness block indicating whether the listing was truncated or contained corrupt entries. " +
      "Use writable=false or sessions[].corrupt=true to diagnose write and parse failures.",
    parameters: getThinkingStatusParams,
    pendingMessage: "Getting thinking status...",
    run: () => getThinkingStatus(),
  });

  registerThinkingTool({
    name: "sequential_think",
    label: "Sequential Thinking",
    description:
      "Scaffold a complete staged thinking sequence for a topic in one call. " +
      "Generates one thought per cognitive stage (Problem Definition through Conclusion) and writes them to the selected session. " +
      "Use process_thought instead when you want to record your own thoughts step-by-step.",
    parameters: sequentialThinkParams,
    pendingMessage: "Starting structured thinking process...",
    run: sequentialThink,
  });
}

// Export utilities for testing
export {
  loadConfigWithSources,
  normalizeNumber,
  normalizeString,
  parseConfig,
  resolveConfigPath,
  resolveEffectiveConfig,
} from "./config.js";
export { formatToolOutput, resolveEffectiveLimits, splitParams, toJsonString, writeTempFile } from "./output.js";
export { isRecord } from "./types.js";
