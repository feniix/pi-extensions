import { stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { StatuslineLinesInput, StatuslinePalette } from "./types.js";

export const separator = " | ";

interface Field {
  text: string;
  color?: keyof StatuslinePalette;
  href?: string;
  prefix?: string;
  suffix?: string;
}

const sessionPrefix = (branch: string) => (branch ? `↗ ${branch}: ` : "↗ ");

// Only unstyled labels are shortened. Extension statuses keep their ANSI intact or drop as a unit.
function shorten(text: string, width: number) {
  if (width <= 0) return "";
  if (visibleWidth(text) <= width) return text;
  return stripTerminalSequences(truncateToWidth(text, width, "…"));
}

// Keep display order independent of the order in which fields give up space.
class Row {
  private fields: Field[] = [];
  constructor(private width: number) {}
  add(text: string | undefined, color?: Field["color"]): Field {
    const field = { text: text ?? "", color };
    if (text) this.fields.push(field);
    return field;
  }
  get overflow() {
    if (this.width === Infinity) return 0;
    const used = this.fields.reduce(
      (sum, field) => sum + visibleWidth((field.prefix ?? "") + field.text + (field.suffix ?? "")),
      0,
    );
    return Math.max(0, used + Math.max(0, this.fields.length - 1) * separator.length - this.width);
  }
  drop(field: Field) {
    if (!this.overflow) return;
    const i = this.fields.indexOf(field);
    if (i >= 0) this.fields.splice(i, 1);
  }
  trim(field: Field, minimum: number) {
    const overflow = this.overflow;
    if (overflow) field.text = shorten(field.text, Math.max(minimum, visibleWidth(field.text) - overflow));
  }
  refill(field: Field, original: string) {
    if (field.text === original || !this.fields.includes(field)) return;
    field.text = original;
    this.trim(field, 1);
  }
  finish() {
    if (this.width <= 0) return [];
    // Only the last indispensable field can remain over budget at extremely small widths.
    if (this.fields.length === 1) {
      const field = this.fields[0];
      if (field.prefix && this.width <= 2) {
        field.prefix = "↗";
        field.text = "";
        field.href = undefined;
      } else this.trim(field, 1);
    }
    return this.fields;
  }
}

function fitGit(row: Row, input: StatuslineLinesInput, branch: Field, dirty: Field, pr: Field, tree: Field) {
  if (!row.overflow) return;
  if (pr.prefix && input.pr) {
    const available = visibleWidth(input.pr.branch) - row.overflow;
    pr.prefix = sessionPrefix(available >= 2 ? shorten(input.pr.branch, available) : "");
  }
  if (dirty.text === "dirty: +0") row.drop(dirty);
  // Leave room for a typical ticket prefix (⎇ EVA-919…) before sacrificing other fields.
  row.trim(branch, 10);
  row.drop(dirty);
  row.drop(tree);
}

export function layoutRows(input: StatuslineLinesInput, width = Infinity): Field[][] {
  const first = new Row(width);
  const git = input.expanded ? new Row(width) : first;
  const last = new Row(width);
  const hasGit = input.hasGit !== false;
  const model = first.add(input.modelLabel, "model");
  const thinking = first.add(input.thinkingLabel, "thinking");
  const context = first.add(input.contextLabel, input.warning ? "warning" : "context");
  const branch = git.add(hasGit ? input.branchLabel : "", "branch");
  branch.suffix = hasGit ? input.syncLabel : "";
  const dirty = git.add(hasGit ? input.dirtyLabel : "", "dirty");
  const pull = input.pr;
  const state = pull?.state.toLowerCase();
  const pr = git.add(
    pull ? `PR #${pull.number}${state === "open" ? "" : ` ${state}`}` : "",
    state === "open" ? "open" : state === "merged" ? "merged" : "closed",
  );
  if (pull) {
    pr.href = pull.url;
    if (pull.fallback) pr.prefix = sessionPrefix(pull.branch);
  }
  const tokens = first.add(input.tokenLabel, "token");
  const cost = first.add(input.costLabel, "cost");
  const provider = last.add(input.accountLabel ?? (input.provider ? `Provider: ${input.provider}` : ""), "provider");
  const repo = last.add(hasGit ? input.repoLabel : "", "repo");
  const cwd = last.add(input.cwdLabel.replace(/[\r\n\t]/g, " "), "cwd");
  const tree = (input.expanded ? git : last).add(hasGit ? input.worktreeLabel : "", "worktree");
  const skill = last.add(input.skillLabel, "skill");
  const statuses = input.extensionStatuses?.map((text) => last.add(text)) ?? [];

  if (first.overflow) {
    context.text = context.text.replace(/^Ctx: .+ \(([\d.]+%)\)$/, "Ctx: $1");
    first.trim(model, 16);
    first.drop(cost);
    first.drop(thinking);
  }
  if (git.overflow) fitGit(git, input, branch, dirty, pr, tree);
  if (first.overflow) first.drop(tokens);
  if (git.overflow) {
    git.trim(branch, 4);
    if (!input.expanded) first.trim(model, 10);
    if (input.expanded && !pull && git.overflow) branch.suffix = "";
    if (!input.expanded || pull) git.drop(branch);
    if (!input.expanded) first.drop(pr);
  }
  if (first.overflow) {
    first.trim(model, 9);
    first.drop(model);
  }
  // Dropping an entire field can free more cells than the overflow required.
  first.refill(model, input.modelLabel);
  git.refill(branch, input.branchLabel);

  if (last.overflow) {
    const parts = cwd.text.slice(5).split(/[\\/]/).filter(Boolean);
    if (parts.length > 2) cwd.text = `cwd: …/${parts.slice(-2).join("/")}`;
    for (const status of statuses.reverse()) {
      if (!last.overflow) break;
      last.drop(status);
    }
    if (input.atRoot) last.drop(cwd);
    last.drop(skill);
    last.drop(provider);
    last.drop(repo);
    if (!input.expanded) last.drop(tree);
  }

  const rows = [first.finish()];
  if (input.expanded && (hasGit || pull)) rows.push(git.finish());
  rows.push(last.finish());
  return rows;
}
