import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

// Unverified display metadata only. Nothing from this lookup is used for authentication.
export async function codexAccountLabel(registry: ExtensionContext["modelRegistry"]): Promise<string | undefined> {
  try {
    const token = await registry.getApiKeyForProvider("openai-codex");
    const payload = token?.match(/^[\w-]+\.([\w-]+)\.[\w-]*$/)?.[1];
    if (!payload) return;
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    const email = claims?.["https://api.openai.com/profile"]?.email;
    if (typeof email !== "string" || !/^[^\s@\p{Cc}]+@[^\s@\p{Cc}]+$/u.test(email)) return;
    const plan = claims?.["https://api.openai.com/auth"]?.chatgpt_plan_type;
    const label = `Acct: ${email}`;
    if (typeof plan !== "string" || !plan.trim() || /\p{Cc}/u.test(plan)) return label;
    return `${label} (${plan[0].toUpperCase()}${plan.slice(1)})`;
  } catch {
    // Neither registry errors nor parser diagnostics are safe to forward.
    return;
  }
}
