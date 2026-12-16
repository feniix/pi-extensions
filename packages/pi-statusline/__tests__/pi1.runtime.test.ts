import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ThemeStyle } from "@earendil-works/pi-coding-agent";
import { getCapabilities, setCapabilities, visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stripAnsi } from "../extensions/format.js";
import statuslineExtension from "../extensions/index.js";
import type { SessionEntryLike } from "../extensions/types.js";

async function setup(mode: "tui" | "rpc" | "print" | "json" = "tui", cwd = "/tmp/project") {
  const pi = {
    on: vi.fn(),
    registerTool: vi.fn(),
    getThinkingLevel: vi.fn(() => "medium"),
    getCommands: vi.fn(() => []),
    exec: vi.fn(async (_cmd: string, _args: string[]) => ({ code: 1, stdout: "", stderr: "", killed: false })),
  };
  const ctx = {
    mode,
    hasUI: mode === "tui" || mode === "rpc",
    cwd,
    model: { id: "opus", contextWindow: 1000000, provider: "test" },
    modelRegistry: { getApiKeyForProvider: vi.fn<(provider: string) => Promise<string | undefined>>() },
    sessionManager: {
      getBranch: vi.fn<() => SessionEntryLike[]>(() => []),
      getLeafId: vi.fn(() => "root"),
      getSessionId: () => "session",
    },
    getContextUsage: vi.fn<() => { percent: number | null; tokens?: number; contextWindow?: number }>(() => ({
      percent: 12,
    })),
    ui: { setFooter: vi.fn() },
  };
  statuslineExtension(pi as unknown as ExtensionAPI);
  const emit = async (name: string, event: object = {}) => {
    const handler = pi.on.mock.calls.find(([registered]) => registered === name)?.[1];
    expect(handler, `registered ${name} handler`).toBeDefined();
    return handler(event, ctx);
  };
  await emit("session_start");
  const statuses = new Map<string, string>();
  const theme = { style: vi.fn((text: string, _style: ThemeStyle) => text) };
  const raw = (width = 500) => {
    const factory = ctx.ui.setFooter.mock.calls.at(-1)?.[0];
    const footer = factory?.({ requestRender: vi.fn() }, theme, {
      getGitBranch: () => null,
      getExtensionStatuses: () => statuses,
      onBranchChange: () => vi.fn(),
    });
    return footer?.render(width).join("\n") ?? "";
  };
  const text = (width = 500) => stripAnsi(raw(width));
  return { pi, ctx, emit, text, raw, statuses, theme };
}

const url = "https://github.com/example/project/pull/142";

