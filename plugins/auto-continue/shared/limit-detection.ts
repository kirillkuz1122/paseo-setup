const LIMIT_PATTERNS: readonly RegExp[] = [
  /\byou(?:'ve| have)? hit your (?:\d+[- ]hour |five[- ]hour |weekly |monthly |daily |session |usage |rate )?limit\b/i,
  /\byou(?:'re| are) out of extra usage\b/i,
  /\busage_limit_reached\b|\brate_limit_exceeded\b|\brate_limit_error\b/i,
  /\busage limit(?: reached| exceeded| hit)?\b/i,
  /\b(?:session|5[- ]hour|five[- ]hour|weekly|hourly|daily|token|request|api) limit(?: reached| exceeded| hit)?\b/i,
  /\b(?:rate[- _]?limit(?:ed|s|ing)?|too many requests)\b/i,
  /\b(?:quota exceeded|exceeded your (?:current )?quota|resource_exhausted|resource has been exhausted|exhausted your capacity|model capacity exhausted|insufficient_quota)\b/i,
  /\b(?:http|status|error|api error)[: ]+429\b|\b429 too many requests\b/i,
  /\byour quota will reset (?:in|after)\b/i,
  /\bresets\s+(?:at\s+)?(?:[a-z]{3,9}\s+\d{1,2}[,\s]+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/i,
];

const LIMIT_COMBINED_TRY_AGAIN =
  /\btry again (?:at|in|after)\b.{0,50}(?:\d{1,2}(?::\d{2})?\s*(?:am|pm)|\d+\s*(?:s|sec|second|m|min|minute|h|hr|hour))/i;
const LIMIT_CONTEXT_HINT = /\b(?:limit|quota|capacity|credit|usage|upgrade)\b/i;

export function normalizeLimitText(raw: string): string {
  return raw.replace(/[\u2018\u2019\u02bc]/g, "'");
}

/**
 * Returns true when an error message from a provider indicates a rate, usage,
 * or quota limit rather than a regular code/runtime error.
 */
export function isLimitError(rawMessage: string | null | undefined): boolean {
  if (!rawMessage) return false;
  const text = normalizeLimitText(rawMessage).trim();
  if (!text) return false;

  for (const pattern of LIMIT_PATTERNS) {
    if (pattern.test(text)) return true;
  }
  return LIMIT_COMBINED_TRY_AGAIN.test(text) && LIMIT_CONTEXT_HINT.test(text);
}
