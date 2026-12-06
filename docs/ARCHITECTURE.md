# Architecture

## Overview

`github-ops` provides a Node.js CLI, an Agent Skill, and an MCP server. The CLI talks to GitHub through `curl` and the `git` executable and does not import the MCP SDK. The MCP server uses `@modelcontextprotocol/sdk` for stdio and Streamable HTTP transport.

```text
argv                              MCP client
  |                                | stdio
  v                                v
parseArgs                       ghub-mcp.mjs
  |                                |-- official tools --> GitHub MCP
  +--> auth / whoami / rate        |-- Git tools -------> git + credential helper
  |                                +-- status ----------> diagnostics
  +--> api ----------------------> curl --------------------> api.github.com
  |
  +--> repo/file/branch/issue/pr/release/search
  |          |
  |          +------------------> resolveAuth
  |          +------------------> api
  |
  +--> git clone/push ----------> git + credential helper
```

## Configuration

Configuration is loaded from:

1. Environment variables
2. `$GHUB_CONFIG_DIR/config.json`
3. `~/.config/github-ops/config.json`

The config file supports:

| Key | Meaning |
| --- | --- |
| `app_id` | GitHub App ID |
| `installation_id` | GitHub App installation ID |
| `private_key_path` | Path to the App PEM private key |
| `owner` | Default owner for repository commands |
| `socks5` | Optional SOCKS5 proxy |
| `repository_ids` | Optional repository ID scope for installation tokens |
| `repositories` | Optional repository name scope for installation tokens |
| `token` | PAT fallback; environment variables are preferred |

Snake_case keys are the canonical format. CamelCase aliases are accepted for compatibility with earlier configurations.

## Authentication

### PAT

The CLI checks `GITHUB_TOKEN`, then `GH_TOKEN`, then `config.json.token`. PAT mode is synchronous after config load and is compatible with fine-grained PATs.

### GitHub App

App mode performs these steps:

1. Read the App ID, installation ID, and PEM private key.
2. Create an RS256 JWT with a short lifetime.
3. Exchange the JWT at `/app/installations/{installation_id}/access_tokens`.
4. Cache the installation token and `expires_at` value in `token-cache.json`.
5. Reuse the cache until 60 seconds before expiry.
6. Repeat the exchange automatically.

The cache is written with mode `0600`. `auth reset` removes it.

## HTTP transport

The `api()` layer uses `curl` rather than a Node HTTP library so that:

- SOCKS5 proxy support works consistently across platforms;
- direct access can be retried after a proxy failure;
- response headers and HTTP status are available without extra dependencies;
- request bodies can be passed through temporary files instead of command-line arguments.

Debug logging records method, URL, status, and proxy choice, but never Authorization headers.

## Output

Commands emit JSON by default. List commands can emit TSV with `--table`. `--field` projects selected fields, and `--limit` caps results. Large output is redirected to a temporary JSON file to avoid flooding an agent's context.

Errors are written to stderr and return a nonzero exit code.

## Git transport

### PAT + HTTPS

When a PAT is present, `git clone` uses:

```text
https://github.com/OWNER/REPO.git
```

Authentication is delegated to `scripts/git-credential.mjs`. Git invokes the helper with a credential query on stdin; the helper returns the username and token on stdout. The token is never included in argv, the remote URL, or `.git/config`.

HTTPS operations set:

- `GIT_TERMINAL_PROMPT=0`
- `GCM_INTERACTIVE=Never`
- `GIT_CONFIG_NOSYSTEM=1`
- an empty `GIT_CONFIG_GLOBAL`

This prevents user-level URL rewrites, such as redirecting `github.com` through a third-party proxy, from capturing authenticated traffic.

### App + SSH

Without a PAT, `git clone` uses `git@github.com:OWNER/REPO.git`. The installer configures the dedicated key and an SSH host alias that connects to `ssh.github.com` on port 443.

`git push` detects a GitHub HTTPS origin and repairs proxy-wrapped GitHub URLs before pushing. Non-GitHub remotes are left unchanged.

## MCP compatibility layer

The stdio server lazily creates an MCP client for the official GitHub remote endpoint. It lists upstream tools on demand and forwards calls using the original tool name and arguments. Custom tools use the `github_ops_` prefix.

`GHUB_MCP_READ_ONLY=1` filters both upstream and custom tools by `readOnlyHint`. `GHUB_MCP_DISABLED=1` keeps the local Git tools available without an upstream connection. Upstream failures never write to stdout and are exposed through `github_ops_mcp_status`.

See [MCP reference](../references/mcp.md) for configuration and tool details.

## Safety model

The CLI treats the following as destructive or state-changing and requires explicit confirmation:

- repository, file, branch, release, and gist deletion
- pull request merging
- force pushing
- pull request creation and branch deletion

`--yes` is the explicit confirmation flag. `GHUB_ALLOW_DESTRUCTIVE=1` exists for trusted automation but should not be enabled in interactive agent sessions.

The CLI does not automate browser login, cookie extraction, or password-manager access. Authentication is limited to credentials deliberately supplied by the user.

## Platform notes

- Windows: use Git Bash for `install.sh`; set `MSYS_NO_PATHCONV=1` when raw API paths begin with `/`.
- macOS/Linux: Bash, `curl`, `git`, and Node.js are sufficient for PAT-mode CLI usage. MCP mode requires Node.js 20+.
- SSH mode requires `ssh-keygen`; the installer uses it only when SSH setup is enabled.
