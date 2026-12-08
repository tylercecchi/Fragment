#!/usr/bin/env node
/*
 * `npx fragment`: runs Fragment on this machine. One local server for the app and its API, on
 * 127.0.0.1 only; projects are kept in the person's own app-data folder; rounds run on their own
 * Claude Code, signed in with their own plan. Fragment never sees or stores their Claude login.
 */
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

if (args.includes("--help") || args.includes("-h")) {
  console.log(`Fragment: a notes-first design tool that runs on your Claude plan.

Usage: npx fragment [--port <n>] [--no-open]

  --port <n>   Serve on this port (default: the first free one from 4321)
  --no-open    Don't open the browser

Projects are kept in ${dataDir()}
Set FRAGMENT_DATA_DIR to keep them somewhere else.`);
  process.exit(0);
}

const [major] = process.versions.node.split(".").map(Number);
if (major < 20) {
  console.error(`Fragment needs Node 20 or newer; this is Node ${process.versions.node}. Get it at https://nodejs.org`);
  process.exit(1);
}

const server = path.join(root, "dist", "fragment-server.js");
const client = path.join(root, "dist", "client");
if (!fs.existsSync(server) || !fs.existsSync(path.join(client, "index.html"))) {
  console.error("Fragment isn't built. From its folder, run: npm run build");
  process.exit(1);
}

/** Where projects live: the platform's place for app data, unless FRAGMENT_DATA_DIR says otherwise. */
function dataDir() {
  if (process.env.FRAGMENT_DATA_DIR) return process.env.FRAGMENT_DATA_DIR;
  const home = os.homedir();
  if (process.platform === "darwin") return path.join(home, "Library", "Application Support", "Fragment");
  if (process.platform === "win32") return path.join(process.env.APPDATA ?? path.join(home, "AppData", "Roaming"), "Fragment");
  return path.join(process.env.XDG_DATA_HOME ?? path.join(home, ".local", "share"), "fragment");
}

/** The first free port from `from`, on 127.0.0.1. */
function freePort(from) {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", (error) => (error.code === "EADDRINUSE" && from < 65535 ? resolve(freePort(from + 1)) : reject(error)));
    probe.listen(from, "127.0.0.1", () => probe.close(() => resolve(from)));
  });
}

/** Whether Claude Code is installed, and its version. Fragment checks the sign-in itself, in the app. */
function claudeVersion() {
  return new Promise((resolve) => {
    execFile(process.env.FRAGMENT_CLAUDE_BIN ?? "claude", ["--version"], { timeout: 10_000, shell: process.platform === "win32" }, (error, stdout) =>
      resolve(error ? null : String(stdout).trim()));
  });
}

const portArg = args.indexOf("--port");
const asked = portArg >= 0 ? Number(args[portArg + 1]) : Number(process.env.FRAGMENT_PORT ?? 0);
const port = asked > 0 ? asked : await freePort(4321);
const data = dataDir();
fs.mkdirSync(data, { recursive: true });

const claude = await claudeVersion();
if (!claude) {
  console.log(`
Fragment runs rounds on Claude Code, signed in with your own Claude plan, and it isn't installed here.
Install it (https://claude.com/claude-code), run \`claude\` once to sign in, then restart Fragment.
You can also add an Anthropic API key in Fragment's profile menu instead.
`);
}

process.env.FRAGMENT_PORT = String(port);
process.env.FRAGMENT_DATA_DIR = data;
process.env.FRAGMENT_CLIENT_DIR = client;
process.env.FRAGMENT_DEFAULT_PROVIDER = "plan";

await import(server);

const url = `http://127.0.0.1:${port}`;
console.log(`Projects: ${data}${claude ? `\nClaude Code: ${claude}` : ""}\nPress Ctrl+C to stop.`);
if (!args.includes("--no-open")) {
  const [cmd, ...rest] = process.platform === "darwin" ? ["open", url] : process.platform === "win32" ? ["cmd", "/c", "start", "", url] : ["xdg-open", url];
  spawn(cmd, rest, { stdio: "ignore", detached: true }).on("error", () => console.log(`Open ${url} in your browser.`)).unref();
}
