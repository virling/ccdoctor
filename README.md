# ccdoctor

Checks your Claude Code setup and reports what is broken or registered but not wired up. One command, read-only, zero dependencies.

Typical catch: an MCP server is registered but the hooks that make it useful are missing from `settings.json`, so it silently does nothing.

## Requirements

- Node.js 20 or newer

## Install

Run it from your project, or any folder inside it. ccdoctor walks up to the project folder Claude Code uses:

```bash
npx @virling/ccdoctor
```

### Check every session automatically

Install it as a Claude Code plugin and it runs at the start of every session. It stays silent when everything is fine, and when something is broken you see a one-line warning and Claude is told the details:

```
/plugin marketplace add virling/agentmem
/plugin install ccdoctor@virling
```

The session-start check skips `--probe` and skips transcripts over 50 MB, so it only reads files and usually finishes in under a second.

## Example

```
$ npx @virling/ccdoctor
Settings
  ok    ~/.claude/settings.json

Hooks
  ok    PreToolUse [user] ~/.claude/hooks/block-unsigned-push.sh
  fail  SessionStart [user] node: script not found: ~/tools/old.js

MCP servers
  ok    agentmem (user): ~/projects/memory/bin/agentmem.js
  info  linear (local, http): remote, not checked

Plugins
  ok    swift-lsp@claude-plugins-official

Wiring
  warn  agentmem: MCP server registered but its hooks are missing

4 ok, 1 warn, 1 fail
```

Exit code is 1 when any check fails.

## Checks

- **Settings.** `~/.claude/settings.json` (or `$CLAUDE_CONFIG_DIR/settings.json`), and `.claude/settings.json` and `.claude/settings.local.json` in the current folder. Invalid JSON fails.
- **Hooks.** Every `command` hook in those files. The executable must exist on `PATH` or as a file (`~` and `$CLAUDE_PROJECT_DIR` are expanded). For `node`, `bash`, `python3` and similar, the script path must exist too. A script run directly without the executable bit warns. Only the first command of a shell line is checked.
- **MCP servers.** User scope (`mcpServers` in `~/.claude.json`), local scope (`projects[<this folder>].mcpServers` in `~/.claude.json`) project scope (`.mcp.json`), and servers shipped by enabled plugins (their `.mcp.json` or `mcpServers` in `.claude-plugin/plugin.json`, with `${CLAUDE_PLUGIN_ROOT}` expanded). For stdio servers the command must resolve. A name defined in more than one scope warns. `env` values, headers and URLs are never printed.
- **Plugins.** Each plugin set to `true` in `enabledPlugins` must have a folder under `~/.claude/plugins/cache/<marketplace>/<plugin>/`. Missing ones warn.
- **Wiring.** A stdio MCP server named `agentmem`, or whose package ships `hooks/hooks.json`, warns when no hook command (in settings or enabled plugins) mentions its name or package folder.
- **Permissions.** Reads this project's Claude Code transcripts from the last 7 days, including subagents, and counts the tool calls you approved by hand. A folder outside the project that caused 5 or more `outsideReadsBlocked` prompts warns, unless it is already in `permissions.additionalDirectories`. Add it there or with `/add-dir` to stop those prompts. For details per session, run `npx @virling/subagents`.
- **Probe** (`--probe`). Starts each stdio server, sends `initialize`, `notifications/initialized` and `tools/list`, reports the tool count or the error, then kills it. http and sse servers are not probed.

## Options

```
ccdoctor                  check settings, hooks, MCP servers and plugins
ccdoctor --probe          also start each stdio MCP server and list its tools
ccdoctor --timeout <s>    probe timeout in seconds (default 10)
ccdoctor --json           print results as JSON
ccdoctor hook             SessionStart hook mode: prints a warning only when something is wrong
ccdoctor --help
```

ccdoctor never writes to your configuration.

## More tools from Virling

- [agentmem](https://github.com/virling/agentmem): project memory for AI coding agents, shared across Claude Code, Cursor, Codex and other MCP clients.
- [ciwhy](https://github.com/virling/ciwhy): finds the real error in a failed GitHub Actions run and tells you if it is flaky.
- [commitcheck](https://github.com/virling/commitcheck): checks commit messages against simple rules, including AI tool attribution, in a git hook and in CI.
- [npmship](https://github.com/virling/npmship): releases an npm package and verifies it landed on npm, in CI and on GitHub.
- [reposync](https://github.com/virling/reposync): keeps shared files such as CI workflows identical across sibling repos.
- [rulecheck](https://github.com/virling/rulecheck): lints CLAUDE.md, AGENTS.md and other agent rule files for stale paths, missing scripts and duplicates.
- [subagents](https://github.com/virling/subagents): reviews what Claude Code subagents did in a session and flags repeated or wasted work.

## License

[PolyForm Noncommercial 1.0.0](LICENSE)
