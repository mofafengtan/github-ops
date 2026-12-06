#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runAuthLogin } from "./auth-login.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

const API = "https://api.github.com";
const UPLOADS = "https://uploads.github.com";
const VERSION = "2022-11-28";
const CONFIG_DIR = process.env.GHUB_CONFIG_DIR || path.join(os.homedir(), ".config", "github-ops");
const CONFIG_FILE = path.join(CONFIG_DIR, "config.json");
const CACHE_FILE = path.join(CONFIG_DIR, "token-cache.json");
const SSH_KEY = path.join(os.homedir(), ".ssh", "github_ops_ed25519");
const APP_KEY_DEFAULT = path.join(CONFIG_DIR, "app-private-key.pem");
const MAX_OUTPUT = 500_000;
let DRY_RUN = false;

const b64u = (value) => Buffer.from(value).toString("base64url");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fail(message, code = 1) {
  const error = new Error(message);
  error.exitCode = code;
  throw error;
}

function ensureDir(dir, mode = 0o700) {
  fs.mkdirSync(dir, { recursive: true, mode });
  try { fs.chmodSync(dir, mode); } catch {}
}

function readJson(file, fallback = {}) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}

function writeJson(file, value, mode = 0o600) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode });
  fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, file);
}

function expandHome(value) {
  if (!value) return value;
  return value.startsWith("~/") ? path.join(os.homedir(), value.slice(2)) : value;
}

function parseArgs(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") { opts._.push(...argv.slice(i + 1)); break; }
    if (arg.startsWith("-")) {
      let [key, ...rest] = arg.replace(/^-{1,2}/, "").split("=");
      key = key.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      let value;
      if (rest.length) value = rest.join("=");
      else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith("-")) value = argv[++i];
      else value = true;
      if (key === "f" || key === "F") {
        opts.f ||= [];
        opts.f.push([key === "f" ? "-f" : "-F", value]);
      } else if (["fields", "param"].includes(key)) {
        opts[key] ||= [];
        opts[key].push(value);
      } else {
        opts[key] ??= value;
      }
    } else {
      opts._.push(arg);
    }
  }
  return opts;
}

function help() {
  console.log(`github-ops — GitHub App / PAT CLI (zero cookies, no gh dependency)

Auth:
  auth login [--classic] [--no-browser]  Open GitHub, verify a PAT, and save it securely
  auth login --token-stdin              Read PAT from stdin for automation
  auth status [--json]                 Show auth source, App/installation, token TTL, permissions
  auth token [--quiet]                 Mint or reuse a token; print it only on explicit request
  auth reset                           Drop cached installation token
  auth app                             Show GitHub App metadata (requires App JWT)
  auth installations [--per-page N]     List App installations to find installation IDs
  whoami                               Resolve the authenticated identity

Universal:
  api <METHOD> <PATH> [options]        Raw GitHub REST escape hatch
      -f key=value | -F key=value      JSON body field | literal raw field
      --data '{"json":...}' | @file   Full request body
      --param key=value               Query parameter (repeatable)
      --paginate | --field a,b,c | --table | --full | --max-items N
  rate                                Show rate limit
  search repos|code|issues <query>     Search (App tokens support repo/code/issues)

Repositories & files:
  repo list [--owner X] [--limit N] [--table]
  repo get <owner/repo>
  repo create <name> [--owner X] [--description D] [--private|--public] [--auto-init]
  repo edit <owner/repo> [--description D] [--visibility private|public] [--archive|--unarchive]
  repo delete <owner/repo> --yes
  repo fork <owner/repo> [--owner X] [--default-branch-only]
  file get <owner/repo> <path> [--ref BRANCH] [--raw|--json]
  file put <owner/repo> <path> (--file LOCAL | --content TEXT | --base64 B64)
      [--branch B] [--new-branch B] [--from BRANCH] [--message M] [--sha SHA]
  file delete <owner/repo> <path> --sha SHA [--branch B] [--message M] --yes
  file tree <owner/repo> [--ref BRANCH] [--path DIR] [--recursive] [--table]
  branch list <owner/repo> [--limit N]
  branch create <owner/repo> <new-branch> [--from BRANCH] --yes
  branch delete <owner/repo> <branch> --yes

Issues & PRs:
  issue list <owner/repo> [--state open|closed|all] [--labels a,b] [--limit N] [--table]
  issue get <owner/repo> <number>
  issue create <owner/repo> --title T [--body B] [--labels a,b] [--assignees a,b] [--milestone N]
  issue edit <owner/repo> <number> [--title T] [--body B] [--state open|closed] [--labels a,b]
  issue comment <owner/repo> <number> --body B
  issue comments <owner/repo> <number>
  pr list <owner/repo> [--state open|closed|all] [--head BRANCH] [--base BRANCH] [--limit N] [--table]
  pr get <owner/repo> <number> [--comments]
  pr create <owner/repo> --title T [--body B] [--base B] [--head B] [--draft] [--yes]
  pr edit <owner/repo> <number> [--title T] [--body B] [--base B] [--state open|closed]
  pr comment <owner/repo> <number> --body B
  pr comments <owner/repo> <number>
  pr review <owner/repo> <number> (--approve | --request-changes | --comment) [--body B]
  pr merge <owner/repo> <number> [--method merge|squash|rebase] [--commit-title T] [--commit-message M] --yes
  pr checks <owner/repo> <number>
  pr diff <owner/repo> <number>
  pr files <owner/repo> <number>
  pr ready <owner/repo> <number>
  pr update-branch <owner/repo> <number> --yes

Releases, search, extras:
  release list <owner/repo> [--limit N]
  release get <owner/repo> <tag>
  release create <owner/repo> --tag T [--name N] [--body B] [--draft] [--prerelease] [--target BRANCH]
  release upload <owner/repo> <release-id> <local-file> [--label L]
  release delete <owner/repo> <tag> --yes
  gist list|get|create ...          Requires PAT (GitHub Apps cannot access gists)
  notify list [--unread] | notify read [--thread ID]
                                    Requires PAT (GitHub Apps cannot access notifications)
  ssh pubkey | ssh test             Local deploy key / SSH-over-443 probe
  git clone <owner/repo> [DIR] [--branch B] [--depth N] [--https|--ssh]
  git remote <owner/repo> [--https|--ssh]
  git push [DIR] [--upstream] [--force --yes]

Config: ~/.config/github-ops/config.json
Env: GHUB_APP_ID, GHUB_PRIVATE_KEY_PATH, GHUB_APP_PRIVATE_KEY_B64, GHUB_INSTALLATION_ID,
     GITHUB_TOKEN/GH_TOKEN (PAT fallback), GHUB_SOCKS5, GHUB_OWNER, GHUB_CONFIG_DIR`);
}

