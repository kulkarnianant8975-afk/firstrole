#!/usr/bin/env bash
# 1St-Role research run (4 times a day) on the VPS, as the jobagent user, on the owner's
# Claude Max plan. Talks to 1St-Role over 127.0.0.1 only. One run at a time.
set -euo pipefail
cd "$HOME"
exec 9>"$HOME/.research.lock"
flock -n 9 || { echo "Another run is in progress."; exit 0; }
export CLAUDE_CODE_OAUTH_TOKEN="$(cat "$HOME/.claude-oauth-token")"
export FIRSTROLE_MCP_TOKEN="$(cat "$HOME/.firstrole-mcp-token")"
mkdir -p "$HOME/runs"
log="$HOME/runs/$(date +%Y-%m-%d-%H%M).log"
TOOLS="WebSearch,WebFetch,mcp__firstrole__get_brief,mcp__firstrole__read_page,mcp__firstrole__submit_job,mcp__firstrole__list_jobs,mcp__firstrole__remove_job,mcp__firstrole__confirm_full_time,mcp__firstrole__confirm_employer,mcp__firstrole__add_companies,mcp__firstrole__report_lead,mcp__firstrole__publish_linkedin_job"
# Work still waiting (leads, plus watched companies not opened today), asked of
# 1St-Role over 127.0.0.1.
work_waiting() {
  python3 - <<'PY'
import json, os, urllib.request
body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "get_brief", "arguments": {}}}).encode()
req = urllib.request.Request("http://127.0.0.1:8790/mcp", data=body, headers={
    "content-type": "application/json", "accept": "application/json, text/event-stream",
    "authorization": "Bearer " + os.environ["FIRSTROLE_MCP_TOKEN"]})
try:
    result = json.load(urllib.request.urlopen(req, timeout=60))["result"]
    brief = json.loads(result["content"][0]["text"])
    print(int(brief.get("leads_waiting", 0)) + int(brief.get("companies_waiting", 0)) + len(brief.get("companies_to_confirm", [])))
except Exception:
    print(0)
PY
}
# Every step goes to the .jsonl trace; the .log keeps the final summary.
# A session that ends while leads or watched companies are still waiting is followed
# by another, up to 3 sessions and 100 minutes in all.
started=$(date +%s)
for session in 1 2 3; do
  left=$(( 100 * 60 - ($(date +%s) - started) ))
  [ "$left" -gt 600 ] || break
  prompt="$(cat "$HOME/research-prompt.md")"
  [ "$session" -gt 1 ] && prompt="$prompt

This is continuation session $session of this run: an earlier session stopped while leads or watched companies were still waiting. Call get_brief and carry on with step 4 (leads_to_find_on_company_sites), then 5 (watched_companies_with_openings) and 6."
  echo "== session $session" >> "$log"
  timeout "$left" "$HOME/.local/bin/claude" -p "$prompt" --output-format stream-json --verbose \
    --mcp-config "$HOME/firstrole-mcp.json" --strict-mcp-config --allowedTools "$TOOLS" --disallowedTools "Agent,Task" \
    >> "$log.jsonl" 2>>"$log.err" || echo "Session ended with status $?" >> "$log"
  [ "$(work_waiting)" -gt 0 ] || break
done
python3 - "$log.jsonl" >> "$log" <<'PY'
import json, sys
steps = tools = 0
result = ""
for line in open(sys.argv[1]):
    try: event = json.loads(line)
    except ValueError: continue
    if event.get("type") == "assistant":
        steps += 1
        tools += sum(1 for part in event.get("message", {}).get("content", []) if part.get("type") == "tool_use")
    if event.get("type") == "result":
        result = event.get("result") or event.get("subtype", "")
        print(f"turns={event.get('num_turns')} duration_s={round((event.get('duration_ms') or 0)/1000)} tool_calls={tools}")
        print(result)
PY
find "$HOME/runs" -name '*.log*' -mtime +30 -delete