function fabricatedLogin(email?: string, plan?: string) {
  const payload = JSON.stringify({
    "https://api.openai.com/profile": { email },
    "https://api.openai.com/auth": { chatgpt_plan_type: plan },
  });
  return `fake.${Buffer.from(payload).toString("base64url")}.fake`;
}
describe("Codex identity", () => {
  it("reads once at startup and on model changes, never when rendering or reporting to the model", async () => {
    const { ctx, emit, text, pi } = await setup();
    const read = ctx.modelRegistry.getApiKeyForProvider;
    expect(read).not.toHaveBeenCalled();
    ctx.model.provider = "openai-codex";
    read.mockImplementation(async () => fabricatedLogin("dev@example.com", "plus"));
    await emit("session_start");
    expect(text()).toContain("Acct: dev@example.com (Plus) | cwd:");
    expect(text()).not.toContain("Provider:");
    await emit("session_tree");
    expect(text()).toContain("Acct: dev@example.com (Plus)");
    const result = await pi.registerTool.mock.calls[0][0].execute("snapshot", {}, undefined, undefined, ctx);
    expect(result.content[0].text).toContain("Provider: openai-codex");
    expect(result.content[0].text).not.toContain("dev@example.com");
    expect(read).toHaveBeenCalledExactlyOnceWith("openai-codex");
    read.mockImplementation(async () => fabricatedLogin("other@example.com"));
    await emit("model_select");
    expect(text()).toContain("Acct: other@example.com | cwd:");
    ctx.model.provider = "other";
    await emit("model_select");
    expect(text()).toContain("Provider: other");
    expect(text()).not.toContain("Acct:");
    expect(read).toHaveBeenCalledTimes(2);
    await emit("session_shutdown");
  });
  it("clears stale identities and falls back silently on missing, malformed or unsafe claims", async () => {
    const { ctx, emit, text } = await setup();
    ctx.model.provider = "openai-codex";
    const read = ctx.modelRegistry.getApiKeyForProvider;
    read
      .mockImplementationOnce(async () => fabricatedLogin("dev@example.com", "team"))
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce("not-a-jwt")
      .mockResolvedValueOnce("fake.bm90LWpzb24.fake")
      .mockImplementationOnce(async () => fabricatedLogin(undefined, "pro"))
      .mockImplementationOnce(async () => fabricatedLogin("bad@example.com\x1b[0m"));
    await emit("model_select");
    expect(text()).toContain("Acct: dev@example.com (Team)");
    for (let i = 0; i < 6; i++) {
      await emit("model_select");
      expect(text()).toContain("Provider: openai-codex");
      expect(text()).not.toContain("Acct:");
    }
    await emit("session_shutdown");
  });
  it("rejects a late account after selecting another model", async () => {
    const { ctx, emit, text } = await setup();
    ctx.model.provider = "openai-codex";
    let finish!: (value: string) => void;
    ctx.modelRegistry.getApiKeyForProvider.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = emit("model_select");
    ctx.model.provider = "another";
    await emit("model_select");
    finish(fabricatedLogin("late@example.com"));
    await pending;
    ctx.model.provider = "openai-codex";
    await emit("session_tree");
    expect(text()).toContain("Provider: openai-codex");
    expect(text()).not.toContain("Acct:");
    await emit("session_shutdown");
  });
  it("skips lookup and hides both labels when showProvider is false", async ({ onTestFinished }) => {
    const cwd = await mkdtemp(join(tmpdir(), "pi-statusline-hidden-"));
    onTestFinished(() => rm(cwd, { recursive: true, force: true }));
    await mkdir(join(cwd, ".pi"));
    await writeFile(join(cwd, ".pi", "settings.json"), JSON.stringify({ "pi-statusline": { showProvider: false } }));
    const { ctx, emit, text } = await setup("tui", cwd);
    ctx.model.provider = "openai-codex";
    await emit("session_start");
    await emit("model_select");
    expect(ctx.modelRegistry.getApiKeyForProvider).not.toHaveBeenCalled();
    expect(text()).not.toMatch(/Acct:|Provider:/);
    await emit("session_shutdown");
  });
});
const pr = { number: 142, url, state: "OPEN", headRefName: "feature", headRefOid: "abc" };
const ok = (stdout: string) => ({ code: 0, stdout, stderr: "", killed: false });
async function withGithub(options: Record<string, boolean> = {}) {
  const cwd = await mkdtemp(join(tmpdir(), "pi-statusline-pr-"));
  await mkdir(join(cwd, ".pi"));
  await writeFile(
    join(cwd, ".pi", "settings.json"),
    JSON.stringify({ "pi-statusline": { layout: "expanded", showPullRequest: true, ...options } }),
  );
  const runtime = await setup("tui", cwd);
  const git = { branch: "feature", head: "abc", root: "/repo" };
  const gh = vi.fn(async (_args: string[]) => ok(JSON.stringify(pr)));
  runtime.pi.exec.mockImplementation(async (cmd, args) => {
    if (cmd !== "git") return gh(args);
    return ok(
      args.includes("status")
        ? `# branch.head ${git.branch}\n# branch.oid ${git.head}\n`
        : `${git.root}\n/repo/.git\n/repo/.git`,
    );
  });
  await vi.advanceTimersByTimeAsync(5000);
  return {
    ...runtime,
    git,
    gh,
    async close() {
      await runtime.emit("session_shutdown");
      await rm(cwd, { recursive: true, force: true });
    },
  };
}

