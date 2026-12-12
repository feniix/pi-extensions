import { expect, it } from "vitest";
import { targetsPR } from "../extensions/github.js";

it.each([
  "gh pr merge 2",
  "cd ../wt && gh pr create",
  "false || gh pr checks",
  "date;gh pr edit",
  "true | gh pr view",
  "pwd # note\ngh pr comment 3",
  "(gh pr ready)",
  "url=$(gh pr create)",
  "gh pr create --title 'a & b'",
])("recognizes a PR command in %s", (command) => {
  expect(targetsPR(command)).toBe(true);
});
it.each([
  "echo gh pr ready",
  "echo 'a; gh pr view'",
  'echo "$(gh pr view)"',
  "true # && gh pr merge",
  "echo a\\; gh pr view",
  "gh pr list",
  "gh pr view-more",
  "echo 'gh pr create' | cat",
])("ignores non-command text in %s", (command) => {
  expect(targetsPR(command)).toBe(false);
});
