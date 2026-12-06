#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const action = process.argv[2] || "get";
const input = fs.readFileSync(0, "utf8");
const fields = {};
for (const line of input.split(/\r?\n/)) {
  const eq = line.indexOf("=");
  if (eq > 0) fields[line.slice(0, eq)] = line.slice(eq + 1);
}
if (action !== "get" || fields.protocol !== "https" || fields.host !== "github.com") process.exit(0);

const configDir = process.env.GHUB_CONFIG_DIR || path.join(os.homedir(), ".config", "github-ops");
let config = {};
try { config = JSON.parse(fs.readFileSync(path.join(configDir, "config.json"), "utf8")); } catch {}
const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || config.token;
if (!token) process.exit(0);

process.stdout.write(`username=x-access-token\npassword=${token}\n\n`);
