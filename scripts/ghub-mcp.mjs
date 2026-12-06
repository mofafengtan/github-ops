#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { loadConfig } from "./ghub.mjs";
import { callGitTool, gitTools } from "./mcp-git.mjs";

const DEFAULT_MCP_URL = "https://api.githubcopilot.com/mcp/";
const statusTool = {
  name: "github_ops_mcp_status",
  description: "Show official upstream MCP connectivity and loaded tool count. Use this to diagnose missing official tools.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
};
const customTools = [...gitTools, statusTool];

function upstreamUrl() {
  const value = process.env.GHUB_MCP_URL || DEFAULT_MCP_URL;
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) throw new Error("GHUB_MCP_URL must use HTTPS (HTTP is allowed only for loopback tests)");
  if (url.username || url.password) throw new Error("GHUB_MCP_URL must not contain credentials");
  return value;
}

class OfficialUpstream {
  constructor() {
    this.client = null;
    this.tools = [];
    this.connected = false;
    this.lastError = "";
    this.url = process.env.GHUB_MCP_URL || DEFAULT_MCP_URL;
    this.disabled = process.env.GHUB_MCP_DISABLED === "1";
    this.readOnly = process.env.GHUB_MCP_READ_ONLY === "1";
  }

  async connect() {
    if (this.disabled) throw new Error("Official MCP passthrough is disabled by GHUB_MCP_DISABLED=1");
    if (this.connected) return;
    this.url = upstreamUrl();
    const cfg = loadConfig();
    if (!cfg.token) throw new Error("Official GitHub MCP requires a PAT. Set GITHUB_TOKEN/GH_TOKEN or config.json.token; GitHub App tokens are used only for CLI and Git.");
    const client = new Client({ name: "github-ops-passthrough", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(this.url), {
      requestInit: { headers: { Authorization: `Bearer ${cfg.token}`, Accept: "application/json, text/event-stream" } },
      redirectPolicy: "same-origin",
    });
    try {
      await client.connect(transport);
      this.client = client;
      this.connected = true;
      this.lastError = "";
    } catch (err) {
      await client.close().catch(() => {});
      throw new Error(`Official GitHub MCP connection failed: ${err.message}`);
    }
  }

  async listTools() {
    await this.connect();
    const tools = [];
    let cursor;
    do {
      const result = await this.client.listTools(cursor ? { cursor } : {}, { timeout: 15_000 });
      tools.push(...result.tools);
      cursor = result.nextCursor;
    } while (cursor);
    const customNames = new Set(customTools.map((tool) => tool.name));
    this.tools = tools.filter((tool) => !customNames.has(tool.name) && (!this.readOnly || tool.annotations?.readOnlyHint === true));
    this.lastError = "";
    return this.tools;
  }

  async callTool(name, args) {
    await this.connect();
    if (!this.tools.length) await this.listTools();
    if (!this.tools.some((tool) => tool.name === name)) throw new Error(`Unknown or disallowed official MCP tool: ${name}`);
    const result = await this.client.callTool({ name, arguments: args || {} }, undefined, { timeout: 120_000 });
    this.lastError = "";
    return result;
  }

  status() {
    return {
      enabled: !this.disabled,
      connected: this.connected,
      url: this.url,
      toolCount: this.tools.length,
      readOnly: this.readOnly,
      lastError: this.lastError || null,
    };
  }

  async close() {
    await this.client?.close().catch(() => {});
    this.client = null;
    this.connected = false;
  }
}

export function createMcpServer({ upstream = new OfficialUpstream() } = {}) {
  const server = new Server(
    { name: "github-ops", version: "1.2.0" },
    {
      capabilities: { tools: { listChanged: true } },
      instructions: "Official GitHub MCP tools keep their original names. github_ops_* tools add local Git operations and diagnostics. Destructive operations require explicit user approval.",
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    let official = [];
    try {
      official = await upstream.listTools();
    } catch (err) {
      upstream.lastError = err.message;
      console.error(`github-ops MCP: ${err.message}`);
    }
    const availableCustom = customTools.filter((tool) => !upstream.readOnly || tool.annotations?.readOnlyHint === true);
    return { tools: [...official, ...availableCustom] };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    try {
      if (customTools.some((tool) => tool.name === name)) {
        const tool = customTools.find((item) => item.name === name);
        if (upstream.readOnly && tool.annotations?.readOnlyHint !== true) throw new Error(`Tool is unavailable in read-only mode: ${name}`);
        if (name === "github_ops_mcp_status") return { content: [{ type: "text", text: JSON.stringify(upstream.status(), null, 2) }] };
        return await callGitTool(name, args);
      }
      return await upstream.callTool(name, args);
    } catch (err) {
      upstream.lastError = err.message;
      return { content: [{ type: "text", text: err.message || String(err) }], isError: true };
    }
  });

  return server;
}

async function main() {
  const upstream = new OfficialUpstream();
  const server = createMcpServer({ upstream });
  const stop = async () => { await upstream.close(); await server.close(); process.exit(0); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  await server.connect(new StdioServerTransport());
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main().catch((err) => {
    console.error(`github-ops MCP: ${err.message}`);
    process.exit(1);
  });
}
