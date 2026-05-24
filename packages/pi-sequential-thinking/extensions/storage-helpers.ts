/**
 * Pure helpers for ThoughtStorage status diagnostics: path redaction,
 * session directory enumeration, and backup file discovery.
 *
 * These are extracted as free functions because they do not depend on
 * mutable storage state — only on the configured storage and home directories.
 */

import type { Dir } from "node:fs";
import { existsSync, opendirSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { STATUS_ENUMERATION_SESSION_THRESHOLD } from "./types.js";

export type PathDisclosure = "home_redacted" | "relative" | "absolute_diagnostic";

export interface RedactedPath {
  value: string;
  disclosure: PathDisclosure;
}

export interface NamedSessionListing {
  ids: string[];
  overflowed: boolean;
  error?: string;
}

export interface BackupListing {
  files: string[];
  complete: boolean;
  reason?: string;
}

export function redactPath(filePath: string, homeDir: string): RedactedPath {
  const resolvedHome = resolve(homeDir);
  const resolvedPath = resolve(filePath);
  if (resolvedPath === resolvedHome || resolvedPath.startsWith(`${resolvedHome}/`)) {
    const suffix = resolvedPath.slice(resolvedHome.length);
    return { value: suffix ? `~${suffix}` : "~", disclosure: "home_redacted" };
  }
  if (!isAbsolute(filePath)) {
    return { value: filePath, disclosure: "relative" };
  }
  return { value: `<absolute:${basename(filePath)}>`, disclosure: "absolute_diagnostic" };
}

export function listNamedSessionIds(storageDir: string): NamedSessionListing {
  const sessionsDir = join(storageDir, "sessions");
  if (!existsSync(sessionsDir)) {
    return { ids: [], overflowed: false };
  }

  const sessionIds: string[] = [];
  let overflowed = false;
  let dir: Dir;
  try {
    dir = opendirSync(sessionsDir);
  } catch (error) {
    // EACCES / EMFILE on the sessions directory must not crash status.
    // Surface the failure as a partial-enumeration reason.
    const message = error instanceof Error ? error.message : String(error);
    return { ids: [], overflowed: true, error: message };
  }
  try {
    for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) {
      if (entry.isFile() && entry.name.endsWith(".json")) {
        if (sessionIds.length >= STATUS_ENUMERATION_SESSION_THRESHOLD) {
          overflowed = true;
          break;
        }
        sessionIds.push(entry.name.slice(0, -".json".length));
      }
    }
  } finally {
    dir.closeSync();
  }

  return { ids: sessionIds.sort(), overflowed };
}

export function listBackupFiles(storageDir: string): BackupListing {
  const files: string[] = [];
  const dirs = [storageDir];
  const maxInspectedEntries = STATUS_ENUMERATION_SESSION_THRESHOLD * 10;
  let inspectedEntries = 0;
  let complete = true;
  let errorCount = 0;

  while (dirs.length > 0) {
    if (inspectedEntries >= maxInspectedEntries || files.length > STATUS_ENUMERATION_SESSION_THRESHOLD) {
      complete = false;
      break;
    }

    const dirPath = dirs.pop();
    if (!dirPath || !existsSync(dirPath)) {
      continue;
    }

    let dir: Dir;
    try {
      dir = opendirSync(dirPath);
    } catch {
      complete = false;
      errorCount += 1;
      continue;
    }

    try {
      for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) {
        inspectedEntries += 1;
        const fullPath = join(dirPath, entry.name);
        if (entry.isDirectory()) {
          dirs.push(fullPath);
        } else if (entry.isFile() && entry.name.includes(".bak.") && !entry.name.endsWith(".json")) {
          // Backup names are `<orig>.bak.<timestamp>` (no .json suffix). Excluding
          // .json files here prevents a session file like `foo.bak.json` from
          // showing up in both backupFiles and sessions.
          files.push(relative(storageDir, fullPath));
        }

        if (inspectedEntries >= maxInspectedEntries || files.length > STATUS_ENUMERATION_SESSION_THRESHOLD) {
          complete = false;
          break;
        }
      }
    } catch {
      complete = false;
      errorCount += 1;
    } finally {
      dir.closeSync();
    }
  }

  const reasons: string[] = [];
  if (files.length > STATUS_ENUMERATION_SESSION_THRESHOLD || inspectedEntries >= maxInspectedEntries) {
    reasons.push("Backup file enumeration exceeded status bounds; backupFiles is partial.");
  }
  if (errorCount > 0) {
    reasons.push("Backup file enumeration skipped unreadable directories; backupFiles is partial.");
  }

  return {
    files: files.slice(0, STATUS_ENUMERATION_SESSION_THRESHOLD).sort(),
    complete,
    reason: reasons.length > 0 ? reasons.join(" ") : undefined,
  };
}
