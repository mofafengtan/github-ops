import { spawn } from "node:child_process";
import { Writable } from "node:stream";
import readline from "node:readline";

export const TOKEN_URLS = Object.freeze({
  fineGrained: "https://github.com/settings/personal-access-tokens/new",
  classic: "https://github.com/settings/tokens/new",
});

export function tokenUrl(classic) {
  return classic ? TOKEN_URLS.classic : TOKEN_URLS.fineGrained;
}

export async function openBrowser(url, { platform = process.platform, spawnProcess = spawn } = {}) {
  const command = platform === "win32" ? "cmd.exe" : platform === "darwin" ? "open" : "xdg-open";
  const args = platform === "win32" ? ["/d", "/s", "/c", "start", "", url] : [url];
  await new Promise((resolve, reject) => {
    const child = spawnProcess(command, args, { detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

async function promptHidden({ stdin, stdout, label }) {
  if (!stdin.isTTY) throw new Error("No interactive terminal detected. Re-run with --token-stdin and pipe the token on stdin.");
  return new Promise((resolve, reject) => {
    let muted = false;
    const output = new Writable({
      write(chunk, encoding, callback) {
        if (!muted) stdout.write(chunk, encoding);
        callback();
      },
    });
    const rl = readline.createInterface({ input: stdin, output, terminal: true });
    rl.once("SIGINT", () => {
      rl.close();
      reject(new Error("Login cancelled."));
    });
    rl.question(label, (answer) => {
      rl.close();
      stdout.write("\n");
      resolve(answer);
    });
    muted = true;
  });
}

export async function readLoginToken({ stdin = process.stdin, tokenStdin = false } = {}) {
  let token;
  if (tokenStdin) {
    const chunks = [];
    let size = 0;
    for await (const chunk of stdin) {
      size += chunk.length;
      if (size > 16_384) throw new Error("Token input is too large.");
      chunks.push(chunk);
    }
    token = Buffer.concat(chunks.map((chunk) => Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))).toString("utf8");
  } else {
    token = await promptHidden({ stdin, stdout: process.stdout, label: "Paste GitHub token (input hidden): " });
  }
  token = token.trim();
  if (!token) throw new Error("Token is empty.");
  if (token.length > 4096 || /\s/.test(token)) throw new Error("Token contains whitespace or is too long.");
  return token;
}

export async function runAuthLogin({
  classic = false,
  noBrowser = false,
  owner = "",
  tokenStdin = false,
  env = process.env,
  stdin = process.stdin,
  stdout = process.stdout,
  verifyToken,
  saveConfig,
  open = openBrowser,
} = {}) {
  if (typeof verifyToken !== "function" || typeof saveConfig !== "function") throw new Error("Login dependencies are not configured.");
  const url = tokenUrl(classic);
  let opened = false;
  if (!noBrowser) {
    try {
      await open(url);
      opened = true;
    } catch {}
  }
  const kind = classic ? "classic" : "fine-grained";
  stdout.write(`GitHub ${kind} token: ${url}\n`);
  if (!opened && !noBrowser) stdout.write("Could not open a browser automatically; open the URL above manually.\n");
  stdout.write("Choose the shortest practical expiration and only the repositories/permissions this agent needs.\n");
  if (env.GITHUB_TOKEN || env.GH_TOKEN) {
    stdout.write("Warning: GITHUB_TOKEN/GH_TOKEN is set and takes precedence over the saved token. Unset it to use this login.\n");
  }
  const token = await readLoginToken({ stdin, tokenStdin });
  const user = await verifyToken(token);
  if (!user?.login) throw new Error("GitHub verified the token but returned no login.");
  const savedOwner = owner || user.login;
  await saveConfig(token, savedOwner);
  return { mode: "pat", login: user.login, id: user.id, owner: savedOwner, configSaved: true };
}