function loadConfig() {
  const cfg = readJson(CONFIG_FILE);
  cfg.appId = process.env.GHUB_APP_ID || process.env.GITHUB_APP_ID || cfg.app_id || cfg.appId || "";
  cfg.installationId = process.env.GHUB_INSTALLATION_ID || process.env.GITHUB_APP_INSTALLATION_ID || cfg.installation_id || cfg.installationId || "";
  cfg.privateKeyPath = process.env.GHUB_PRIVATE_KEY_PATH || process.env.GITHUB_APP_PRIVATE_KEY_PATH || cfg.private_key_path || cfg.privateKeyPath || APP_KEY_DEFAULT;
  cfg.privateKeyPath = expandHome(cfg.privateKeyPath);
  cfg.owner = process.env.GHUB_OWNER || cfg.owner || "";
  cfg.socks5 = process.env.GHUB_SOCKS5 || cfg.socks5 || "";
  cfg.token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || cfg.token || "";
  return cfg;
}

function readPrivateKey(cfg) {
  if (cfg.privateKeyB64) return Buffer.from(cfg.privateKeyB64, "base64").toString("utf8");
  const inline = process.env.GHUB_APP_PRIVATE_KEY_B64 || process.env.GITHUB_APP_PRIVATE_KEY_B64;
  if (inline) return Buffer.from(inline, "base64").toString("utf8");
  if (!fs.existsSync(cfg.privateKeyPath)) {
    fail(`private key not found: ${cfg.privateKeyPath}\nRun: bash scripts/install.sh --key-file /path/to/downloaded.pem`);
  }
  return fs.readFileSync(cfg.privateKeyPath, "utf8");
}

function mintAppJwt(appId, pem) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64u(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64u(JSON.stringify({ iat: now - 60, exp: now + 540, iss: String(appId) }));
  const signingInput = `${header}.${claims}`;
  let key;
  try { key = crypto.createPrivateKey(pem); }
  catch { fail("App private key is not a valid PEM private key (PKCS#1 or PKCS#8)"); }
  const signature = crypto.createSign("RSA-SHA256").update(signingInput).sign(key).toString("base64url");
  return `${signingInput}.${signature}`;
}

