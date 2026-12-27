// The paid web search can stop working: its prepaid credit runs out, or the key is
// revoked. Every part that searches reports a refusal here, and asks here before
// searching, so one refusal pauses the rest for a few hours instead of failing
// thousands of times in silence. The daily health email names the problem.
const RETRY_MS = 6 * 60 * 60 * 1000;
let down = null;

export class SearchDown extends Error {}

// 401 and 403: the key is wrong or revoked. 402: the credit is used up.
export const searchRefused = (status) => status === 401 || status === 402 || status === 403;

export function markSearchDown(status, now = Date.now()) {
  const reason = status === 402
    ? "The web search service's prepaid credit is used up (HTTP 402). Top it up to bring web discovery and lead research back."
    : `The web search service refused our key (HTTP ${status}). Check or replace the key.`;
  down = { at: now, status, reason };
  return new SearchDown(reason);
}

// The refusal still in force, or null. After six hours one search is tried again.
export function searchDown(now = Date.now()) {
  return down && now - down.at < RETRY_MS ? down : null;
}

export function searchWorking() {
  down = null;
}