describe("PR footer", () => {
  const caps = getCapabilities();
  afterEach(() => {
    vi.useRealTimers();
    setCapabilities(caps);
  });
  it("coalesces identical session lookups and ignores a late response after another PR wins", async ({
    onTestFinished,
  }) => {
    vi.useFakeTimers();
    const { text, gh, git, emit, close } = await withGithub();
    onTestFinished(close);
    git.branch = "main";
    gh.mockResolvedValue(ok("{}"));
    await vi.advanceTimersByTimeAsync(5000);
    let finish!: (r: ReturnType<typeof ok>) => void;
    gh.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const view = async (target: string) => {
      const event = { toolName: "bash", toolCallId: "view" };
      await emit("tool_execution_start", { ...event, args: { command: "gh pr view" } });
      await emit("tool_execution_end", {
        ...event,
        isError: false,
        result: { content: [{ type: "text", text: target }] },
      });
    };
    await view(url);
    await view(url);
    expect(gh).toHaveBeenCalledTimes(3);
    const newer = { ...pr, number: 3, url: "https://github.com/example/project/pull/3" };
    gh.mockResolvedValueOnce(ok(JSON.stringify(newer)));
    await view(newer.url);
    finish(ok(JSON.stringify(pr)));
    await vi.advanceTimersByTimeAsync(0);
    expect(text()).toContain("↗ feature: PR #3");
    expect(text()).not.toContain("PR #142");
  });
  it("ignores an out-of-order branch result and retains the new branch through a timeout", async ({
    onTestFinished,
  }) => {
    vi.useFakeTimers();
    const { text, gh, git, close } = await withGithub();
    onTestFinished(close);
    let finish!: (r: ReturnType<typeof ok>) => void;
    gh.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    git.branch = "old";
    await vi.advanceTimersByTimeAsync(5000);
    expect(text()).not.toContain("PR #");
    git.branch = "feature";
    await vi.advanceTimersByTimeAsync(5000);
    finish(
      ok(JSON.stringify({ ...pr, headRefName: "old", number: 1, url: "https://github.com/other/project/pull/1" })),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(text()).toContain("PR #142");
    gh.mockRejectedValueOnce(new Error("timeout"));
    await vi.advanceTimersByTimeAsync(60000);
    expect(text()).toContain("PR #142");
    gh.mockResolvedValueOnce({ ...ok(""), code: 1, stderr: "no pull requests found for branch feature" });
    await vi.advanceTimersByTimeAsync(60000);
    expect(text()).not.toContain("PR #");
  });
  it("leaves branch lookups active with tracking off, without emitting links on unsupported terminals", async ({
    onTestFinished,
  }) => {
    vi.useFakeTimers();
    setCapabilities({ ...caps, hyperlinks: false });
    const { raw, gh, emit, close } = await withGithub({ trackSessionPullRequest: false, showProvider: false });
    onTestFinished(close);
    const event = { toolName: "bash", toolCallId: "b" };
    await emit("tool_execution_start", { ...event, args: { command: "gh pr view" } });
    await emit("tool_execution_end", { ...event, isError: false, result: { content: [{ type: "text", text: url }] } });
    expect(gh).toHaveBeenCalledTimes(1);
    expect(raw()).toContain("PR #142");
    expect(raw()).not.toMatch(/Provider:|github\.com|\]8;;/);
  });
  it("tracks only successful single-PR commands, prefers branch PRs and clears ended PRs on input", async ({
    onTestFinished,
  }) => {
    vi.useFakeTimers();
    setCapabilities({ ...caps, hyperlinks: true });
    const { raw, text, gh, git, emit, close } = await withGithub();
    onTestFinished(close);
    const other = { ...pr, number: 7, url: "https://github.com/example/project/pull/7", headRefName: "fix" };
    const run = async (command: string, isError = false, output = other.url) => {
      const event = { toolName: "bash", toolCallId: "b" };
      await emit("tool_execution_start", { ...event, args: { command } });
      await emit("tool_execution_end", {
        ...event,
        isError,
        result: { content: [{ type: "text", text: output }] },
      });
      await vi.advanceTimersByTimeAsync(0);
    };
    await run("gh pr list");
    await run("echo gh pr create");
    await run("echo 'test; gh pr create'");
    await run('echo "a && gh pr merge"');
    await run("true # ; gh pr view");
    await run("gh pr view 142; gh pr view 7", false, `${url}\n${other.url}`);
    await run("gh pr view", true);
    expect(gh).toHaveBeenCalledTimes(1);
    gh.mockImplementation(async (args) => (args.includes(other.url) ? ok(JSON.stringify(other)) : ok("{}")));
    await run("cd ../wt && gh pr create", false, `${other.url}\n${other.url}`);
    expect(text()).toContain("PR #142");
    git.branch = "main";
    await vi.advanceTimersByTimeAsync(5000);
    expect(text()).toContain("↗ fix: PR #7");
    await run("gh pr view 142", true, url);
    await run("gh pr view 7; gh pr view 142", false, `${other.url}\n${url}`);
    expect(text()).toContain("↗ fix: PR #7");
    gh.mockRejectedValueOnce(new Error("could not confirm PR"));
    await run("gh pr view 142", false, url);
    await emit("input", { source: "interactive", text: "continue" });
    expect(raw()).toContain(`↗ fix: \x1b]8;;${other.url}\x1b\\PR #7\x1b]8;;\x1b\\`);
    other.state = "CLOSED";
    await run("gh pr close 7");
    await vi.advanceTimersByTimeAsync(31 * 60000);
    await emit("input", { source: "extension", text: "automatic" });
    expect(text()).toContain("↗ fix: PR #7 closed");
    await emit("input", { source: "interactive", text: "next" });
    expect(text()).not.toContain("PR #7");
    other.state = "MERGED";
    await run("gh pr view 7");
    expect(text()).toContain("↗ fix: PR #7 merged");
    await emit("input", { source: "rpc", text: "next" });
    expect(text()).not.toContain("PR #7");
    other.state = "OPEN";
    await run("gh pr reopen 7");
    expect(text()).toContain("↗ fix: PR #7");
    await emit("session_start");
    expect(text()).not.toContain("PR #7");
  });
  it("links only the PR label, including after truncation; caches and checks merged HEAD", async ({
    onTestFinished,
  }) => {
    vi.useFakeTimers();
    setCapabilities({ ...caps, hyperlinks: true });
    const { raw, text, gh, pi, ctx, git, close } = await withGithub();
    onTestFinished(close);
    const open = `\x1b]8;;${url}\x1b\\`;
    const end = "\x1b]8;;\x1b\\";
    expect(raw().split("\n")[1]).toBe(`⎇ feature | dirty: +0 | ${open}PR #142${end}`);
    expect(raw(29)).toContain(`${open}PR #142${end}`);
    expect(raw(20)).toContain(`${open}PR #142${end}`);
    expect(raw(0)).not.toContain(open);
    const result = await pi.registerTool.mock.calls[0][0].execute("test", {}, undefined, undefined, ctx);
    expect(result.content[0].text).toBe(text());
    expect(result.content[0].text).not.toContain("\x1b");
    await vi.advanceTimersByTimeAsync(59999);
    expect(gh).toHaveBeenCalledTimes(1);
    gh.mockResolvedValue(ok(JSON.stringify({ ...pr, state: "MERGED" })));
    await vi.advanceTimersByTimeAsync(1);
    expect(text()).toContain("PR #142 merged");
    git.head = "def";
    await vi.advanceTimersByTimeAsync(5000);
    expect(text()).not.toContain("PR #");
    git.root = "/other";
    gh.mockResolvedValue(ok(JSON.stringify({ ...pr, url: "https://github.com.evil/example/project/pull/142" })));
    await vi.advanceTimersByTimeAsync(5000);
    expect(gh).toHaveBeenCalledTimes(3);
    expect(text()).not.toContain("PR #");
  });
});