async function rawRequest(method, url, { token, jwt, body, headers = {}, fileUpload, rawAccept = false, allow404 = false } = {}) {
  let parsedUrl;
  try { parsedUrl = new URL(url); } catch { fail(`invalid URL: ${url}`); }
  if (parsedUrl.protocol !== "https:" || ![API, UPLOADS].includes(parsedUrl.origin)) {
    fail(`refusing to send credentials to non-GitHub endpoint: ${parsedUrl.origin}`);
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ghub-"));
  fs.chmodSync(tmp, 0o700);
  const headerFile = path.join(tmp, "headers");
  const bodyFile = path.join(tmp, "body");
  const requestBodyFile = path.join(tmp, "request-body");
  const authFile = path.join(tmp, "auth-header");
  const args = ["-sS", "--max-time", "45", "--connect-timeout", "8", "-X", method,
    "-D", headerFile, "-o", bodyFile, "-w", "%{http_code}"];
  if (token || jwt) {
    fs.writeFileSync(authFile, `Authorization: Bearer ${token || jwt}\n`, { mode: 0o600 });
    args.push("-H", `@${authFile}`);
  }
  args.push("-H", "Accept: " + (rawAccept ? "application/vnd.github.v3.diff" : headers.Accept || "application/vnd.github+json"));
  if (!rawAccept) args.push("-H", `X-GitHub-Api-Version: ${VERSION}`);
  args.push("-H", "User-Agent: github-ops/1.0");
  for (const [key, value] of Object.entries(headers)) {
    if (!["Accept", "Authorization", "Content-Length"].includes(key)) args.push("-H", `${key}: ${value}`);
  }
  if (body !== undefined) {
    fs.writeFileSync(requestBodyFile, JSON.stringify(body), { mode: 0o600 });
    args.push("-H", "Content-Type: application/json", "--data-binary", `@${requestBodyFile}`);
  }
  if (fileUpload) {
    const contentType = typeof fileUpload === "object" ? fileUpload.contentType : undefined;
    args.push("-H", `Content-Type: ${contentType || "application/octet-stream"}`);
    args.push("--data-binary", `@${typeof fileUpload === "object" ? fileUpload.path : fileUpload}`);
  }
  const cfg = loadConfig();
  const attempts = [];
  if (cfg.socks5) attempts.push(["--socks5-hostname", cfg.socks5]);
  attempts.push([]);

  let result = null;
  let lastNetworkError = "";
  try {
    for (const proxyArgs of attempts) {
      if (process.env.GHUB_DEBUG === "1") console.error(`DEBUG ${method} ${url} proxy=${proxyArgs.join(" ") || "direct"}`);
      const run = spawnSync("curl", [...args, ...proxyArgs, url], { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
      const status = Number(String(run.stdout || "0").trim());
      if (run.error || run.status !== 0 || !status) {
        lastNetworkError = run.error?.message || `curl exit ${run.status}, HTTP ${status || "?"}`;
        if (!["GET", "HEAD"].includes(method)) break;
        continue;
      }
      result = { status, headers: fs.readFileSync(headerFile, "utf8"), body: fs.readFileSync(bodyFile, "utf8") };
      break;
    }
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
  if (!result) fail(`network request failed after direct/proxy attempts: ${lastNetworkError}`);

  const headerMap = {};
  for (const line of result.headers.split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx > 0) headerMap[line.slice(0, idx).toLowerCase()] = line.slice(idx + 1).trim();
  }
  if (result.status === 404 && allow404) return { data: null, headers: headerMap, status: 404 };
  if (result.status < 200 || result.status >= 300) {
    let parsed = null;
    try { parsed = JSON.parse(result.body); } catch {}
    const details = parsed?.message || result.body.slice(0, 600) || "(empty response)";
    let hint = "";
    if (result.status === 401) hint = "\nToken expired or invalid. Run: auth reset; if it persists, re-check App private key/installation ID.";
    if (result.status === 403) hint = `\nPermissions or rate limit. Remaining: ${headerMap["x-ratelimit-remaining"] || "?"}; reset: ${headerMap["x-ratelimit-reset"] || "?"}. Check App installation permissions.`;
    if (result.status === 404) hint = "\nNot found can also mean the App lacks access to this repository or object.";
    fail(`GitHub API HTTP ${result.status}: ${details}${hint}`, 1);
  }
  let data = result.body;
  if (!rawAccept && data.trim()) {
    try { data = JSON.parse(data); } catch {}
  }
  return { data, headers: headerMap, status: result.status, raw: rawAccept };
}

function splitRepo(value, cfg = loadConfig()) {
  let owner, repo;
  if (value?.includes("/")) {
    const parts = String(value).split("/");
    if (parts.length !== 2 || parts.some((part) => !part || part !== part.trim())) {
      fail(`repository must be exactly OWNER/REPO, got: ${value}`);
    }
    [owner, repo] = parts;
  } else { owner = cfg.owner; repo = value; }
  if (!owner || !repo) fail("repository must be OWNER/REPO (or set owner in config via --owner)");
  return { owner, repo };
}

function enc(value) { return encodeURIComponent(value); }

function fieldValue(raw, typed) {
  if (!typed) return String(raw);
  try { return JSON.parse(raw); } catch { return String(raw); }
}

function objectFields(opts) {
  const out = {};
  for (const pair of opts.f || []) {
    const [type, text] = pair;
    const idx = text.indexOf("=");
    if (idx < 1) fail(`-f/-F expects key=value, got: ${text}`);
    out[text.slice(0, idx)] = fieldValue(text.slice(idx + 1), type === "-F" ? false : true);
  }
  for (const key of Object.keys(opts)) {
    if (["_", "f", "F", "data", "param", "yes", "y", "paginate", "table", "full", "maxItems", "field", "fields", "pretty", "json", "raw", "quiet", "help", "h", "method", "X", "fields", "proxy", "dryRun"].includes(key)) continue;
    if (!key.startsWith("_") && opts[key] !== undefined) out[key] = opts[key];
  }
  return out;
}

function buildQuery(opts, params = []) {
  const url = new URLSearchParams();
  for (const pair of opts.param || []) {
    const idx = pair.indexOf("=");
    if (idx > 0) url.append(pair.slice(0, idx), pair.slice(idx + 1));
  }
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== false && value !== "") url.append(key, String(value));
  }
  const query = url.toString();
  return query ? `?${query}` : "";
}

async function resolveAuth() {
  const cfg = loadConfig();
  if (process.env.GHUB_ALLOW_ANONYMOUS === "1") return { kind: "anonymous", token: "", cfg };
  if (cfg.token) return { kind: "pat", token: cfg.token, cfg };
  if (!cfg.appId || !cfg.installationId) {
    fail(`GitHub credentials are not configured.\nRun: ghub auth login\nOr set GITHUB_TOKEN / GH_TOKEN for PAT mode.`);
  }
  const cacheIdentity = `${API}|${cfg.appId}|${cfg.installationId}`;
  const cached = readJson(CACHE_FILE);
  if (cached.token && cached.identity === cacheIdentity && cached.expiresAt && Date.now() + 60_000 < cached.expiresAt) {
    return { kind: "app", token: cached.token, cfg, cached: true };
  }
  const jwt = mintAppJwt(cfg.appId, readPrivateKey(cfg));
  const payload = {};
  if (Array.isArray(cfg.repositoryIds)) payload.repository_ids = cfg.repositoryIds;
  else if (Array.isArray(cfg.repositories)) payload.repositories = cfg.repositories;
  const res = await rawRequest("POST", `${API}/app/installations/${enc(cfg.installationId)}/access_tokens`, { jwt, body: payload });
  if (!res.data?.token || !res.data?.expires_at) fail("GitHub did not return an installation token (check installation ID and App permissions)");
  const cache = {
    token: res.data.token,
    identity: cacheIdentity,
    expiresAt: Date.parse(res.data.expires_at),
    permissions: res.data.permissions || {},
    repositorySelection: res.data.repository_selection || "all",
    repositoriesCount: Array.isArray(res.data.repositories) ? res.data.repositories.length : undefined,
    refreshedAt: Date.now(),
  };
  writeJson(CACHE_FILE, cache);
  return { kind: "app", token: cache.token, cfg, cached: false };
}

function nextPageUrl(headers) {
  const link = headers.link || "";
  const next = link.split(",").map((part) => part.trim()).find((part) => /rel="next"/.test(part))?.match(/<([^>]+)>/)?.[1];
  if (!next) return null;
  const url = new URL(next, API);
  if (url.protocol !== "https:" || url.origin !== API) fail(`refusing to follow non-GitHub pagination URL: ${url.origin}`);
  return url.toString();
}

async function api(method, apiPath, options = {}) {
  if (String(apiPath).startsWith("http")) fail("api paths must be relative GitHub API paths; absolute URLs are not allowed");
  const auth = options.auth || await resolveAuth();
  const { token } = auth;
  let url = `${API}${apiPath}`;
  if (options.query) url += (url.includes("?") ? "&" : "?") + new URLSearchParams(options.query).toString();
  const opts = { ...options, token };
  if (options.fileUpload) {
    url = UPLOADS + apiPath + buildQuery(options, { name: options.assetName, label: options.assetLabel });
    opts.fileUpload = { path: options.fileUpload, contentType: options.contentType };
  }
  if (DRY_RUN && !["GET", "HEAD"].includes(method)) return dryRun(method, url, options.body);
  let res = await rawRequest(method, url, opts);
  if (!options.paginate || !Array.isArray(res.data)) return res;
  const collected = [...res.data];
  const cap = options.maxItems ? Number(options.maxItems) : Infinity;
  let pages = 1;
  while (pages < (options.maxPages || 100) && collected.length < cap) {
    const next = nextPageUrl(res.headers);
    if (!next) break;
    res = await rawRequest("GET", next, opts);
    if (Array.isArray(res.data)) collected.push(...res.data);
    pages++;
  }
  if (collected.length > cap) collected.length = cap;
  return { data: collected, headers: res.headers, pages };
}

function emit(value, opts = {}) {
  if (value === undefined || value === null) { console.log("null"); return; }
  if (opts.raw && typeof value === "string") { process.stdout.write(value); return; }
  if (typeof value === "string") { console.log(value); return; }
  if (opts.field || opts.fields) {
    const keys = String(opts.field || opts.fields).split(",").map((s) => s.trim());
    if (Array.isArray(value)) value = value.map((row) => Object.fromEntries(keys.map((k) => [k, row?.[k]])));
    else value = Object.fromEntries(keys.map((k) => [k, value?.[k]]));
  }
  let output;
  if (opts.table && Array.isArray(value) && value.length && typeof value[0] === "object") {
    const keys = Object.keys(value[0]).filter((k) => !["_links", "url", "html_url", "labels", "assignees", "user", "owner", "head", "base", "repository"].includes(k));
    console.log(keys.join("\t"));
    for (const row of value.slice(0, opts.maxItems || 50)) console.log(keys.map((k) => String(row[k] ?? "").replace(/[\t\r\n]+/g, " ")).join("\t"));
    return;
  }
  if (Array.isArray(value) && opts.maxItems) value = value.slice(0, Number(opts.maxItems));
  if (opts.pretty) output = JSON.stringify(value, null, 2);
  else output = JSON.stringify(value);
  if (output.length > MAX_OUTPUT) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghub-output-"));
    fs.chmodSync(dir, 0o700);
    const file = path.join(dir, "output.json");
    fs.writeFileSync(file, output, { mode: 0o600 });
    console.log(JSON.stringify({ truncated: true, reason: "output exceeds 500KB", bytes: output.length, savedTo: file }));
    return;
  }
  console.log(output);
}

