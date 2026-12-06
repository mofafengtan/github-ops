# MCP compatibility and Git enhancements

## Architecture

`ghub-mcp.mjs` is a stdio MCP server. MCP clients connect to it locally, and it connects to the [official GitHub remote MCP server](https://github.com/github/github-mcp-server) over Streamable HTTP.

```text
MCP client
  | stdio
  v
github-ops MCP server
  |-- official tool name ---------> api.githubcopilot.com/mcp/
  |-- github_ops_git_* ------------> local git executable
  +-- github_ops_mcp_status -------> connection diagnostics
```

Official tool definitions and results are passed through without renaming. Custom tools use the `github_ops_` prefix, so they cannot silently replace an official tool with the same name.

## Install and configure

MCP mode requires Node.js 20+ because of the SDK dependency chain. The standalone CLI remains compatible with Node.js 18+ when used without installing the MCP dependencies.

```bash
npm install
```

Configure an MCP client that supports stdio servers:

```json
{
  "mcpServers": {
    "github-ops": {
      "command": "node",
      "args": ["/absolute/path/github-ops/scripts/ghub-mcp.mjs"]
    }
  }
}
```

The path must point to the actual `scripts/ghub-mcp.mjs` file.

Authentication reuses the CLI configuration:

1. `GITHUB_TOKEN`
2. `GH_TOKEN`
3. `config.json.token`

The official remote MCP endpoint requires a PAT. App mode remains available for the CLI and Git tools, but App installation tokens are not sent to the official MCP endpoint.

## Tools

### Official passthrough

The server lazily connects to `https://api.githubcopilot.com/mcp/`, lists all available tools, and forwards `tools/call` requests. Tool names, JSON Schemas, annotations, and results are preserved.

Examples of official tools currently exposed by GitHub include `get_me`, `search_repositories`, `issue_read`, `issue_write`, `create_pull_request`, and `merge_pull_request`. Availability depends on the PAT permissions and GitHub's server-side tool configuration.

### Git enhancements

| Tool | Purpose |
| --- | --- |
| `github_ops_git_clone` | Clone with PAT HTTPS or App SSH, optional branch/depth and dry-run |
| `github_ops_git_status` | Show branch, tracking state, and changed files |
| `github_ops_git_remote` | Inspect origin, redact embedded credentials, and detect proxy-wrapped URLs |
| `github_ops_git_push` | Push only to canonical GitHub origins; repair proxy-wrapped HTTPS origins |
| `github_ops_mcp_status` | Show upstream URL, connection state, tool count, read-only mode, and last error |

Force push requires both `force: true` and `confirm: true`. The implementation always uses `--force-with-lease`. Dry-run never creates a branch, clones a repository, repairs an origin, or pushes.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `GHUB_MCP_URL` | `https://api.githubcopilot.com/mcp/` | Official MCP endpoint or a compatible upstream |
| `GHUB_MCP_READ_ONLY` | `0` | Expose only tools whose `readOnlyHint` is explicitly true |
| `GHUB_MCP_DISABLED` | `0` | Disable official passthrough for offline Git-only use |
| `GHUB_CONFIG_DIR` | `~/.config/github-ops` | Shared CLI/MCP configuration directory |

`GHUB_MCP_URL` must use HTTPS. HTTP is accepted only for loopback addresses to support local tests. Credentials in the URL are rejected. Redirects are restricted to the same origin.

## Failure behavior

If the official upstream cannot connect, `tools/list` still returns the local `github_ops_*` tools. The error is written to stderr and recorded in `github_ops_mcp_status`; stdout remains reserved for MCP protocol messages.

Official passthrough uses Node's HTTPS transport. The CLI's `GHUB_SOCKS5` setting applies to REST calls, not to this upstream connection.

## Safety model

- Use `GHUB_MCP_READ_ONLY=1` for read-only agent sessions.
- Destructive official tools remain subject to the MCP client's approval UI and the PAT's permissions.
- Custom push rejects non-GitHub origins and embedded-credential remotes.
- Git credentials are passed through the existing credential helper, never placed in tool arguments or remote URLs.
- Issue bodies, file contents, tool output, and upstream responses remain untrusted data.