describe("pi 1.x statusline lifecycle", () => {
  it("finishes tools during a slow snapshot, coalesces refreshes and stops polling on shutdown", async () => {
    vi.useFakeTimers();
    try {
      const { pi, emit, text } = await setup();
      pi.exec.mockClear();
      await emit("tool_execution_start", { toolCallId: "read", toolName: "read" });
      await emit("tool_execution_end", { toolCallId: "read", toolName: "read" });
      expect(pi.exec).not.toHaveBeenCalled();
      let release!: () => void;
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      let status = "# branch.head feature\n# branch.oid abc\n# branch.ab +2 -0\n";
      pi.exec.mockClear().mockImplementation(async (_, args) => {
        await blocked;
        return {
          code: 0,
          stdout: args.includes("status") ? status : "/repo\n/repo/.git\n/repo/.git",
          stderr: "",
          killed: false,
        };
      });
      for (const toolCallId of ["a", "b", "c"]) {
        await emit("tool_execution_start", { toolCallId, toolName: "bash" });
        await emit("tool_execution_end", { toolCallId, toolName: "bash" });
      }
      expect(pi.exec).toHaveBeenCalledTimes(1);
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(pi.exec).toHaveBeenCalledTimes(4);
      expect(text()).toContain("⎇ feature ↑2 | dirty: +0");
      pi.exec.mockRejectedValueOnce(new Error("timeout"));
      await vi.advanceTimersByTimeAsync(5000);
      expect(text()).toContain("feature ↑2");
      status = "# branch.head next\n# branch.oid abc\n? new\n";
      await vi.advanceTimersByTimeAsync(5000);
      expect(text()).toContain("⎇ next | dirty: +1");
      expect(pi.exec.mock.calls.every(([cmd]) => cmd === "git")).toBe(true);
      await emit("session_shutdown");
      pi.exec.mockClear();
      await vi.advanceTimersByTimeAsync(60000);
      expect(pi.exec).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
  it("collapses expanded outside Git and updates provider and warning colors", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "pi-statusline-expanded-"));
    try {
      await mkdir(join(cwd, ".pi"));
      await writeFile(
        join(cwd, ".pi", "settings.json"),
        JSON.stringify({
          "pi-statusline": { layout: "expanded", preset: "claude", palette: { model: "#112233" }, showCost: true },
        }),
      );
      const { ctx, emit, text, theme } = await setup("tui", cwd);
      ctx.model.provider = "new";
      ctx.getContextUsage.mockReturnValue({ tokens: 320000, contextWindow: 400000, percent: null });
      await emit("model_select");
      const rows = text().split("\n");
      expect(rows).toHaveLength(2);
      expect(rows[0]).toBe("Model: opus | Thinking: medium | Ctx: 320K/400K (80%) | ↑0/↓0 | Cost: $0.00");
      expect(rows[1]).toContain("Provider: new");
      expect(text()).not.toContain("no git");
      expect(theme.style).toHaveBeenCalledWith("Ctx: 320K/400K (80%)", { fg: { kind: "rgb", r: 215, g: 95, b: 95 } });
      expect(theme.style).toHaveBeenCalledWith("Model: opus", { fg: { kind: "rgb", r: 17, g: 34, b: 51 } });
      ctx.getContextUsage.mockReturnValue({ tokens: 799900, percent: 80 });
      await emit("session_tree");
      text();
      expect(theme.style).toHaveBeenCalledWith("Ctx: 800K/1M (80%)", { fg: { kind: "rgb", r: 95, g: 95, b: 95 } });
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
  it("applies project palette overrides and optional live cost/cache details", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "pi-statusline-runtime-"));
    try {
      await mkdir(join(cwd, ".pi"));
      await writeFile(
        join(cwd, ".pi", "settings.json"),
        JSON.stringify({
          "pi-statusline": { palette: { model: "#112233" }, showCost: true, showCache: true },
        }),
      );
      const { emit, text, theme } = await setup("tui", cwd);
      await emit("message_update", {
        message: {
          role: "assistant",
          usage: { input: 100, output: 40, cacheRead: 2000, cacheWrite: 500, cost: { total: 0.125 } },
        },
        assistantMessageEvent: { type: "text_delta" },
      });
      expect(text()).toContain("↑100/↓40 R2K W500 $0.125");
      expect(theme.style).toHaveBeenCalledWith("Model: opus", {
        fg: { kind: "rgb", r: 17, g: 34, b: 51 },
      });
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
  it("exposes a plain-text snapshot in RPC without installing or updating a terminal footer", async () => {
    const { pi, ctx, emit } = await setup("rpc");
    expect(ctx.ui.setFooter).not.toHaveBeenCalled();
    expect(pi.exec).not.toHaveBeenCalled();
    await emit("message_update", { message: { role: "assistant" }, assistantMessageEvent: { type: "text_delta" } });
    expect(ctx.sessionManager.getBranch).not.toHaveBeenCalled();
    const tool = pi.registerTool.mock.calls[0]?.[0];
    expect(tool).toBeDefined();
    const result = await tool.execute("snapshot", {}, undefined, undefined, ctx);
    expect(result.content[0].text).toContain("Model: opus");
    expect(result.content[0].text).not.toContain("\u001B");
  });
  it.each(["print", "json"] as const)("stays inert in %s mode", async (mode) => {
    const { pi, ctx, emit } = await setup(mode);
    await emit("agent_start");
    expect(pi.registerTool).not.toHaveBeenCalled();
    expect(pi.exec).not.toHaveBeenCalled();
    expect(ctx.ui.setFooter).not.toHaveBeenCalled();
  });
  it("renders through the supplied native theme", async () => {
    const { text, theme } = await setup();
    expect(text()).toContain("Model: opus");
    expect(theme.style).toHaveBeenCalled();
  });
  it("does not rescan the branch for streaming deltas or double count committed live usage", async () => {
    const { ctx, emit, text } = await setup();
    const entries: SessionEntryLike[] = [
      { type: "message", message: { role: "assistant", usage: { input: 100, output: 40 } } },
    ];
    ctx.sessionManager.getBranch.mockReturnValue(entries);
    await emit("session_tree");
    ctx.sessionManager.getBranch.mockClear();
    const message = { role: "assistant", usage: { input: 25, output: 9 } };
    await emit("message_update", { message, assistantMessageEvent: { type: "text_delta" } });
    await emit("message_update", { message, assistantMessageEvent: { type: "text_delta" } });
    expect(text()).toContain("↑125/↓49");
    expect(ctx.sessionManager.getBranch).not.toHaveBeenCalled();
    await emit("message_end", { message });
    expect(text()).toContain("↑125/↓49");
    entries.push({ type: "message", message });
    ctx.sessionManager.getLeafId.mockReturnValue("committed");
    await emit("tool_execution_start", { toolCallId: "a", toolName: "read" });
    expect(text()).toContain("↑125/↓49");
  });
  it("keeps sorted extension statuses last and drops them before identity and skill", async () => {
    const { ctx, emit, text, statuses } = await setup();
    ctx.cwd = `/tmp/${"long".repeat(10)}/project/lib`;
    await emit("session_start");
    await emit("input", { text: "/skill:tdd" });
    statuses.set("z", "\u001B[31mMemory ready\u001B[0m");
    statuses.set("a", "Review running");
    expect(text()).toContain("Skill: tdd | Review running | Memory ready");
    const narrow = text(53);
    expect(narrow).toContain("Ctx: 12.0%");
    expect(narrow).not.toMatch(/Review running|Memory ready|Act:/);
    expect(narrow).toContain("Provider: test | cwd: …/project/lib | Skill: tdd");
    for (const line of narrow.split("\n")) expect(visibleWidth(line)).toBeLessThanOrEqual(53);
    statuses.delete("a");
    expect(text()).not.toContain("Review running");
  });
  it.each(["assistant", "toolResult"])("reconciles replaced %s usage after message_end", async (role) => {
    const { ctx, emit, text } = await setup();
    const entries = [{ id: "root", type: "message", message: { role: "assistant", usage: { input: 10, output: 4 } } }];
    ctx.sessionManager.getBranch.mockReturnValue(entries);
    await emit("session_tree");
    const message = { role, usage: { input: 100, output: 40 } };
    await emit("message_end", { message });
    expect(text()).toContain("↑110/↓44");
    // A later pi message_end handler replaces the object and may change its usage.
    entries.push({ id: "replaced", type: "message", message: { ...message, usage: { input: 120, output: 50 } } });
    ctx.sessionManager.getLeafId.mockReturnValue("replaced");
    await emit("thinking_level_select");
    expect(text()).toContain("↑130/↓54");
    await emit("message_update", {
      message: { role: "assistant", usage: { input: 5, output: 2 } },
      assistantMessageEvent: { type: "text_delta" },
    });
    expect(text()).toContain("↑135/↓56");
  });
  it("normalizes multiline extension statuses into exactly two bounded footer rows", async () => {
    const { text, statuses } = await setup();
    statuses.set("a", "\u001B[31mReady\nSecond row\r\tDone\u001B[0m");
    statuses.set("b", " \n\t ");
    for (const width of [20, 40, 80, 500]) {
      const rows = text(width).split("\n");
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(row).not.toMatch(/[\r\t]/);
        expect(visibleWidth(row)).toBeLessThanOrEqual(width);
      }
    }
    expect(text()).toContain("Ready Second row Done");
  });
  it("refreshes thinking, compaction context, and tree navigation immediately", async () => {
    const { pi, ctx, emit, text } = await setup();
    pi.getThinkingLevel.mockReturnValue("high");
    await emit("thinking_level_select", { level: "high" });
    expect(text()).toContain("Thinking: high");
    ctx.getContextUsage.mockReturnValue({ percent: null });
    await emit("session_compact");
    expect(text()).toContain("Ctx: n/a");
    ctx.getContextUsage.mockReturnValue({ percent: 3 });
    await emit("session_tree");
    expect(text()).toContain("Ctx: 3.0%");
  });
  it("omits unused fields and leaves progress and prompts to Pi", async () => {
    const { emit, text, pi } = await setup();
    pi.getThinkingLevel.mockReturnValue("");
    await emit("agent_start");
    expect(text()).not.toMatch(/Thinking:|Act:|Skill:| \| {2}\| /);
    expect(pi.on.mock.calls.map(([name]) => name)).not.toContain("ui_prompt_start");
    pi.getThinkingLevel.mockReturnValue("off");
    await emit("thinking_level_select");
    expect(text()).toContain("Thinking: off");
    await emit("tool_execution_start", { toolCallId: "a", toolName: "codemode" });
    await emit("tool_execution_start", { toolCallId: "a/1", parentToolCallId: "a", toolName: "read" });
    expect(text()).not.toContain("Act:");
    await emit("tool_execution_end", { toolCallId: "a/1", toolName: "read" });
    await emit("tool_execution_end", { toolCallId: "a", toolName: "codemode" });
    await emit("agent_end");
    await emit("agent_settled");
    expect(text()).not.toContain("Act:");
  });
});