function requireYes(opts, action) {
  if (!opts.yes && !opts.y && process.env.GHUB_ALLOW_DESTRUCTIVE !== "1") {
    fail(`${action} is destructive/state-changing. Re-run with --yes after confirming with the user.`);
  }
}

function dryRun(method, url, body) {
  console.log(JSON.stringify({ dryRun: true, method, url, body }, null, 2));
  return { data: { dryRun: true } };
}

async function cmdAuth(action, opts) {
  const cfg = loadConfig();
  if (action === "login") {
    if (opts.owner !== undefined && (typeof opts.owner !== "string" || !opts.owner.trim())) fail("--owner requires a non-empty login or organization");
    const existing = readJson(CONFIG_FILE);
    const result = await runAuthLogin({
      classic: opts.classic === true,
      noBrowser: opts.noBrowser === true,
      tokenStdin: opts.tokenStdin === true,
      owner: typeof opts.owner === "string" ? opts.owner.trim() : "",
      verifyToken: async (token) => (await api("GET", "/user", { auth: { kind: "pat", token, cfg } })).data,
      saveConfig: (token, owner) => writeJson(CONFIG_FILE, { ...existing, token, owner }),
    });
    emit(result, opts);
    return;
  }
  if (action === "app" || action === "installations") {
    if (!cfg.appId) fail(`auth ${action} requires a GitHub App ID (set GHUB_APP_ID or config.app_id)`);
    const jwt = mintAppJwt(cfg.appId, readPrivateKey(cfg));
    const endpoint = action === "app" ? "/app" : `/app/installations${buildQuery(opts, { per_page: opts.perPage || 30 })}`;
    const res = await rawRequest("GET", `${API}${endpoint}`, { jwt });
    emit(res.data, opts);
    return;
  }
  if (action === "reset") {
    if (fs.existsSync(CACHE_FILE)) fs.unlinkSync(CACHE_FILE);
    console.log("Token cache cleared. Next request will mint a fresh installation token.");
    return;
  }
  if (action === "token") {
    const auth = await resolveAuth();
    if (opts.quiet) console.log(auth.token);
    else console.log(JSON.stringify({ kind: auth.kind, token: "<redacted>", cached: !!auth.cached, expiresAt: readJson(CACHE_FILE).expiresAt || null }));
    return;
  }
  const auth = await resolveAuth();
  if (action === "whoami" || action === "status") {
    const user = await api("GET", "/user", { auth });
    const cached = readJson(CACHE_FILE);
    const info = {
      mode: auth.kind,
      login: user.data.login,
      id: user.data.id,
      appId: auth.kind === "app" ? String(cfg.appId) : undefined,
      installationId: auth.kind === "app" ? String(cfg.installationId) : undefined,
      tokenCached: !!auth.cached,
      tokenExpiresAt: auth.kind === "app" ? cached.expiresAt : undefined,
      tokenTtlSeconds: auth.kind === "app" ? Math.max(0, Math.floor((cached.expiresAt - Date.now()) / 1000)) : undefined,
      permissions: auth.kind === "app" ? cached.permissions : undefined,
      repositorySelection: auth.kind === "app" ? cached.repositorySelection : undefined,
      socks5Proxy: cfg.socks5 || undefined,
      configFile: CONFIG_FILE,
    };
    if (action === "whoami") emit(user.data, opts);
    else emit(info, opts);
    return;
  }
  fail(`unknown auth action: ${action}. Try: auth login|status|token|reset|whoami`);
}

async function cmdRepo(action, args, opts) {
  if (action === "archive" || action === "unarchive") {
    opts.archive = action === "archive";
    action = "edit";
  }
  const cfg = loadConfig();
  if (action === "list") {
    const owner = opts.owner || cfg.owner;
    const q = buildQuery(opts, { type: opts.type, sort: opts.sort || "updated", per_page: opts.limit || 50 });
    let endpoint = "/user/repos";
    if (owner) {
      let isMe = false;
      if (opts.auth?.kind !== "anonymous") {
        const me = (await api("GET", "/user", { auth: opts.auth })).data.login;
        isMe = owner.toLowerCase() === String(me).toLowerCase();
      }
      endpoint = isMe ? `/user/repos${buildQuery(opts, { affiliation: "owner" })}` : `/users/${enc(owner)}/repos`;
    }
    const data = await api("GET", `${endpoint}${endpoint.includes("?") ? "&" : "?"}${q.slice(1)}`, { paginate: true, maxItems: opts.limit ? Number(opts.limit) : undefined, auth: opts.auth });
    emit(opts.table ? data.data.map((r) => ({ full_name: r.full_name, private: r.private, fork: r.fork, default_branch: r.default_branch, updated_at: r.updated_at })) : data.data, opts);
    return;
  }
  const { owner, repo } = splitRepo(args[0], cfg);
  const base = `/repos/${enc(owner)}/${enc(repo)}`;
  if (action === "get") return emit((await api("GET", base, { auth: opts.auth })).data, opts);
  if (action === "create") {
    if (!args[0]) fail("usage: repo create NAME [--owner X] [--private|--public] [--description D] [--auto-init]");
    const isPrivate = opts.private === true || opts.visibility === "private";
    const body = { name: args[0], description: opts.description, private: isPrivate, auto_init: opts.autoInit === true, has_issues: opts.hasIssues, has_projects: opts.hasProjects, has_wiki: opts.hasWiki };
    if (opts.template) {
      const template = splitRepo(opts.template, cfg);
      const res = await api("POST", `/repos/${enc(template.owner)}/${enc(template.repo)}/generate`, { body: { name: args[0], owner: opts.owner || cfg.owner, description: opts.description, private: isPrivate, include_all_branches: opts.includeAllBranches === true }, auth: opts.auth });
      return emit(res.data, opts);
    }
    const targetOwner = opts.owner || cfg.owner;
    let createPath = "/user/repos";
    if (targetOwner) {
      const me = (await api("GET", "/user", { auth: opts.auth })).data;
      if (String(targetOwner).toLowerCase() !== String(me.login).toLowerCase()) createPath = `/orgs/${enc(targetOwner)}/repos`;
    }
    const res = await api("POST", createPath, { body, auth: opts.auth });
    return emit(res.data, opts);
  }
  if (action === "edit") {
    const body = {};
    if (opts.description !== undefined) body.description = opts.description;
    if (opts.visibility) body.visibility = opts.visibility;
    if (opts.private === true) body.private = true;
    if (opts.public === true) body.private = false;
    if (opts.archive === true) body.archived = true;
    if (opts.unarchive === true) body.archived = false;
    if (opts.defaultBranch) body.default_branch = opts.defaultBranch;
    if (opts.topics) body.topics = String(opts.topics).split(",");
    const res = await api("PATCH", base, { body, auth: opts.auth });
    return emit(res.data, opts);
  }
  if (action === "delete") {
    requireYes(opts, `delete ${owner}/${repo}`);
    if (opts.dryRun) return dryRun("DELETE", base);
    const res = await api("DELETE", base, { auth: opts.auth });
    return emit({ deleted: `${owner}/${repo}` }, opts);
  }
  if (action === "fork") {
    const body = { organization: opts.owner || cfg.owner || undefined, default_branch_only: opts.defaultBranchOnly === true };
    const res = await api("POST", `${base}/forks`, { body, auth: opts.auth });
    return emit(res.data, opts);
  }
  fail(`unknown repo action: ${action}`);
}

