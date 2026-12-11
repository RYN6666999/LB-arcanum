#!/usr/bin/env bash
set -euo pipefail

UID_NUM="$(id -u)"
MCP_PLIST="$HOME/Library/LaunchAgents/com.ryan.gbrain-mcp.plist"
TUNNEL_PLIST="$HOME/Library/LaunchAgents/com.ryan.gbrain-tunnel.plist"
URL="https://gbrain-mcp.3141919ryanfeofjpewfp.uk"

case "${1:-status}" in
  start)
    launchctl bootstrap "gui/${UID_NUM}" "$MCP_PLIST" 2>/dev/null || launchctl kickstart -k "gui/${UID_NUM}/com.ryan.gbrain-mcp"
    launchctl bootstrap "gui/${UID_NUM}" "$TUNNEL_PLIST" 2>/dev/null || launchctl kickstart -k "gui/${UID_NUM}/com.ryan.gbrain-tunnel"
    echo "[OK] gbrain-mcp + gbrain-tunnel started"
    ;;
  stop|rollback)
    launchctl bootout "gui/${UID_NUM}/com.ryan.gbrain-tunnel" 2>/dev/null || true
    launchctl bootout "gui/${UID_NUM}/com.ryan.gbrain-mcp" 2>/dev/null || true
    echo "[OK] gbrain-mcp + gbrain-tunnel stopped (gemini-hands 7676 untouched)"
    ;;
  restart)
    launchctl kickstart -k "gui/${UID_NUM}/com.ryan.gbrain-mcp"
    launchctl kickstart -k "gui/${UID_NUM}/com.ryan.gbrain-tunnel"
    echo "[OK] gbrain-mcp + gbrain-tunnel restarted"
    ;;
  password)
    tr -d '\n' < "$HOME/.gbrain/oauth-owner-token" | pbcopy
    echo "[OK] Owner token copied to clipboard (from ~/.gbrain/oauth-owner-token)"
    ;;
  status)
    echo "--- local /health ---"
    curl -s http://127.0.0.1:4242/health || echo "DOWN"
    echo ""
    echo "--- public /mcp (expect 401) ---"
    curl -s -o /dev/null -w "HTTP %{http_code}\n" "${URL}/mcp" || echo "DOWN"
    ;;
  *)
    echo "Usage: $0 {status|start|stop|restart|rollback|password}"
    exit 1
    ;;
esac
