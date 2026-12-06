import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mcp = path.join(root, "scripts", "ghub-mcp.mjs");

function parseResult(result) {
  return JSON.parse(result.content[0].text);
}

async function startClient(env) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [mcp],
    env: { ...process.env, ...env },
    stderr: "pipe",
  });
  const client = new Client({ name: "github-ops-test", version: "1.0.0" });
  await client.connect(transport);
  return { client, transport };
}

async function startMockUpstream() {
  const tools = [
    {
      name: "echo_read",
      description: "Read-only test tool",
      inputSchema: { type: "object", properties: { value: { type: "string" } }, required: ["value"] },
      annotations: { readOnlyHint: true },
    },
    {
      name: "write_issue",
      description: "Write test tool",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: false },
    },
  ];
  const transports = new Set();
  const httpServer = http.createServer(async (req, res) => {
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    transports.add(transport);
    const instance = new Server({ name: "mock-github", version: "1.0.0" }, { capabilities: { tools: {} } });
    instance.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
    instance.setRequestHandler(CallToolRequestSchema, async (request) => ({
      content: [{ type: "text", text: JSON.stringify({ echoed: request.params.arguments?.value }) }],
    }));
    await instance.connect(transport);
    await transport.handleRequest(req, res, body);
  });
  await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${httpServer.address().port}/mcp`,
    close: async () => {
      for (const transport of transports) await transport.close().catch(() => {});
      await new Promise((resolve) => httpServer.close(resolve));
    },
  };
}

test("MCP passes through official read-only tools and keeps custom Git tools", async () => {
  const upstream = await startMockUpstream();
  const { client } = await startClient({
    GHUB_MCP_URL: upstream.url,
    GHUB_MCP_READ_ONLY: "1",
    GHUB_MCP_DISABLED: "0",
    GITHUB_TOKEN: "test-token",
    GH_TOKEN: "",
    GHUB_CONFIG_DIR: path.join(os.tmpdir(), "ghub-mcp-no-config"),
  });
  try {
    const listed = await client.listTools();
    const names = listed.tools.map((tool) => tool.name);
    assert.ok(names.includes("echo_read"));
    assert.ok(names.includes("github_ops_git_status"));
    assert.ok(!names.includes("github_ops_git_clone"));
    assert.ok(!names.includes("github_ops_git_push"));
    assert.ok(!names.includes("write_issue"));

    const result = await client.callTool({ name: "echo_read", arguments: { value: "hello" } });
    assert.deepEqual(parseResult(result), { echoed: "hello" });

    const status = await client.callTool({ name: "github_ops_mcp_status", arguments: {} });
    assert.equal(parseResult(status).connected, true);
    assert.equal(parseResult(status).toolCount, 1);

    const denied = await client.callTool({ name: "github_ops_git_push", arguments: { dryRun: true } });
    assert.equal(denied.isError, true);
    assert.match(denied.content[0].text, /read-only mode/);
  } finally {
    await client.close();
    await upstream.close();
  }
});

test("MCP Git tools work offline with safe dry runs and redacted remotes", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghub-mcp-git-"));
  const configDir = path.join(dir, "config");
  fs.mkdirSync(configDir);
  fs.writeFileSync(path.join(configDir, "config.json"), JSON.stringify({ token: "test-token", owner: "owner" }));
  const checkout = path.join(dir, "checkout");
  fs.mkdirSync(checkout);
  execFileSync("git", ["init", "--quiet", checkout]);
  execFileSync("git", ["-C", checkout, "remote", "add", "origin", "https://ghproxy.net/https://github.com/owner/repo.git"]);
  const { client } = await startClient({
    GHUB_MCP_DISABLED: "1",
    GHUB_CONFIG_DIR: configDir,
    GITHUB_TOKEN: "",
    GH_TOKEN: "",
  });
  try {
    const remote = parseResult(await client.callTool({ name: "github_ops_git_remote", arguments: { directory: checkout } }));
    assert.equal(remote.url, "https://ghproxy.net/https://github.com/owner/repo.git");
    assert.equal(remote.canonical, true);

    const clone = parseResult(await client.callTool({
      name: "github_ops_git_clone",
      arguments: { repository: "owner/repo", directory: path.join(dir, "clone"), protocol: "https", dryRun: true },
    }));
    assert.equal(clone.dryRun, true);
    assert.ok(clone.args.includes("https://github.com/owner/repo.git"));
    assert.ok(!fs.existsSync(path.join(dir, "clone")));

    const push = parseResult(await client.callTool({
      name: "github_ops_git_push",
      arguments: { directory: checkout, dryRun: true },
    }));
    assert.equal(push.dryRun, true);
    assert.equal(push.repairsOrigin, true);

    const denied = await client.callTool({
      name: "github_ops_git_push",
      arguments: { directory: checkout, force: true, confirm: false },
    });
    assert.equal(denied.isError, true);
    assert.match(denied.content[0].text, /confirm=true/);

    const invalid = await client.callTool({
      name: "github_ops_git_clone",
      arguments: { repository: "owner/repo/extra", dryRun: true },
    });
    assert.equal(invalid.isError, true);
  } finally {
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