async function cmdFile(action, args, opts) {
  const { owner, repo } = splitRepo(args[0]);
  const filePath = args[1];
  const base = `/repos/${enc(owner)}/${enc(repo)}`;
  if (action === "tree") {
    const repoData = (await api("GET", base, { auth: opts.auth })).data;
    const ref = opts.ref || repoData.default_branch;
    if (opts.recursive) {
      const tree = (await api("GET", `${base}/git/trees/${enc(ref)}${opts.path ? buildQuery(opts, {}) : ""}`, { query: { recursive: "1" }, auth: opts.auth })).data;
      let entries = tree.tree || [];
      if (opts.path) entries = entries.filter((e) => e.path.startsWith(String(opts.path).replace(/\/$/, "") + "/"));
      return emit(opts.table ? entries.map((e) => ({ path: e.path, type: e.type, size: e.size })) : entries, opts);
    }
    const q = buildQuery(opts, { ref });
    const data = (await api("GET", `${base}/contents/${enc(opts.path || "")}${q}`, { auth: opts.auth })).data;
    return emit(data, opts);
  }
  if (!filePath) fail("usage: file get|put|delete OWNER/REPO PATH ...");
  const repoData = (await api("GET", base, { auth: opts.auth })).data;
  const branch = opts.branch || repoData.default_branch;
  const contentUrl = `${base}/contents/${filePath.split("/").map(enc).join("/")}`;
  if (action === "get") {
    const q = buildQuery(opts, { ref: opts.ref });
    const data = (await api("GET", contentUrl + q, { auth: opts.auth })).data;
    if (Array.isArray(data)) return emit(data, opts);
    if (opts.json) return emit({ ...data, content: undefined }, opts);
    if (data.content === undefined) return emit(data, opts);
    const text = Buffer.from(data.content, "base64").toString("utf8");
    if (opts.raw) { process.stdout.write(text); if (!text.endsWith("\n")) console.log(); }
    else emit(text, opts);
    return;
  }
  if (action === "put") {
    let base64;
    if (opts.file) base64 = fs.readFileSync(expandHome(opts.file)).toString("base64");
    else if (opts.base64) base64 = String(opts.base64);
    else if (opts.content !== undefined) base64 = Buffer.from(String(opts.content)).toString("base64");
    else fail("file put requires --file LOCAL, --content TEXT, or --base64 B64");
    let sha = opts.sha;
    let actualBranch = branch;
    if (opts.newBranch) {
      const from = opts.from || branch;
      const ref = (await api("GET", `${base}/git/ref/heads/${from.split("/").map(enc).join("/")}`, { auth: opts.auth })).data;
      if (DRY_RUN) {
        const body = { message: opts.message || `Create ${filePath}`, content: base64, branch: opts.newBranch };
        if (opts.sha) body.sha = opts.sha;
        return dryRun("PUT", contentUrl, { ...body, newBranch: opts.newBranch, from, baseSha: ref.object.sha });
      }
      await api("POST", `${base}/git/refs`, { body: { ref: `refs/heads/${opts.newBranch}`, sha: ref.object.sha }, auth: opts.auth });
      actualBranch = opts.newBranch;
    }
    if (!sha) {
      const existing = await api("GET", `${contentUrl}${buildQuery(opts, { ref: actualBranch })}`, { auth: opts.auth, allow404: true });
      if (existing.status !== 404) sha = existing.data?.sha;
    }
    const body = { message: opts.message || `${opts.newBranch ? "Create" : "Update"} ${filePath}`, content: base64, branch: actualBranch };
    if (sha) body.sha = sha;
    if (opts.dryRun) return dryRun("PUT", contentUrl, body);
    const res = await api("PUT", contentUrl, { body, auth: opts.auth });
    return emit(res.data, opts);
  }
  if (action === "delete") {
    requireYes(opts, `delete ${owner}/${repo}:${filePath}`);
    if (!opts.sha) fail("file delete requires --sha of the current file blob");
    const body = { message: opts.message || `Delete ${filePath}`, sha: opts.sha, branch };
    if (opts.dryRun) return dryRun("DELETE", contentUrl, body);
    return emit((await api("DELETE", contentUrl, { body, auth: opts.auth })).data, opts);
  }
  fail(`unknown file action: ${action}`);
}

