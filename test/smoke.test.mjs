import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(root, "scripts", "ghub.mjs");
const helper = path.join(root, "scripts", "git-credential.mjs");

function run(args, options = {}) {
  return spawnSync(process.execPath, args, { encoding: "utf8", ...options });
}

test("CLI help exposes core command groups", () => {
  const result = run([cli, "--help"]);
  assert.equal(result.status, 0, result.stderr);
  for (const text of ["Auth:", "auth login", "Repositories & files:", "Issues & PRs:", "git clone"]) {
    assert.match(result.stdout, new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
});

test("credential helper returns token only for GitHub HTTPS", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghub-test-"));
  try {
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ token: "test-token" }));
    const input = "protocol=https\nhost=github.com\n\n";
    const result = run([helper, "get"], {
      input,
      env: { ...process.env, GHUB_CONFIG_DIR: dir, GITHUB_TOKEN: "", GH_TOKEN: "" },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "username=x-access-token\npassword=test-token\n\n");

    for (const query of [
      "protocol=http\nhost=github.com\n\n",
      "protocol=https\nhost=example.com\n\n",
      "protocol=https\n\n",
    ]) {
      const denied = run([helper, "get"], {
        input: query,
        env: { ...process.env, GHUB_CONFIG_DIR: dir, GITHUB_TOKEN: "", GH_TOKEN: "" },
      });
      assert.equal(denied.stdout, "");
    }

    const store = run([helper, "store"], {
      input,
      env: { ...process.env, GHUB_CONFIG_DIR: dir, GITHUB_TOKEN: "", GH_TOKEN: "" },
    });
    assert.equal(store.stdout, "");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("repository parser rejects extra path segments", () => {
  const result = run([cli, "repo", "get", "owner/repo/extra"], {
    env: { ...process.env, GITHUB_TOKEN: "test-token" },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /exactly OWNER\/REPO/);
});

test("raw API rejects absolute URLs before authentication", () => {
  const result = run([cli, "api", "GET", "https://example.com"], {
    env: { ...process.env, GITHUB_TOKEN: "test-token" },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /absolute URLs are not allowed/);
});

test("login with empty stdin fails before making a request", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghub-login-"));
  try {
    const result = run([cli, "auth", "login", "--token-stdin", "--no-browser"], {
      input: "",
      env: { ...process.env, GHUB_CONFIG_DIR: dir, GITHUB_TOKEN: "", GH_TOKEN: "" },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Token is empty/);
    assert.ok(!fs.existsSync(path.join(dir, "config.json")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI entrypoint works through a directory junction or symlink", { skip: process.platform !== "win32" }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghub-link-"));
  try {
    const link = path.join(dir, "linked-package");
    fs.symlinkSync(root, link, "junction");
    const result = run([path.join(link, "scripts", "ghub.mjs"), "--help"]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /auth login/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
