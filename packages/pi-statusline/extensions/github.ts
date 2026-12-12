import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { GitSnapshot, PullRequest } from "./types.js";

const interval = 60_000;
const retention = 30 * interval;
const pullUrl = /^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/pull\/([1-9]\d*)$/;

export function targetsPR(command: unknown) {
  if (typeof command !== "string") return false;
  // Inspect command positions only. Never evaluate shell text or expand substitutions.
  const pr = /gh[ \t]+pr[ \t]+(?:create|view|merge|ready|edit|checks|comment|review|reopen|close)(?=$|[\s;&|)<>])/y;
  let start = true;
  let quote = "";
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (ch === "\\" && quote !== "'") {
      if (command[++i] !== "\n") start = false;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === " " || ch === "\t") continue;
    if (ch === "#" && (start || /\s/.test(command[i - 1]))) {
      i = command.indexOf("\n", i);
      if (i < 0) break;
      start = true;
      continue;
    }
    if (start && ch === "g") {
      pr.lastIndex = i;
      if (pr.test(command)) return true;
    }
    if (ch === "'" || ch === '"' || ch === "`") quote = ch;
    start = ";\n|(".includes(ch) || command.startsWith("&&", i);
    if (ch === "&" && start) i++;
  }
  return false;
}

export function resultUrl(result: { content?: { type: string; text?: string }[] } | undefined) {
  if (!Array.isArray(result?.content)) return;
  const text = result.content
    .filter((item) => item.type === "text")
    .map((item) => item.text)
    .join("\n");
  const urls = new Set(text.match(/(?<![\w/])https:\/\/github\.com\/[\w-]+\/[\w.-]+\/pull\/[1-9]\d*(?=$|[\s),>\]])/g));
  return urls.size === 1 ? urls.values().next().value : undefined;
}

async function lookup(
  pi: ExtensionAPI,
  cwd: string,
  signal: AbortSignal,
  target?: string,
): Promise<PullRequest | null | undefined> {
  try {
    const result = await pi.exec(
      "env",
      [
        "GH_PROMPT_DISABLED=1",
        "GH_NO_UPDATE_NOTIFIER=1",
        "gh",
        "pr",
        "view",
        ...(target ? [target] : []),
        "--json",
        "number,url,state,headRefName,headRefOid",
      ],
      { cwd, signal, timeout: 5000 },
    );
    // A confirmed miss invalidates the cached branch PR; transport failures do not.
    if (result.killed) return;
    if (result.code !== 0) return /no pull requests? found/i.test(result.stderr) ? null : undefined;
    const { number, url, state, headRefName, headRefOid } = JSON.parse(result.stdout);
    if (
      typeof url !== "string" ||
      !Number.isSafeInteger(number) ||
      pullUrl.exec(url)?.[1] !== String(number) ||
      /\/\.{1,2}\//.test(url)
    )
      return;
    if (typeof headRefName !== "string" || !headRefName || /[\p{Cc}]/u.test(headRefName)) return;
    if (state !== "OPEN" && state !== "MERGED" && state !== "CLOSED") return;
    return { number, url, state, branch: headRefName, head: typeof headRefOid === "string" ? headRefOid : undefined };
  } catch {
    return;
  }
}

interface SessionPR {
  url: string;
  pr?: PullRequest;
  endedAt?: number;
  due: number;
  pending?: Promise<void>;
}

export function watchPullRequests(pi: ExtensionAPI, cwd: string, render: () => void) {
  const controller = new AbortController();
  let key = "";
  let due = 0;
  let branchPR: PullRequest | undefined;
  let pending: Promise<void> | undefined;
  let version = 0;
  let tracked: SessionPR | undefined;
  let candidate: SessionPR | undefined;
  function remember(session: SessionPR, pr: PullRequest) {
    session.pr = pr;
    session.endedAt = pr.state === "OPEN" ? undefined : (session.endedAt ?? Date.now());
    session.due = Date.now() + interval;
  }
  function resolveSession(session: SessionPR) {
    if (session.pending) return;
    session.due = Date.now() + interval;
    session.pending = lookup(pi, cwd, controller.signal, session.url).then((pr) => {
      session.pending = undefined;
      if (controller.signal.aborted) return;
      // Keep the previous confirmed PR visible until the latest candidate validates.
      if (session === candidate) {
        candidate = undefined;
        if (pr?.url === session.url) tracked = session;
      }
      if (session !== tracked || pr?.url !== session.url) return;
      remember(session, pr);
      if (branchPR?.url === session.url) branchPR = pr;
      render();
    });
  }
  function invalidate() {
    version++;
    key = "";
    due = 0;
    branchPR = undefined;
    pending = undefined;
  }
  return {
    invalidate,
    track(target: string) {
      if (controller.signal.aborted) return;
      if (candidate?.url === target) return;
      candidate = tracked?.url === target ? tracked : { url: target, due: 0 };
      resolveSession(candidate);
    },
    update(git: GitSnapshot) {
      const next = git.root && git.branch && !git.detached ? `${git.root}\0${git.branch}` : "";
      if (next !== key) {
        invalidate();
        key = next;
      }
      if (tracked && tracked.url !== branchPR?.url && Date.now() >= tracked.due) resolveSession(tracked);
      if (!key || Date.now() < due || controller.signal.aborted) return;
      due = Date.now() + interval;
      const request = version;
      pending = lookup(pi, cwd, controller.signal).then((pr) => {
        if (request !== version || pr === undefined) return;
        branchPR = pr?.branch === git.branch ? pr : undefined;
        if (branchPR && tracked?.url === branchPR.url) remember(tracked, branchPR);
        render();
      });
    },
    read: () => Promise.all([pending, tracked?.pending, candidate?.pending]),
    current(git: GitSnapshot) {
      if (branchPR && (branchPR.state === "OPEN" || (git.head && branchPR.head === git.head))) return branchPR;
      if (tracked?.pr && (tracked.endedAt === undefined || Date.now() - tracked.endedAt < retention))
        return { ...tracked.pr, fallback: true };
      return undefined;
    },
    stop() {
      invalidate();
      controller.abort();
    },
  };
}
