# Let AI agents operate GitHub without repeated login or cookies

[English](README.md) | [简体中文](README.zh-CN.md)

**github-ops** turns the GitHub API, official MCP tools, and Git operations into a CLI, Agent Skill, and MCP Server. After a one-time token setup, agents can manage repositories, files, issues, pull requests, releases, and Git remotes unattended—without repeated browser login or cookie injection.

Two authentication modes are supported:

- **GitHub App**: App ID + PEM private key + installation ID, with automatic token signing, caching, and renewal.
- **Fine-grained PAT**: Reuse a personal access token from the environment or local configuration.

REST API and Git operations share the same credential source. With a PAT, `git clone/push` defaults to HTTPS. With a GitHub App, Git defaults to SSH over port 443.

## Features

- Repositories: list, get, create, fork, edit, archive, and delete
- Files: read, write, delete, and recursive directory trees
- Branches: list, create, and delete
- Issues: list, get, create, edit, and comment
- Pull requests: list, get, create, comment, review, checks, diff, and merge
- Releases: list, get, create, upload assets, and delete
- Search: repositories, code, issues, and pull requests
- Generic REST: `ghub api METHOD PATH`, with pagination, query parameters, and dry-run support
- Git: clone, inspect remotes, and push, using PAT HTTPS or App SSH
- MCP: unchanged passthrough of official GitHub MCP tools, plus local Git clone/status/remote/push and upstream diagnostics
- Agent-friendly output: JSON/TSV, field selection, large-output spillover, and explicit safety confirmations

## Requirements

- Node.js 20+ (the standalone CLI can run on Node.js 18+; the MCP and npm dependency chain require Node.js 20+)
- `curl`
- `git`
- Bash (only the installer requires it; use Git Bash on Windows)
- SSH mode also requires `ssh` and `ssh-keygen`

The CLI itself has no npm package dependencies. The MCP Server uses `@modelcontextprotocol/sdk`; run `npm install` (or `npm ci`) before using MCP. The MCP dependency chain requires Node.js 20+ to avoid known security vulnerabilities.

## Quick start

### Option 1: Browser-assisted PAT login (recommended)

For first-time setup, run:

```bash
node scripts/ghub.mjs auth login
```

The command opens GitHub's Fine-grained PAT creation page automatically. Select the resource owner, repositories, and minimum permissions on the page, then paste the generated token back into the terminal. Input is hidden. The CLI verifies the token online, detects the username, and saves the configuration to `~/.config/github-ops/config.json` with mode `600`.

Common options:

```bash
# Open the printed URL manually when a browser cannot be launched
node scripts/ghub.mjs auth login --no-browser

# Classic PAT, only when a Fine-grained PAT does not support the required endpoint
node scripts/ghub.mjs auth login --classic

# CI / agent automation: read the token from stdin without opening a browser
printf '%s' "$GITHUB_TOKEN" | node scripts/ghub.mjs auth login --token-stdin --no-browser
```

> Never commit real tokens or paste them into issues, logs, or chat. Run `auth login` again when a PAT expires. GitHub App mode remains available for servers that need automatic token renewal.

### Option 2: GitHub App

GitHub Apps are suitable for servers, CI, and long-running automation that needs automatic renewal. Installation tokens usually expire after one hour; the CLI caches them and renews them before expiry.

```bash
bash scripts/install.sh \
  --app-id 12345 \
  --installation-id 123456 \
  --key-file /secure/path/github-app.pem \
  --owner your-username
```

The installer:

- Validates the PEM private key.
- Writes the configuration file with mode `600`.
- Optionally generates a dedicated SSH key.
- Backs up and updates `~/.ssh/config` to use `ssh.github.com:443`.

See [references/setup.md](references/setup.md) for App creation, permissions, and installation steps.

## Usage

Run from the repository root:

```bash
GHUB="node scripts/ghub.mjs"

$GHUB auth status
$GHUB whoami
$GHUB repo list --owner your-username --limit 20 --table
$GHUB repo get owner/repo
$GHUB file tree owner/repo --recursive --ref main --table
$GHUB file get owner/repo README.md --ref main --raw
```

Create a branch and commit a file:

```bash
$GHUB file put owner/repo docs/example.md \
  --new-branch docs/example \
  --from main \
  --content "Hello from github-ops" \
  --message "docs: add example"
```

Create an issue and pull request:

```bash
$GHUB issue create owner/repo --title "Bug" --body "Details"
$GHUB pr create owner/repo \
  --base main \
  --head docs/example \
  --title "Add example" \
  --body "Summary" \
  --yes
```

Git clone and push:

