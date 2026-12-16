import type { CanvasClipboardPayload } from "../shared/types.js";
import { serializeClipboardPayload } from "../domain/clipboard.js";
export { createClipboardPayload, serializeClipboardPayload, parseClipboardPayload, validateClipboardPayload, createPastePlan, type PastePlan } from "../domain/clipboard.js";

let sessionClipboard: string | null = null;

export async function writeSystemClipboard(payload: CanvasClipboardPayload): Promise<"system" | "session"> {
  const serialized = serializeClipboardPayload(payload);
  sessionClipboard = serialized;
  try {
    if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
    await navigator.clipboard.writeText(serialized);
    return "system";
  } catch { return "session"; }
}

export async function readSystemClipboard(): Promise<string> {
  try {
    if (!navigator.clipboard?.readText) throw new Error("Clipboard unavailable");
    const value = await navigator.clipboard.readText();
    if (value) return value;
  } catch {
    // The in-session copy remains a deliberate, truthful fallback.
  }
  if (sessionClipboard) return sessionClipboard;
  throw new Error("Clipboard is empty or unavailable");
}
