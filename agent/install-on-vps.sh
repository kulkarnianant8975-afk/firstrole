#!/usr/bin/env bash
# One-time setup on the VPS, run as root from /opt/firstrole:
#   bash agent/install-on-vps.sh
# Creates the jobagent user, installs Claude Code for it, gives it only the MCP
# key (not the app's other secrets) and schedules the research run 4 times a day
# (06:30, 11:30, 16:30, 21:30 India time). The Max login token is added separately.
set -euo pipefail
cd /opt/firstrole
id jobagent >/dev/null 2>&1 || useradd -m -s /bin/bash jobagent
su - jobagent -c 'test -x ~/.local/bin/claude || (curl -fsSL https://claude.ai/install.sh | bash)'
install -o jobagent -g jobagent -m 644 agent/research-prompt.md /home/jobagent/research-prompt.md
install -o jobagent -g jobagent -m 644 agent/firstrole-mcp.json /home/jobagent/firstrole-mcp.json
install -o jobagent -g jobagent -m 755 agent/run-research.sh /home/jobagent/run-research.sh
umask 077
grep '^FIRSTROLE_MCP_TOKEN=' .env | cut -d= -f2- > /home/jobagent/.firstrole-mcp-token
chown jobagent:jobagent /home/jobagent/.firstrole-mcp-token
# The server clock is UTC: 01, 06, 11 and 16 UTC are 06:30, 11:30, 16:30 and 21:30 in India.
echo '0 1,6,11,16 * * * jobagent /home/jobagent/run-research.sh' > /etc/cron.d/firstrole-research
chmod 644 /etc/cron.d/firstrole-research
echo "Installed: $(su - jobagent -c '~/.local/bin/claude --version')"
test -s /home/jobagent/.claude-oauth-token && echo "Max login token present." || echo "Max login token missing: add it before the first run."