async function cmdBranch(action, args, opts) {
  const { owner, repo } = splitRepo(args[0]);
  const base = `/repos/${enc(owner)}/${enc(repo)}`;
  const branch = args[1];
  if (action === "list") {
    const data = await api("GET", `${base}/branches${buildQuery(opts, { per_page: opts.limit || 50 })}`, { paginate: true, auth: opts.auth });
    return emit(data.data, opts);
  }
  if (!branch) fail(`usage: branch ${action} OWNER/REPO BRANCH`);
  if (action === "create") {
    requireYes(opts, `create branch ${branch}`);
    const repoData = (await api("GET", base, { auth: opts.auth })).data;
    const from = opts.from || repoData.default_branch;
    const ref = (await api("GET", `${base}/git/ref/heads/${from.split("/").map(enc).join("/")}`, { auth: opts.auth })).data;
    return emit((await api("POST", `${base}/git/refs`, { body: { ref: `refs/heads/${branch}`, sha: ref.object.sha }, auth: opts.auth })).data, opts);
  }
  if (action === "delete") {
    requireYes(opts, `delete branch ${branch}`);
    const repoData = (await api("GET", base, { auth: opts.auth })).data;
    if (branch === repoData.default_branch) fail("refusing to delete the repository default branch");
    await api("DELETE", `${base}/git/refs/heads/${branch.split("/").map(enc).join("/")}`, { auth: opts.auth });
    return emit({ deleted: branch }, opts);
  }
  fail(`unknown branch action: ${action}`);
}

async function issuePr(group, action, args, opts) {
  const { owner, repo } = splitRepo(args[0]);
  const base = `/repos/${enc(owner)}/${enc(repo)}`;
  const num = args[1];
  const resource = group === "issue" ? "issues" : "pulls";
  if (action === "list") {
    const params = group === "issue"
      ? { state: opts.state || "open", labels: opts.labels, assignee: opts.assignee, creator: opts.creator, per_page: opts.limit || 50 }
      : { state: opts.state || "open", head: opts.head, base: opts.base, per_page: opts.limit || 50 };
    const data = await api("GET", `${base}/${resource}${buildQuery(opts, params)}`, { paginate: true, maxItems: opts.limit ? Number(opts.limit) : undefined, auth: opts.auth });
    if (opts.table) return emit(data.data.map((r) => ({ number: r.number, title: r.title, state: r.state, user: r.user?.login, updated_at: r.updated_at, head: r.head?.ref, base: r.base?.ref })), opts);
    return emit(data.data, opts);
  }
  if (action === "create") {
    const body = { title: opts.title, body: opts.body, labels: opts.labels ? String(opts.labels).split(",") : undefined, assignees: opts.assignees ? String(opts.assignees).split(",") : undefined, milestone: opts.milestone ? Number(opts.milestone) : undefined };
    if (group === "pr") Object.assign(body, { draft: opts.draft === true, base: opts.base, head: opts.head });
    if (group === "pr") requireYes(opts, `create pull request on ${owner}/${repo}`);
    return emit((await api("POST", `${base}/${resource}`, { body, auth: opts.auth })).data, opts);
  }
  if (!num) fail(`usage: ${group} ${action} OWNER/REPO NUMBER`);
  const url = `${base}/${resource}/${enc(num)}`;
  if (action === "get") {
    const data = (await api("GET", url, { auth: opts.auth })).data;
    if (!opts.comments) return emit(data, opts);
    const comments = await api("GET", `${url}/comments${buildQuery(opts, { per_page: 100 })}`, { paginate: true, auth: opts.auth });
    return emit({ ...data, comments: comments.data }, opts);
  }
  if (action === "edit") {
    const body = {};
    if (opts.title !== undefined) body.title = opts.title;
    if (opts.body !== undefined) body.body = opts.body;
    if (opts.state) body.state = opts.state;
    if (opts.labels) body.labels = String(opts.labels).split(",").filter(Boolean);
    if (opts.assignees) body.assignees = String(opts.assignees).split(",").filter(Boolean);
    if (opts.base) body.base = opts.base;
    return emit((await api("PATCH", url, { body, auth: opts.auth })).data, opts);
  }
  if (action === "comment") {
    if (!opts.body) fail(`${group} comment requires --body`);
    return emit((await api("POST", `${url}/comments`, { body: { body: opts.body }, auth: opts.auth })).data, opts);
  }
  if (action === "comments") {
    const data = await api("GET", `${url}/comments${buildQuery(opts, { per_page: 100 })}`, { paginate: true, auth: opts.auth });
    return emit(data.data, opts);
  }
  if (group === "pr" && action === "review") {
    const event = opts.approve ? "APPROVE" : opts.requestChanges ? "REQUEST_CHANGES" : opts.comment ? "COMMENT" : null;
    if (!event) fail("pr review requires one of --approve, --request-changes, --comment");
    return emit((await api("POST", `${url}/reviews`, { body: { event, body: opts.body || undefined }, auth: opts.auth })).data, opts);
  }
  if (group === "pr" && action === "merge") {
    requireYes(opts, `merge PR #${num}`);
    const pr = (await api("GET", url, { auth: opts.auth })).data;
    if (pr.merged) return emit({ alreadyMerged: true, merge_commit_sha: pr.merge_commit_sha }, opts);
    if (pr.state !== "open") fail(`PR #${num} is ${pr.state}, not open`);
    const body = { merge_method: opts.method || "merge", sha: opts.sha || pr.head.sha, commit_title: opts.commitTitle, commit_message: opts.commitMessage };
    if (opts.dryRun) return dryRun("PUT", `${url}/merge`, body);
    return emit((await api("PUT", `${url}/merge`, { body, auth: opts.auth })).data, opts);
  }
  if (group === "pr" && action === "checks") {
    const pr = (await api("GET", url, { auth: opts.auth })).data;
    const sha = pr.head.sha;
    const runs = await api("GET", `${base}/commits/${enc(sha)}/check-runs${buildQuery(opts, { per_page: 100 })}`, { auth: opts.auth });
    const statuses = await api("GET", `${base}/commits/${enc(sha)}/status${buildQuery(opts, { per_page: 100 })}`, { auth: opts.auth });
    return emit({ sha, state: statuses.data.state, total_count: statuses.data.total_count, statuses: statuses.data.statuses, check_runs: runs.data }, opts);
  }
  if (group === "pr" && action === "diff") {
    const res = await api("GET", url, { rawAccept: true, auth: opts.auth });
    return emit(res.data, { ...opts, raw: true });
  }
  if (group === "pr" && action === "files") {
    const data = await api("GET", `${url}/files${buildQuery(opts, { per_page: 100 })}`, { paginate: true, auth: opts.auth });
    return emit(data.data, opts);
  }
  if (group === "pr" && action === "ready") {
    return emit((await api("POST", `${base}/graphql`, { body: { query: `mutation { markPullRequestReadyForReview(input: {pullRequestId: "${(await api("GET", url, { auth: opts.auth })).data.node_id}"}) { pullRequest { isDraft number } } }` }, auth: opts.auth })).data, opts);
  }
  if (group === "pr" && action === "update-branch") {
    requireYes(opts, `update branch of PR #${num}`);
    return emit((await api("PUT", `${url}/update-branch`, { auth: opts.auth })).data, opts);
  }
  fail(`unknown ${group} action: ${action}`);
}

