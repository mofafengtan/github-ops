import { spawn } from "node:child_process";
import path from "node:path";
import { canonicalGithubRemote, expandHome, gitHttpsEnv, loadConfig, splitRepo } from "./ghub.mjs";

const text = (value) => ({ type: "text", text: JSON.stringify(value, null, 2) });
const error = (message) => ({ content: [{ type: "text", text: message }], isError: true });

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env || process.env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${command} timed out`));
    }, options.timeout || 120_000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.length > 2_000_000) child.kill();
    });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", (err) => { clearTimeout(timer); reject(err); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error(`${command} exited ${code}: ${stderr.trim() || stdout.trim() || "no output"}`));
      else resolve({ stdout, stderr });
    });
  });
}

function repository(value) {
  const parsed = splitRepo(value);
  if (![parsed.owner, parsed.repo].every((part) => /^[A-Za-z0-9_.-]+$/.test(part) && part !== "." && part !== "..")) {
    throw new Error("Repository owner and name contain unsupported characters");
  }
  return { owner: parsed.owner, repo: parsed.repo, fullName: `${parsed.owner}/${parsed.repo}` };
}

function gitContext({ directory, https }) {
  const auth = https ? gitHttpsEnv() : null;
  return {
    args: auth?.args || [],
    env: auth?.env || { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "Never" },
  };
}

function githubOrigin(value) {
  const https = canonicalGithubRemote(value);
  if (https) return https;
  const ssh = String(value || "").trim().match(/^git@github\.com:([^/]+\/[^/]+?)(?:\.git)?\/?$/i);
  return ssh ? `git@github.com:${ssh[1]}.git` : null;
}

function safeUrl(value) {
  const raw = String(value || "").trim();
  try {
    const url = new URL(raw);
    if (url.username || url.password) {
      url.username = "";
      url.password = "";
      return { url: url.toString(), containsCredentials: true };
    }
  } catch {}
  return { url: raw, containsCredentials: false };
}

export const gitTools = [
  {
    name: "github_ops_git_clone",
    description: "Clone a GitHub repository with isolated credentials. Supports PAT HTTPS or App SSH without exposing tokens in URLs.",
    inputSchema: {
      type: "object",
      properties: {
        repository: { type: "string", description: "Repository in OWNER/REPO form" },
        directory: { type: "string", description: "Destination directory; defaults to the repository name" },
        branch: { type: "string" },
        depth: { type: "integer", minimum: 1 },
        protocol: { type: "string", enum: ["auto", "https", "ssh"], default: "auto" },
        dryRun: { type: "boolean", default: false },
      },
      required: ["repository"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: "github_ops_git_status",
    description: "Show branch, tracking state, and changed files for a local checkout.",
    inputSchema: {
      type: "object",
      properties: { directory: { type: "string", description: "Checkout directory; defaults to the server working directory" } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "github_ops_git_remote",
    description: "Inspect the origin URL without exposing embedded credentials and report whether it is a canonical GitHub remote.",
    inputSchema: {
      type: "object",
      properties: { directory: { type: "string" } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "github_ops_git_push",
    description: "Push the current branch to a canonical GitHub origin. Force pushes require confirm=true and always use --force-with-lease.",
    inputSchema: {
      type: "object",
      properties: {
        directory: { type: "string" },
        upstream: { type: "boolean", default: false },
        force: { type: "boolean", default: false },
        confirm: { type: "boolean", description: "Explicit approval required when force=true", default: false },
        dryRun: { type: "boolean", default: false },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
];

export async function callGitTool(name, args = {}) {
  try {
    if (name === "github_ops_git_clone") {
      const repo = repository(args.repository);
      const cfg = loadConfig();
      const https = args.protocol === "https" || (args.protocol !== "ssh" && args.protocol !== "https" && !!cfg.token);
      const target = path.resolve(expandHome(args.directory || repo.repo));
      const remote = https ? `https://github.com/${repo.fullName}.git` : `git@github.com:${repo.fullName}.git`;
      const context = gitContext({ https });
      const gitArgs = [...context.args, "clone"];
      if (args.branch) gitArgs.push("--branch", args.branch);
      if (args.depth) gitArgs.push("--depth", String(args.depth));
      gitArgs.push("--config", `remote.origin.url=${remote}`, remote, target);
      if (args.dryRun) return { content: [text({ dryRun: true, command: "git", args: gitArgs, repository: repo.fullName, directory: target, protocol: https ? "https" : "ssh" })] };
      const result = await run("git", gitArgs, { env: context.env });
      return { content: [text({ cloned: repo.fullName, directory: target, protocol: https ? "https" : "ssh", stdout: result.stdout.trim(), stderr: result.stderr.trim() })] };
    }

    const directory = path.resolve(expandHome(args.directory || "."));
    if (name === "github_ops_git_status") {
      const result = await run("git", ["-C", directory, "status", "--short", "--branch"], { env: gitContext({}).env });
      return { content: [text({ directory, branch: result.stdout.split(/\r?\n/)[0], output: result.stdout.trim() })] };
    }

    const originResult = await run("git", ["-C", directory, "remote", "get-url", "origin"], { env: gitContext({}).env });
    const origin = originResult.stdout.trim();
    const canonical = githubOrigin(origin);
    if (name === "github_ops_git_remote") {
      return { content: [text({ directory, ...safeUrl(origin), canonical: !!canonical })] };
    }

    if (!canonical) return error("Refusing to push: origin must be a GitHub HTTPS or SSH repository URL.");
    if (args.force && args.confirm !== true) return error("Force push requires explicit approval with confirm=true.");
    if (loadConfig().socks5 && !canonical.startsWith("https://")) {
      return error("SOCKS5 proxy configuration requires an HTTPS GitHub origin.");
    }
    const https = canonical.startsWith("https://");
    const context = gitContext({ https });
    const gitArgs = [...context.args, "-C", directory, "push"];
    if (args.force) gitArgs.push("--force-with-lease");
    if (args.upstream) gitArgs.push("--set-upstream", "origin", "HEAD");
    const repairsOrigin = origin !== canonical;
    if (args.dryRun) return { content: [text({ dryRun: true, command: "git", args: gitArgs, repairsOrigin: repairsOrigin, canonicalOrigin: canonical })] };
    if (repairsOrigin) await run("git", ["-C", directory, "remote", "set-url", "origin", canonical]);
    const result = await run("git", gitArgs, { env: context.env });
    return { content: [text({ pushed: true, directory, origin: canonical, repairedOrigin: repairsOrigin, stdout: result.stdout.trim(), stderr: result.stderr.trim() })] };
  } catch (err) {
    return error(err.message || String(err));
  }
}