```bash
# PAT mode defaults to HTTPS; App mode defaults to SSH
$GHUB git clone owner/repo ./checkout
$GHUB git push ./checkout --upstream
```

See [references/operations.md](references/operations.md) for more command examples.

### Use as an MCP Server

MCP mode preserves the existing CLI and Skill while exposing two tool groups:

- **Official passthrough**: Tool names, arguments, and results are unchanged. The default upstream is GitHub's official remote MCP Server.
- **Local Git enhancements**: `github_ops_git_clone`, `github_ops_git_status`, `github_ops_git_remote`, `github_ops_git_push`, and `github_ops_mcp_status`.

Install the dependencies first:

```bash
npm install
```

Then configure an MCP client that supports stdio servers, replacing the path with the actual absolute path:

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

Windows path example:

```json
{
  "mcpServers": {
    "github-ops": {
      "command": "node",
      "args": ["C:\\tools\\github-ops\\scripts\\ghub-mcp.mjs"]
    }
  }
}
```

Provide the PAT through the client environment variables `GITHUB_TOKEN` / `GH_TOKEN`, or reuse the existing `~/.config/github-ops/config.json`. Never put tokens in MCP configuration.

Common environment variables:

| Variable | Purpose |
| --- | --- |
| `GHUB_MCP_URL` | Upstream MCP URL; defaults to `https://api.githubcopilot.com/mcp/` |
| `GHUB_MCP_READ_ONLY=1` | Expose only upstream and custom tools explicitly marked read-only |
| `GHUB_MCP_DISABLED=1` | Disable official passthrough and use only local Git/status tools |
| `GHUB_CONFIG_DIR` | Reuse an existing configuration directory |

The official remote MCP endpoint requires a PAT. GitHub App installation tokens continue to serve the CLI and Git tools and are not sent to the official MCP endpoint as PATs. Call `github_ops_mcp_status` to inspect connectivity, tool count, and the latest error. See [references/mcp.md](references/mcp.md) for details.

### Use as an Agent Skill

Copy this repository into the agent's Skill directory, for example:

```text
~/.qoder/skills/github-ops/
~/.claude/skills/github-ops/
~/.agents/skills/github-ops/
```

The Skill entry point is [SKILL.md](SKILL.md), which defines authentication, command selection, and safety boundaries.

### Use through npm

The repository provides `bin` mappings. Link it locally to use the `ghub` command:

```bash
npm install
npm link
ghub --help
```

## Implementation

```text
CLI / Agent Skill
    |
    v
ghub.mjs
    |-- loadConfig(): config.json + environment variables
    |-- resolveAuth(): PAT or GitHub App installation token
    |-- api(): curl transport, proxy retry, JSON/error handling
    |-- command handlers: repo/file/branch/issue/pr/release/search
    |
    +-- git-credential.mjs: Git HTTPS credential helper

MCP Client
    |
    v
ghub-mcp.mjs (stdio)
    |-- official names --------------------> GitHub official MCP (Streamable HTTP)
    |-- github_ops_* Git tools ------------> git + credential helper
    +-- github_ops_mcp_status -------------> upstream diagnostics
```

### Authentication

GitHub App mode:

```text
App ID + PEM
  -> RS256 JWT
  -> POST /app/installations/{id}/access_tokens
  -> installation token
  -> cache in token-cache.json (0600)
  -> automatic renewal before expiry
```

PAT precedence: `GITHUB_TOKEN` / `GH_TOKEN` > `config.json.token` > GitHub App.

### Network and security

- REST requests use `curl`, with optional SOCKS5 proxy support and direct-connection fallback. Official MCP passthrough uses Node HTTPS and does not currently use that SOCKS5 setting.
- HTTPS Git receives credentials through stdin/stdout; tokens are never placed in URLs or `.git/config`.
- HTTPS Git isolates global/system Git configuration to prevent URL rewrites from redirecting authenticated traffic to third-party proxies.
- Deleting repositories/files/branches/releases, merging pull requests, and force-pushing require explicit confirmation.
- Configuration directories and token caches use restrictive permissions.
- Tokens are not printed by default; `auth token --quiet` is only for explicit shell plumbing.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for more details.

## Security recommendations

- Prefer Fine-grained PATs and restrict the resource owner and repository scope.
- Grant only the permissions required for the task.
- Never commit `config.json`, `token-cache.json`, `.pem`, or `.env`.
- Inject `GITHUB_TOKEN` through CI secrets instead of writing it into workflow files.
- Rotate credentials regularly and revoke App installations, PATs, and SSH keys when a machine is decommissioned.

## Development

```bash
npm install
npm test
node scripts/ghub.mjs --help
```

Validate commands that modify cloud state against a test repository first.

## License

[MIT](LICENSE)
