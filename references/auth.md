# Authentication and token lifecycle

## Browser-assisted PAT login

```bash
ghub auth login
```

The command opens `https://github.com/settings/personal-access-tokens/new`, prompts for the token with terminal echo disabled, verifies it with `GET /user`, and saves the token plus the detected login to `config.json` with mode `600`. It never reads browser cookies or automates GitHub's authorization UI.

- `--no-browser`: print the URL instead of opening a browser.
- `--classic`: open the classic PAT creation page instead.
- `--token-stdin`: read the token from stdin for non-interactive automation.
- `--owner LOGIN`: override the detected default owner, for example with an organization.

A failed verification does not modify the existing configuration. If `GITHUB_TOKEN` or `GH_TOKEN` is set, it continues to take precedence and the login command prints a warning. PATs expire according to the expiration selected on GitHub; run `auth login` again to replace an expired token.

## App flow

```text
App ID + PEM private key
  → RS256 JWT (iat now-60s, exp now+540s)
  → POST /app/installations/{installation_id}/access_tokens
  → installation token (ghs_..., normally valid 1 hour)
  → REST requests with Authorization: Bearer ghs_...
```

The CLI stores the installation token in `~/.config/github-ops/token-cache.json` with mode `600`. It reuses the token until 60 seconds before `expires_at`, then exchanges the App JWT again. No user interaction is involved.

## Configuration

`~/.config/github-ops/config.json`:

```json
{
  "app_id": "12345",
  "installation_id": "123456",
  "private_key_path": "/secure/path/app.pem",
  "owner": "your-username",
  "socks5": "127.0.0.1:1081"
}
```

Optional fields:

- `repository_ids`: numeric repository IDs to scope the installation token.
- `repositories`: repository names to scope the installation token.
- `token`: PAT fallback. Prefer `GITHUB_TOKEN` so the token is not written to disk.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `GHUB_APP_ID` / `GITHUB_APP_ID` | Override App ID |
| `GHUB_INSTALLATION_ID` / `GITHUB_APP_INSTALLATION_ID` | Override installation ID |
| `GHUB_PRIVATE_KEY_PATH` / `GITHUB_APP_PRIVATE_KEY_PATH` | Override PEM path |
| `GHUB_APP_PRIVATE_KEY_B64` / `GITHUB_APP_PRIVATE_KEY_B64` | Base64-encoded PEM when file storage is not desired |
| `GITHUB_TOKEN` / `GH_TOKEN` | PAT fallback; takes precedence over App mode |
| `GHUB_OWNER` | Default repository owner |
| `GHUB_SOCKS5` | SOCKS5 proxy, e.g. `127.0.0.1:1081` |
| `GHUB_CONFIG_DIR` | Alternate config/cache directory |
| `GHUB_MCP_URL` | Official/compatible MCP upstream; defaults to GitHub's remote server |
| `GHUB_MCP_READ_ONLY=1` | Expose only tools marked read-only |
| `GHUB_MCP_DISABLED=1` | Disable official MCP passthrough |
| `GHUB_ALLOW_ANONYMOUS=1` | Permit unauthenticated public API reads |
| `GHUB_ALLOW_DESTRUCTIVE=1` | Allow destructive commands without `--yes`; use only in trusted automation |
| `GHUB_DEBUG=1` | Log request method, URL, and proxy choice; never logs Authorization headers |

## Commands

```bash
GHUB="node scripts/ghub.mjs"
$GHUB auth login           # browser-assisted PAT setup
$GHUB auth status          # identity, mode, permissions, token TTL
$GHUB auth app             # App metadata via App JWT
$GHUB auth installations   # find installation IDs
$GHUB auth reset           # delete cached token
$GHUB auth token --quiet   # explicit token output for shell plumbing
$GHUB whoami
```

Do not include `auth token` output in chat, logs, commits, or issue comments.

## Errors

| Status | Meaning | Action |
| --- | --- | --- |
| `401` | Invalid/expired token or bad App JWT | `auth reset`; verify PEM and installation ID |
| `403` | Missing permission or rate limit | Read `X-RateLimit-Remaining` / reset; update App permissions and reinstall if needed |
| `404` | Missing object or App lacks repository access | Confirm installation repository selection and owner/repo spelling |
| `422` | Validation failure | Read the returned `errors` array; fix fields or state |
| Network failure | Direct and proxy attempts failed | Check `GHUB_SOCKS5`, proxy listener, DNS, and outbound HTTPS |

A `403` from the token-exchange endpoint often means the App is suspended or the installation ID is wrong. A `401` from ordinary REST calls usually means the cached token was revoked; `auth reset` forces a fresh exchange.

## Revocation

- Uninstall or suspend the App in GitHub → Settings → Installations.
- Delete `~/.config/github-ops/` to remove local config, cached token, and any stored PAT.
- Remove the SSH public key separately; App revocation does not remove SSH credentials.
