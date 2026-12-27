#!/usr/bin/env bash
# Jambavan installer — macOS / Linux / WSL / Git Bash.
# One command. Finds supported coding agents and registers Jambavan where the
# host config can be updated safely; otherwise prints exact manual steps.
#
#   curl -fsSL https://raw.githubusercontent.com/beingmartinbmc/jambavan/main/install.sh | bash
set -euo pipefail

GREEN='\033[32m'; YELLOW='\033[33m'; DIM='\033[2m'; BOLD='\033[1m'; RESET='\033[0m'
ok()   { printf "  ${GREEN}✓${RESET} %s\n" "$1"; }
skip() { printf "  ${DIM}·${RESET} %s\n" "$1"; }
warn() { printf "  ${YELLOW}!${RESET} %s\n" "$1"; }

printf "${BOLD}Jambavan install${RESET}\n\n"

# --- Node version check -------------------------------------------------------
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 22.16+ on 22.x or 24 through 26 is required. Install it from https://nodejs.org and re-run." >&2
  exit 1
fi
IFS=. read -r node_major node_minor _ <<< "$(node -p "process.versions.node")"
if [ "$node_major" -lt 22 ] || [ "$node_major" -eq 23 ] || { [ "$node_major" -eq 22 ] && [ "$node_minor" -lt 16 ]; } || [ "$node_major" -ge 27 ]; then
  echo "Node.js 22.16+ on 22.x or 24 through 26 is required (found $(node -v)). Install a supported version and re-run." >&2
  exit 1
fi
ok "Node $(node -v)"

# Pre-fetch the npx cache so the first real tool call an agent makes isn't
# the one paying for the download.
if ! npx -y jambavan --help >/dev/null 2>&1; then
  echo "Package preflight failed: npx could not install or run jambavan." >&2
  exit 1
fi

# --- Opt-in tools prompt ------------------------------------------------------
# Detect non-interactive (piped) run: stdin is not a tty.
allow_write=0
allow_bash=0
if [ -t 0 ]; then
  printf "\nEnable opt-in tools?\n"
  printf "  write_file / patch_file / jambavan_compress_prompt  (JAMBAVAN_ALLOW_WRITE=1)\n"
  printf "  bash                                           (JAMBAVAN_ALLOW_BASH=1)\n"
  printf "These are disabled by default for safety. You can change this later by\n"
  printf "editing the 'env' block in your agent's MCP config.\n\n"
  printf "  Enable write tools? [y/N] "
  read -r ans_write </dev/tty
  [[ "$ans_write" =~ ^[Yy]$ ]] && allow_write=1
  printf "  Enable bash tool?   [y/N] "
  read -r ans_bash </dev/tty
  [[ "$ans_bash" =~ ^[Yy]$ ]] && allow_bash=1
  echo
else
  warn "Non-interactive run: write_file, patch_file, bash, and jambavan_compress_prompt are disabled by default."
  warn "Re-run the installer in a terminal to enable them, or set JAMBAVAN_ALLOW_WRITE=1 / JAMBAVAN_ALLOW_BASH=1"
  warn "in your agent's MCP server env config."
  echo
fi

found=0

# --- Claude Code -------------------------------------------------------------
if command -v claude >/dev/null 2>&1; then
  found=1
  # Build env flags for opt-in tools.
  claude_env_flags=""
  [ "$allow_write" -eq 1 ] && claude_env_flags="$claude_env_flags -e JAMBAVAN_ALLOW_WRITE=1"
  [ "$allow_bash"  -eq 1 ] && claude_env_flags="$claude_env_flags -e JAMBAVAN_ALLOW_BASH=1"
  if claude mcp list 2>/dev/null | grep -q '^jambavan'; then
    skip "Claude Code — already registered"
  # shellcheck disable=SC2086
  elif claude mcp add $claude_env_flags jambavan -- npx -y jambavan >/dev/null 2>&1; then
    ok "Claude Code — registered"
  else
    warn "Claude Code — found but registration failed; try: claude mcp add$claude_env_flags jambavan -- npx -y jambavan"
  fi
else
  skip "Claude Code — not found"
fi

# --- Codex CLI -----------------------------------------------------------------
if command -v codex >/dev/null 2>&1; then
  found=1
  codex_env_flags=""
  [ "$allow_write" -eq 1 ] && codex_env_flags="$codex_env_flags -e JAMBAVAN_ALLOW_WRITE=1"
  [ "$allow_bash"  -eq 1 ] && codex_env_flags="$codex_env_flags -e JAMBAVAN_ALLOW_BASH=1"
  if codex mcp list 2>/dev/null | grep -q 'jambavan'; then
    skip "Codex CLI — already registered"
  # shellcheck disable=SC2086
  elif codex mcp add $codex_env_flags jambavan -- npx -y jambavan >/dev/null 2>&1; then
    ok "Codex CLI — registered"
  else
    warn "Codex CLI — found but registration failed; try: codex mcp add$codex_env_flags jambavan -- npx -y jambavan"
  fi
