// Whether an AI call can go out right now. Groq is the main provider and
// Claude the backup, so a pause or spend cap on Claude only blocks a call
// when Groq can't take it. Pure; api/server.js holds the state.

/** Whether Groq is configured and not switched off after repeated failures. */
export function groqIsUsable({ groqConfigured, groqDisabledUntil = 0, now = Date.now() }) {
  return !!groqConfigured && now >= groqDisabledUntil
}

/**
 * claudeBlocked: Claude is paused after a 429, or its hourly cap is used up.
 * Groq first, Claude as backup: blocked only when neither can take the call.
 */
export function llmCallBlocked({ claudeBlocked, ...groq }) {
  return !!claudeBlocked && !groqIsUsable(groq)
}
