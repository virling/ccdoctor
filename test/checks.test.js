import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { doctor, format, hookOutput } from "../src/checks.js";
import { paths } from "../src/config.js";
import { FAKE_SERVER, tmp, write } from "./helpers.js";

function setup() {
  const home = tmp();
  const cwd = path.join(home, "proj");
  fs.mkdirSync(cwd);
  const config = path.join(home, "cfg");
  return { home, cwd, config, p: paths({ env: { CLAUDE_CONFIG_DIR: config, PATH: process.env.PATH }, home, cwd }) };
}
const find = (results, section, name) => results.find((r) => r.section === section && r.name.startsWith(name));

test("invalid settings JSON fails and missing hook scripts fail", async () => {
  const { cwd, config, p } = setup();
  write(path.join(cwd, ".claude", "settings.local.json"), "{ nope");
  write(path.join(config, "settings.json"), {
    hooks: { SessionStart: [{ hooks: [{ type: "command", command: "node ~/gone.js hook" }] }] },
  });
  const results = await doctor(p);
  assert.match(find(results, "Settings", "~/proj/.claude/settings.local.json").detail, /invalid JSON/);
  assert.equal(find(results, "Hooks", "SessionStart").level, "fail");
  assert.match(format(results), /\d+ ok, 0 warn, 2 fail$/);
});

test("MCP servers resolve commands, warn on duplicates and never print env", async () => {
  const { cwd, config, p } = setup();
  write(path.join(config, ".claude.json"), {
    mcpServers: { dup: { command: "node", args: ["-e", "1"], env: { API_KEY: "sk-secret-value" } } },
    projects: { [cwd]: { mcpServers: { missing: { command: "no-such-binary-xyz" } } } },
  });
  write(path.join(cwd, ".mcp.json"), { mcpServers: { dup: { type: "http", url: "https://x", headers: { Authorization: "Bearer tok-secret" } } } });
  const results = await doctor(p);
  assert.equal(find(results, "MCP servers", "missing (local)").level, "fail");
  assert.match(results.find((r) => r.name === "dup").detail, /user, project/);
  assert.doesNotMatch(JSON.stringify(results), /secret/);
});

test("probe reports tools for stdio servers and skips remote ones", async () => {
  const { home, config, p } = setup();
  const server = write(path.join(home, "server.cjs"), FAKE_SERVER);
  write(path.join(config, ".claude.json"), {
    mcpServers: { fake: { command: "node", args: [server] }, remote: { type: "sse", url: "https://x" } },
  });
  const results = await doctor(p, { probe: true, timeout: 5000 });
  assert.equal(find(results, "Probe", "fake").detail, "2 tools");
  assert.match(find(results, "Probe", "remote").detail, /not probed/);
});

test("enabled plugins missing from the cache warn", async () => {
  const { config, p } = setup();
  fs.mkdirSync(path.join(config, "plugins", "cache", "market", "here", "1.0.0"), { recursive: true });
  write(path.join(config, "settings.json"), { enabledPlugins: { "here@market": true, "gone@market": true, "off@market": false } });
  const results = await doctor(p);
  assert.equal(find(results, "Plugins", "here@market").level, "ok");
  assert.equal(find(results, "Plugins", "gone@market").level, "warn");
  assert.equal(find(results, "Plugins", "off@market"), undefined);
});

test("MCP server whose package ships hooks warns until a hook references it", async () => {
  const { home, config, p } = setup();
  const pkg = path.join(home, "tool");
  write(path.join(pkg, "package.json"), {});
  write(path.join(pkg, "hooks", "hooks.json"), {});
  const bin = write(path.join(pkg, "bin", "tool.js"), "");
  write(path.join(config, ".claude.json"), { mcpServers: { mytool: { command: "node", args: [bin, "mcp"] }, agentmem: { command: "node", args: ["-e", "1"] } } });
  let results = await doctor(p);
  assert.equal(find(results, "Wiring", "mytool").detail, "MCP server registered but its hooks are missing");
  assert.equal(find(results, "Wiring", "agentmem").level, "warn");
  write(path.join(config, "settings.json"), {
    hooks: { SessionStart: [{ hooks: [{ type: "command", command: `node ${bin} hook` }, { type: "command", command: "agentmem hook x" }] }] },
  });
  results = await doctor(p);
  assert.equal(find(results, "Wiring", "mytool").level, "ok");
  assert.equal(find(results, "Wiring", "agentmem").level, "ok");
});