else
  skip "Codex CLI — not found"
fi

# --- Cursor (global ~/.cursor/mcp.json) ---------------------------------------
if [ -d "$HOME/.cursor" ]; then
  found=1
  result=$(node -e '
    const fs = require("fs"), path = require("path");
    const file = process.argv[1];
    const aw = process.argv[2] === "1";
    const ab = process.argv[3] === "1";
    let cfg = {};
    if (fs.existsSync(file)) {
      try { cfg = JSON.parse(fs.readFileSync(file, "utf8")); }
      catch (error) {
        console.error(`Malformed JSON in ${file}: ${error.message}`);
        process.exit(2);
      }
    }
    if (!cfg || Array.isArray(cfg) || typeof cfg !== "object") {
      console.error(`Invalid MCP config in ${file}: expected a JSON object`);
      process.exit(2);
    }
    if (cfg.mcpServers !== undefined &&
        (!cfg.mcpServers || Array.isArray(cfg.mcpServers) || typeof cfg.mcpServers !== "object")) {
      console.error(`Invalid MCP config in ${file}: mcpServers must be an object`);
      process.exit(2);
    }
    cfg.mcpServers = cfg.mcpServers || {};
    if (cfg.mcpServers.jambavan) { console.log("exists"); process.exit(0); }
    const entry = { command: "npx", args: ["-y", "jambavan"] };
    if (aw || ab) {
      entry.env = {};
      if (aw) entry.env.JAMBAVAN_ALLOW_WRITE = "1";
      if (ab) entry.env.JAMBAVAN_ALLOW_BASH  = "1";
    }
    cfg.mcpServers.jambavan = entry;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak`);
    const temp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(temp, JSON.stringify(cfg, null, 2) + "\n");
    fs.renameSync(temp, file);
    console.log("added");
  ' "$HOME/.cursor/mcp.json" "$allow_write" "$allow_bash") || result="error"
  case "$result" in
    added)  ok "Cursor — registered in ~/.cursor/mcp.json" ;;
    exists) skip "Cursor — already registered" ;;
    *)      echo "Cursor config was not changed. Fix ~/.cursor/mcp.json and re-run." >&2; exit 1 ;;
  esac
else
  skip "Cursor — not found"
fi

# --- Continue (documented config.yaml) ----------------------------------------
if [ -d "$HOME/.continue" ]; then
  found=1
  target="$HOME/.continue/config.yaml"
  if [ -f "$target" ]; then
    warn "Continue — $target already exists; add this entry manually:"
    printf '%s\n' \
      "mcpServers:" \
      "  - name: Jambavan" \
      "    command: npx" \
      "    args:" \
      "      - -y" \
      "      - jambavan"
    [ "$allow_write" -eq 1 ] && printf '%s\n' "    env:" "      JAMBAVAN_ALLOW_WRITE: \"1\""
    if [ "$allow_bash" -eq 1 ]; then
      [ "$allow_write" -eq 0 ] && printf '%s\n' "    env:"
      printf '%s\n' "      JAMBAVAN_ALLOW_BASH: \"1\""
    fi
  else
    temp="${target}.tmp-$$"
    printf '%s\n' \
      "name: Local config" \
      "version: 1.0.0" \
      "schema: v1" \
      "mcpServers:" \
      "  - name: Jambavan" \
      "    command: npx" \
      "    args:" \
      "      - -y" \
      "      - jambavan" > "$temp"
    [ "$allow_write" -eq 1 ] && printf '%s\n' "    env:" "      JAMBAVAN_ALLOW_WRITE: \"1\"" >> "$temp"
    if [ "$allow_bash" -eq 1 ]; then
      [ "$allow_write" -eq 0 ] && printf '%s\n' "    env:" >> "$temp"
      printf '%s\n' "      JAMBAVAN_ALLOW_BASH: \"1\"" >> "$temp"
    fi
    mv "$temp" "$target"
    ok "Continue — registered in ~/.continue/config.yaml"
  fi
else
  skip "Continue — not found"
fi

echo
if [ "$found" -eq 0 ]; then
  warn "No supported agent found on this machine (looked for Claude Code, Codex CLI, Cursor, Continue)."
  echo "Install one, then re-run this script."
else
  echo "Activate: restart your agent(s), then call jambavan_doctor once."
  echo "Uninstall:"
  echo "  Claude Code: claude mcp remove jambavan"
  echo "  Codex CLI:   codex mcp remove jambavan"
  echo "  Cursor:      remove mcpServers.jambavan from ~/.cursor/mcp.json, then restart Cursor"
  echo "  Continue:    remove the Jambavan entry from ~/.continue/config.yaml, then restart Continue"
fi
