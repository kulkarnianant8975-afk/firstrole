#!/usr/bin/env bash
# Daily 1St-Role research run on the VPS, as the jobagent user, on the owner's
# Claude Max plan. Talks to 1St-Role over 127.0.0.1 only. One run at a time.
set -euo pipefail
cd "$HOME"
exec 9>"$HOME/.research.lock"
flock -n 9 || { echo "Another run is in progress."; exit 0; }
export CLAUDE_CODE_OAUTH_TOKEN="$(cat "$HOME/.claude-oauth-token")"
export FIRSTROLE_MCP_TOKEN="$(cat "$HOME/.firstrole-mcp-token")"
mkdir -p "$HOME/runs"
log="$HOME/runs/$(date +%Y-%m-%d-%H%M).log"
timeout 75m "$HOME/.local/bin/claude" -p "$(cat "$HOME/research-prompt.md")" \
  --mcp-config "$HOME/firstrole-mcp.json" --strict-mcp-config \
  --allowedTools "WebSearch,WebFetch,mcp__firstrole__get_brief,mcp__firstrole__read_page,mcp__firstrole__submit_job,mcp__firstrole__list_jobs,mcp__firstrole__remove_job,mcp__firstrole__confirm_full_time,mcp__firstrole__add_companies" \
  > "$log" 2>&1 || echo "Run ended with status $?" >> "$log"
find "$HOME/runs" -name '*.log' -mtime +30 -delete
