import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Readable, Writable } from "node:stream";
import { openBrowser, readLoginToken, runAuthLogin, TOKEN_URLS, tokenUrl } from "../scripts/auth-login.mjs";

function captureOutput() {
  let text = "";
  const stream = new Writable({
    write(chunk, encoding, callback) {
      text += chunk.toString();
      callback();
    },
  });
  return { stream, read: () => text };
}

test("login URLs and browser commands use fixed GitHub pages", async () => {
  assert.equal(tokenUrl(false), TOKEN_URLS.fineGrained);
  assert.equal(tokenUrl(true), TOKEN_URLS.classic);
  for (const platform of ["win32", "darwin", "linux"]) {
    const calls = [];
    await openBrowser(TOKEN_URLS.fineGrained, {
      platform,
      spawnProcess(command, args) {
        calls.push({ command, args });
        const child = new EventEmitter();
        child.unref = () => {};
        queueMicrotask(() => child.emit("spawn"));
        return child;
      },
    });
    assert.equal(calls.length, 1);
    assert.ok(calls[0].args.includes(TOKEN_URLS.fineGrained));
    assert.equal(calls[0].command, platform === "win32" ? "cmd.exe" : platform === "darwin" ? "open" : "xdg-open");
  }
});

test("token-stdin trims input and rejects whitespace or oversized values", async () => {
  assert.equal(await readLoginToken({ stdin: Readable.from(["  github_pat_test\n"]), tokenStdin: true }), "github_pat_test");
  await assert.rejects(readLoginToken({ stdin: Readable.from(["bad token"]), tokenStdin: true }), /whitespace/);
  await assert.rejects(readLoginToken({ stdin: Readable.from(["x".repeat(16_385)]), tokenStdin: true }), /too large/);
});

test("non-interactive login requires token-stdin", async () => {
  await assert.rejects(readLoginToken({ stdin: Readable.from(["token"]), tokenStdin: false }), /No interactive terminal/);
});

test("login verifies before saving and never prints the token", async () => {
  const output = captureOutput();
  const saved = [];
  let verified;
  const result = await runAuthLogin({
    noBrowser: true,
    tokenStdin: true,
    env: {},
    stdin: Readable.from(["github_pat_secret\n"]),
    stdout: output.stream,
    async verifyToken(token) {
      verified = token;
      return { login: "octocat", id: 123 };
    },
    async saveConfig(token, owner) {
      saved.push({ token, owner });
    },
  });
  assert.equal(verified, "github_pat_secret");
  assert.deepEqual(saved, [{ token: "github_pat_secret", owner: "octocat" }]);
  assert.deepEqual(result, { mode: "pat", login: "octocat", id: 123, owner: "octocat", configSaved: true });
  assert.match(output.read(), /personal-access-tokens\/new/);
  assert.ok(!output.read().includes("github_pat_secret"));
});

test("invalid tokens are not saved", async () => {
  let saveCalled = false;
  await assert.rejects(runAuthLogin({
    noBrowser: true,
    tokenStdin: true,
    env: {},
    stdin: Readable.from(["bad-token\n"]),
    stdout: captureOutput().stream,
    async verifyToken() {
      throw new Error("GitHub API HTTP 401: Bad credentials");
    },
    async saveConfig() {
      saveCalled = true;
    },
  }), /Bad credentials/);
  assert.equal(saveCalled, false);
});

test("login warns when an environment token overrides the saved token", async () => {
  const output = captureOutput();
  await runAuthLogin({
    noBrowser: true,
    tokenStdin: true,
    env: { GITHUB_TOKEN: "env-token" },
    stdin: Readable.from(["github_pat_test\n"]),
    stdout: output.stream,
    async verifyToken() { return { login: "octocat", id: 123 }; },
    async saveConfig() {},
  });
  assert.match(output.read(), /takes precedence/);
});