async function cmdRelease(action, args, opts) {
  const { owner, repo } = splitRepo(args[0]);
  const base = `/repos/${enc(owner)}/${enc(repo)}`;
  if (action === "list") {
    const data = await api("GET", `${base}/releases${buildQuery(opts, { per_page: opts.limit || 30 })}`, { paginate: true, maxItems: opts.limit ? Number(opts.limit) : undefined, auth: opts.auth });
    return emit(data.data.map((r) => ({ id: r.id, tag_name: r.tag_name, name: r.name, draft: r.draft, prerelease: r.prerelease, published_at: r.published_at })), opts);
  }
  if (action === "get") {
    if (!args[1]) fail("usage: release get OWNER/REPO TAG");
    return emit((await api("GET", `${base}/releases/tags/${enc(args[1])}`, { auth: opts.auth })).data, opts);
  }
  if (action === "create") {
    if (!opts.tag) fail("release create requires --tag TAG");
    const repoData = (await api("GET", base, { auth: opts.auth })).data;
    const body = { tag_name: opts.tag, name: opts.name || opts.tag, body: opts.body, draft: opts.draft === true, prerelease: opts.prerelease === true, target_commitish: opts.target || repoData.default_branch, generate_release_notes: opts.generateNotes === true };
    return emit((await api("POST", `${base}/releases`, { body, auth: opts.auth })).data, opts);
  }
  if (action === "upload") {
    const id = args[1], file = args[2];
    if (!id || !file) fail("usage: release upload OWNER/REPO RELEASE_ID LOCAL_FILE [--label L]");
    const assetPath = `${base}/releases/${enc(id)}/assets`;
    const res = await api("POST", assetPath, { fileUpload: expandHome(file), assetName: path.basename(file), assetLabel: opts.label, contentType: opts.contentType, auth: opts.auth });
    return emit(res.data, opts);
  }
  if (action === "delete") {
    requireYes(opts, `delete release ${args[1]}`);
    const release = (await api("GET", `${base}/releases/tags/${enc(args[1])}`, { auth: opts.auth })).data;
    await api("DELETE", `${base}/releases/${release.id}`, { auth: opts.auth });
    return emit({ deletedRelease: release.tag_name }, opts);
  }
  fail(`unknown release action: ${action}`);
}

async function cmdSearch(kind, args, opts) {
  if (!["repos", "code", "issues"].includes(kind)) fail("search supports repos|code|issues");
  const query = args.join(" ") || opts.query;
  if (!query) fail(`usage: search ${kind} QUERY`);
  const endpoint = `/search/${kind === "repos" ? "repositories" : kind}`;
  let res = await api("GET", `${endpoint}${buildQuery(opts, { q: query, per_page: opts.limit || 30 })}`, { auth: opts.auth });
  const items = [...(res.data.items || [])];
  const cap = opts.maxItems ? Number(opts.maxItems) : opts.limit ? Number(opts.limit) : Infinity;
  let pages = 1;
  while (items.length < cap && pages < 100) {
    const next = nextPageUrl(res.headers);
    if (!next) break;
    res = await rawRequest("GET", next, { token: opts.auth.token });
    items.push(...(res.data.items || []));
    pages++;
  }
  if (items.length > cap) items.length = cap;
  return emit({ total_count: res.data.total_count, items }, opts);
}

async function cmdExtras(group, action, args, opts, auth) {
  if (auth.kind === "app") fail(`${group} requires a classic/fine-grained PAT (GitHub Apps cannot access ${group}). Set GITHUB_TOKEN and re-run.`);
  if (group === "gist") {
    if (action === "list") return emit((await api("GET", "/gists", { auth })).data, opts);
    if (action === "get") return emit((await api("GET", `/gists/${enc(args[0])}`, { auth })).data, opts);
    if (action === "create") {
      const files = {};
      const file = args[0] || opts.file || "stdin.md";
      const content = opts.content !== undefined ? String(opts.content) : fs.readFileSync(0, "utf8");
      files[file] = { content, filename: opts.filename };
      const body = { description: opts.description, public: opts.public === true, files };
      return emit((await api("POST", "/gists", { body, auth })).data, opts);
    }
    if (action === "delete") { requireYes(opts, `delete gist ${args[0]}`); await api("DELETE", `/gists/${enc(args[0])}`, { auth }); return emit({ deleted: args[0] }, opts); }
  }
  if (group === "notify") {
    if (action === "list") return emit((await api("GET", `/notifications${buildQuery(opts, { all: opts.all, participating: opts.participating, unread: opts.unread, per_page: 50 })}`, { paginate: true, auth })).data, opts);
    if (action === "read") {
      if (opts.thread) await api("PATCH", `/notifications/threads/${enc(opts.thread)}`, { auth });
      else {
        const q = buildQuery(opts, {});
        await api("PUT", `/notifications${q}`, { auth });
      }
      return emit({ markedRead: true }, opts);
    }
  }
  fail(`unknown ${group} action: ${action}`);
}

function cmdSsh(action) {
  if (action === "pubkey") {
    const pub = `${SSH_KEY}.pub`;
    if (!fs.existsSync(pub)) fail(`SSH public key not found: ${pub}\nRun: bash scripts/install.sh`);
    console.log(fs.readFileSync(pub, "utf8").trim());
    return;
  }
  if (action === "test") {
    const run = spawnSync("ssh", ["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=accept-new", "-o", "ConnectTimeout=10", "-T", "git@github.com"], { encoding: "utf8" });
    const text = `${run.stdout || ""}${run.stderr || ""}`.trim();
    console.log(JSON.stringify({ ok: /successfully authenticated/.test(text), exitCode: run.status, message: text }, null, 2));
    process.exit(run.status === 0 || /successfully authenticated/.test(text) ? 0 : 1);
  }
  fail("ssh supports pubkey|test");
}

function gitHttpsEnv() {
  const helper = path.join(SCRIPT_DIR, "git-credential.mjs");
  const env = {
    ...process.env,
    GHUB_CONFIG_DIR: CONFIG_DIR,
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "Never",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  };
  delete env.GIT_CONFIG_COUNT;
  delete env.GIT_CONFIG_PARAMETERS;
  for (const key of Object.keys(env)) {
    if (/^GIT_CONFIG_KEY_\d+$|^GIT_CONFIG_VALUE_\d+$/.test(key)) delete env[key];
  }
  return {
    args: [
      "-c", "credential.helper=",
      "-c", `credential.helper=!node "${helper}"`,
      "-c", "url.https://github.com/.insteadOf=https://github.com/",
    ],
    env,
  };
}