test("MCP servers shipped by enabled plugins are checked and probed", async () => {
  const { config, p } = setup();
  const dir = path.join(config, "plugins", "cache", "market", "tool", "1.0.0");
  write(path.join(config, "settings.json"), { enabledPlugins: { "tool@market": true } });
  write(path.join(dir, "server.js"), FAKE_SERVER);
  write(path.join(dir, ".mcp.json"), { mcpServers: { live: { command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/server.js"] } } });
  write(path.join(dir, ".claude-plugin", "plugin.json"), { mcpServers: "./extra.json" });
  write(path.join(dir, "extra.json"), { mcpServers: { broken: { command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/gone.js"] } } });
  const results = await doctor(p, { probe: true });
  assert.equal(find(results, "MCP servers", "live (plugin tool@market)").level, "ok");
  assert.equal(find(results, "MCP servers", "broken (plugin tool@market)").level, "fail");
  assert.equal(find(results, "Probe", "live (plugin tool@market)").detail, "2 tools");
});

test("project config is found when run from a subfolder", async () => {
  const { home, cwd, config, p } = setup();
  write(path.join(home, ".claude.json"), {});
  write(path.join(config, ".claude.json"), { projects: { [cwd]: { mcpServers: { local: { command: "node" } } } } });
  write(path.join(cwd, ".mcp.json"), { mcpServers: { shared: { command: "node" } } });
  const sub = path.join(cwd, "src", "deep");
  fs.mkdirSync(sub, { recursive: true });
  const results = await doctor({ ...p, cwd: sub });
  assert.equal(find(results, "Settings", "project root").name, "project root ~/proj");
  assert.equal(find(results, "MCP servers", "local (local)").level, "ok");
  assert.equal(find(results, "MCP servers", "shared (project)").level, "ok");
});

test("hook mode is silent when all is well and warns otherwise", async () => {
  const { config, p } = setup();
  write(path.join(config, "settings.json"), {});
  assert.equal(hookOutput(await doctor(p)), null);
  write(path.join(config, ".claude.json"), { mcpServers: { agentmem: { command: "node", args: [path.join(config, "settings.json")] } } });
  const out = hookOutput(await doctor(p));
  assert.match(out.systemMessage, /^ccdoctor: 1 problem in your Claude Code setup\. warn Wiring: agentmem: MCP server registered but its hooks are missing\./);
  assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
  assert.match(out.hookSpecificOutput.additionalContext, /Tell the user/);
});

test("hook command reads cwd from stdin and prints nothing when clean", () => {
  const { home, cwd, config } = setup();
  write(path.join(config, "settings.json"), {});
  const bin = new URL("../bin/ccdoctor.js", import.meta.url).pathname;
  const env = { ...process.env, CLAUDE_CONFIG_DIR: config, HOME: home };
  assert.equal(execFileSync("node", [bin, "hook"], { input: JSON.stringify({ cwd }), env, encoding: "utf8" }), "");
  write(path.join(cwd, ".claude", "settings.json"), "{ nope");
  const out = JSON.parse(execFileSync("node", [bin, "hook"], { input: JSON.stringify({ cwd }), env, encoding: "utf8" }));
  assert.match(out.systemMessage, /invalid JSON/);
});

test("plugin manifest matches package.json and its hook runs ccdoctor", () => {
  const read = (f) => JSON.parse(fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8"));
  assert.equal(read(".claude-plugin/plugin.json").version, read("package.json").version);
  assert.match(read("hooks/hooks.json").hooks.SessionStart[0].hooks[0].command, /bin\/ccdoctor\.js" hook$/);
});

test("folders read outside the project in recent sessions warn unless already added", async () => {
  const { home, cwd, config, p } = setup();
  const other = path.join(home, "other");
  const added = path.join(home, "added");
  fs.mkdirSync(path.join(other, ".git"), { recursive: true });
  const lines = (dir, n, start) =>
    Array.from({ length: n }, (_, i) => [
      { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: `t${start + i}`, name: "Bash", input: { command: `sed -n 1,5p ${dir}/src/a.js` } }] } },
      { type: "user", cwd, permissionDecision: { decision: "accept", source: "user_temporary", reasonCode: "outsideReadsBlocked" }, message: { role: "user", content: [{ type: "tool_result", tool_use_id: `t${start + i}`, content: "ok" }] } },
    ]).flat().map((e) => JSON.stringify(e)).join("\n");
  const dir = path.join(config, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  write(path.join(dir, "s1.jsonl"), `${lines(other, 5, 0)}\n${lines(added, 5, 10)}\nnot json`);
  write(path.join(dir, "old.jsonl"), lines(path.join(home, "stale"), 5, 20));
  const old = new Date(Date.now() - 30 * 86400000);
  fs.utimesSync(path.join(dir, "old.jsonl"), old, old);
  write(path.join(cwd, ".claude", "settings.json"), { permissions: { additionalDirectories: ["~/added"] } });
  const results = (await doctor(p)).filter((r) => r.section === "Permissions");
  assert.deepEqual(results.map((r) => [r.level, r.name]), [["info", "10 permission prompts approved by hand in the last 7 days"], ["warn", "~/other"]]);
  assert.match(results[1].detail, /5 prompts for reads outside the project/);
});

test("paths that are not existing folders are not blamed for outside reads", async () => {
  const { home, cwd, config, p } = setup();
  fs.mkdirSync(path.join(home, "other"));
  write(path.join(home, "keys", "id_server"), "key");
  const command = `ls ${home}/other ${home}/gone ${home}/*/src // > /dev/null; ssh -i ${home}/keys/id_server host`;
  const lines = Array.from({ length: 5 }, (_, i) => [
    { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: `t${i}`, name: "Bash", input: { command } }] } },
    { type: "user", cwd, permissionDecision: { decision: "accept", source: "user_temporary", reasonCode: "outsideReadsBlocked" }, message: { role: "user", content: [{ type: "tool_result", tool_use_id: `t${i}`, content: "ok" }] } },
  ]).flat().map((e) => JSON.stringify(e)).join("\n");
  write(path.join(config, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), "s1.jsonl"), lines);
  const results = (await doctor(p)).filter((r) => r.section === "Permissions" && r.level === "warn");
  assert.deepEqual(results.map((r) => r.name), ["~/other"]);
});

test("malformed hooks and servers are reported instead of crashing", async () => {
  const { config, p } = setup();
  write(path.join(config, "settings.json"), {
    hooks: { SessionStart: [{ hooks: [{ type: "command" }] }, { hooks: { type: "command", command: "x" } }, null] },
  });
  write(path.join(config, ".claude.json"), { mcpServers: { bad: null, nocmd: { type: "stdio" } } });
  const results = await doctor(p);
  assert.equal(find(results, "Hooks", "SessionStart").detail, "hook has no command");
  assert.equal(find(results, "MCP servers", "bad (user)").detail, "invalid server config");
  assert.equal(find(results, "MCP servers", "nocmd (user)").detail, "no command");
});

test("hook names never include arguments or inline secrets", async () => {
  const { config, p } = setup();
  write(path.join(config, "settings.json"), {
    hooks: { SessionStart: [{ hooks: [{ type: "command", command: "API_TOKEN=sk-SECRET no-such-tool-xyz -H 'Authorization: Bearer ghp_SECRET'" }] }] },
  });
  const results = await doctor(p);
  assert.equal(find(results, "Hooks", "SessionStart").name, "SessionStart [user] no-such-tool-xyz");
  assert.doesNotMatch(format(results), /SECRET/);
});

test("wiring matches the server name as a whole word", async () => {
  const { config, p } = setup();
  const pkg = path.join(config, "pkg");
  write(path.join(pkg, "package.json"), {});
  write(path.join(pkg, "hooks", "hooks.json"), {});
  const server = write(path.join(pkg, "server.js"), "");
  write(path.join(config, ".claude.json"), { mcpServers: { mem: { command: "node", args: [server] } } });
  write(path.join(config, "settings.json"), { hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo memory" }] }] } });
  assert.equal(find(await doctor(p), "Wiring", "mem").level, "warn");
});

test("subagent transcripts count toward outside reads", async () => {
  const { home, cwd, config, p } = setup();
  const other = path.join(home, "other");
  fs.mkdirSync(path.join(other, ".git"), { recursive: true });
  const lines = Array.from({ length: 5 }, (_, i) => [
    { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: `t${i}`, name: "Read", input: { file_path: `${other}/a.js` } }] } },
    { type: "user", cwd, permissionDecision: { source: "user_temporary", reasonCode: "outsideReadsBlocked" }, message: { role: "user", content: [{ type: "tool_result", tool_use_id: `t${i}`, content: "ok" }] } },
  ]).flat().map((e) => JSON.stringify(e)).join("\n");
  write(path.join(config, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), "s1", "subagents", "agent-1.jsonl"), lines);
  assert.equal(find(await doctor(p), "Permissions", "~/other").level, "warn");
});

test("CLI exit codes, JSON output and bad hook input", () => {
  const { home, cwd, config } = setup();
  const bin = new URL("../bin/ccdoctor.js", import.meta.url).pathname;
  const env = { ...process.env, CLAUDE_CONFIG_DIR: config, HOME: home };
  const run = (args, input) => spawnSync("node", [bin, ...args], { cwd, env, input, encoding: "utf8" });
  assert.equal(run(["--nope"]).status, 2);
  assert.equal(run(["--timeout", "abc"]).status, 2);
  assert.equal(run(["--timeout", "3000000"]).status, 2);
  write(path.join(config, "settings.json"), {});
  const ok = run(["--json"]);
  assert.equal(ok.status, 0);
  assert.deepEqual(Object.keys(JSON.parse(ok.stdout)), ["results", "summary"]);
  write(path.join(cwd, ".claude", "settings.json"), "{ nope");
  assert.equal(run([]).status, 1);
  assert.equal(run(["hook"], "not json").status, 0);
});