function canonicalGithubRemote(value) {
  const text = String(value || "").trim();
  const match = text.match(/^https:\/\/(?:ghproxy\.net\/)?https:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?\/?$/i)
    || text.match(/^https:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?\/?$/i);
  return match ? `https://github.com/${match[1]}.git` : null;
}

function cmdGit(action, args, opts) {
  if (action === "remote" || action === "clone") {
    const { owner, repo } = splitRepo(args[0]);
    const cfg = readJson(CONFIG_FILE, {});
    const hasPat = !!(process.env.GITHUB_TOKEN || process.env.GH_TOKEN || cfg.token);
    const https = opts.ssh === true ? false : opts.https === true || (opts.https !== false && hasPat);
    const remote = https ? `https://github.com/${owner}/${repo}.git` : `git@github.com:${owner}/${repo}.git`;
    if (action === "remote") { console.log(remote); return; }
    const target = args[1] || repo;
    const httpsAuth = https ? gitHttpsEnv() : null;
    const gitArgs = [...(httpsAuth ? httpsAuth.args : []), "clone"];
    if (opts.branch) gitArgs.push("--branch", String(opts.branch));
    if (opts.depth) gitArgs.push("--depth", String(opts.depth));
    gitArgs.push("--config", `remote.origin.url=${remote}`, remote, target);
    if (opts.dryRun) return dryRun("git", gitArgs.join(" "));
    const run = spawnSync("git", gitArgs, { stdio: "inherit", env: httpsAuth ? httpsAuth.env : process.env });
    if (run.status !== 0) fail(https
      ? "git clone failed. Check the token's Contents permission and github.com HTTPS access."
      : "git clone failed. Check: github-ops ssh test and that the SSH key is registered on GitHub.");
    return;
  }
  if (action === "push") {
    const dir = args[0] || ".";
    const expanded = expandHome(dir);
    const origin = spawnSync("git", ["-C", expanded, "remote", "get-url", "origin"], { encoding: "utf8" });
    const canonical = origin.status === 0 ? canonicalGithubRemote(origin.stdout.trim()) : null;
    const httpsAuth = canonical ? gitHttpsEnv() : null;
    const gitArgs = [...(httpsAuth ? httpsAuth.args : []), "-C", expanded, "push"];
    if (opts.force) { requireYes(opts, "force push"); gitArgs.push("--force-with-lease"); }
    if (opts.upstream) gitArgs.push("--set-upstream", "origin", "HEAD");
    if (opts.dryRun) return dryRun("git", `${gitArgs.join(" ")}${canonical && origin.stdout.trim() !== canonical ? ` ; git remote set-url origin ${canonical}` : ""}`);
    if (canonical && origin.stdout.trim() !== canonical) {
      const fix = spawnSync("git", ["-C", expanded, "remote", "set-url", "origin", canonical], { encoding: "utf8" });
      if (fix.status !== 0) fail("could not replace a proxy-wrapped GitHub origin with the direct URL.");
    }
    const run = spawnSync("git", gitArgs, { stdio: "inherit", env: httpsAuth ? httpsAuth.env : process.env });
    if (run.status !== 0) fail(httpsAuth
      ? "git push failed. Check the token's Contents permission."
      : "git push failed. Verify remote uses git@github.com:... and your SSH key has write access.");
    return;
  }
  fail("git supports clone|remote|push");
}

async function main() {
  const argv = process.argv.slice(2);
  if (!argv.length || argv.includes("--help") || argv.includes("-h") || argv[0] === "help") { help(); return; }
  if (argv[0] === "install") { help(); return; }
  const opts = parseArgs(argv);
  DRY_RUN = opts.dryRun === true;
  const [group, action, ...args] = opts._;
  if (!group) { help(); return; }

  if (group === "auth") return cmdAuth(action || "status", opts);
  if (group === "rate") {
    emit((await api("GET", "/rate_limit")).data, opts);
    return;
  }
  if (group === "whoami") return cmdAuth("whoami", opts);
  if (group === "api") {
    let method = action;
    let apiPath = args[0];
    if (!method || !apiPath) fail("usage: api METHOD PATH [--data JSON] [-f key=value] [--param k=v] [--paginate]");
    if (method !== "GET" && method !== "HEAD" && !["POST", "PUT", "PATCH", "DELETE"].includes(method.toUpperCase())) fail(`unsupported method ${method}`);
    method = method.toUpperCase();
    if (apiPath.startsWith("http")) fail("API paths must be relative; absolute URLs are not allowed");
    if (!apiPath.startsWith("/")) apiPath = "/" + apiPath;
    let body = objectFields(opts);
    if (opts.data !== undefined && opts.data !== true) {
      const raw = String(opts.data);
      try {
        body = raw.startsWith("@") ? JSON.parse(fs.readFileSync(expandHome(raw.slice(1)), "utf8")) : JSON.parse(raw);
      } catch (error) {
        fail(`invalid JSON body: ${error.message}`);
      }
    }
    apiPath += buildQuery(opts);
    if (opts.dryRun && method !== "GET") return dryRun(method, apiPath, body);
    const res = await api(method, apiPath, { body: Object.keys(body).length ? body : undefined, paginate: !!opts.paginate, maxItems: opts.maxItems ? Number(opts.maxItems) : undefined, auth: opts.auth });
    emit(res.data, opts);
    return;
  }
  if (group === "ssh") return cmdSsh(action);
  if (group === "git") return cmdGit(action, args, opts);

  const auth = await resolveAuth();
  opts.auth = auth;
  if (group === "repo") return cmdRepo(action, args, opts);
  if (group === "file") return cmdFile(action, args, opts);
  if (group === "branch") return cmdBranch(action, args, opts);
  if (group === "issue" || group === "pr") return issuePr(group, action, args, opts);
  if (group === "release") return cmdRelease(action, args, opts);
  if (group === "search") return cmdSearch(action, args, opts);
  if (group === "gist" || group === "notify") return cmdExtras(group, action, args, opts, auth);
  fail(`unknown command group: ${group}. Run github-ops --help`);
}

export { canonicalGithubRemote, expandHome, gitHttpsEnv, loadConfig, resolveAuth, splitRepo };

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main().catch((error) => {
    if (error?.code === "EPIPE") process.exit(0);
    console.error(`ERROR: ${error?.message || String(error)}`);
    process.exit(error?.exitCode || 1);
  });
}
