# Setup: PAT, GitHub App, installation, and SSH key

## Option A: Browser-assisted Fine-grained PAT

The recommended first-time setup is:

```bash
node scripts/ghub.mjs auth login
```

The CLI opens GitHub's Fine-grained PAT creation page automatically. Select the resource owner, only the repositories the agent should access, and the minimum repository permissions. Common choices are Metadata (required), Contents, Issues, and Pull requests. Choose the shortest practical expiration.

Paste the generated token back into the terminal. Input is hidden, the token is verified with `GET /user`, the login is saved as the default owner, and `config.json` is written with mode `600`. No browser cookie or session is read or stored.

Useful variants:

```bash
node scripts/ghub.mjs auth login --no-browser
node scripts/ghub.mjs auth login --classic
printf '%s' "$GITHUB_TOKEN" | node scripts/ghub.mjs auth login --token-stdin --no-browser
```

Use `--classic` only when a Fine-grained PAT does not support the required endpoint. Environment variables `GITHUB_TOKEN` / `GH_TOKEN` remain supported and take precedence over the saved PAT. If they are set during login, the CLI prints a warning.

No browser session or cookie is used by the CLI after the token is created.

## Option B: GitHub App

### 1. Create the GitHub App

On a device/browser that can reach GitHub, open:

`Settings → Developer settings → GitHub Apps → New GitHub App`

Use these values:

| Field | Value |
| --- | --- |
| GitHub App name | Any unique name, e.g. `qoder-ops` |
| Homepage URL | Your GitHub profile URL or any valid URL you control |
| Webhook | Deactivate; API-only usage needs no webhook |
| Callback URL | Leave blank |
| Request user account data | Leave off unless you explicitly need user OAuth |

### 2. Grant repository permissions

For the requested read/write scope, set:

| Permission | Access | Why |
| --- | --- | --- |
| Metadata | Read-only | Mandatory for repository access |
| Contents | Read & write | Files, commits, releases, repository content |
| Issues | Read & write | Issues and comments |
| Pull requests | Read & write | PRs, reviews, comments, merges |
| Administration | Read & write | Repo settings, creation/deletion, deploy keys |
| Checks | Read-only | PR check-run status |
| Commit statuses | Read-only | Combined commit status |
| Actions | Read-only | Optional: inspect workflow runs without triggering writes |

Do **not** grant organization administration, secrets, members, or user deletion permissions unless the user explicitly asks for them.

Releases use the Contents permission; there is no separate Releases permission to enable.

### 3. Generate and install

1. Create the App.
2. On the App page, generate a private key and download the `.pem` file.
3. Open `Install App` from the left sidebar.
4. Choose the target account/org and either all repositories or only the repositories the agent should manage.
5. After installation, the URL contains the numeric installation ID:

```text
https://github.com/settings/installations/123456
                                                  ^^^^^^^
```

Alternatively, after configuring the App ID and key path, list installations:

```bash
SKILL_DIR="$(pwd)"
node "$SKILL_DIR/scripts/ghub.mjs" auth installations
```

### 4. Install locally

```bash
SKILL_DIR="$(pwd)"
bash "$SKILL_DIR/scripts/install.sh" \
  --app-id 12345 \
  --installation-id 123456 \
  --key-file /secure/path/qoder-ops.pem \
  --owner YOUR_USERNAME
```

The installer:

- validates `node`, `curl`, and `git`, plus `ssh`/`ssh-keygen` unless `--no-ssh` is set;
- writes `~/.config/github-ops/config.json` with mode `600`;
- validates the PEM key;
- uses a SOCKS5 proxy only when `--proxy` or `GHUB_SOCKS5` is explicitly set;
- generates `~/.ssh/github_ops_ed25519` if absent;
- backs up `~/.ssh/config` and prepends a managed `github.com` block using `ssh.github.com:443`.

The private key is **not copied**; `config.json` stores its path. Keep the PEM file readable only by the user (`chmod 600`).

### 5. Register the SSH key

Print the public key:

```bash
node "$SKILL_DIR/scripts/ghub.mjs" ssh pubkey
```

Add it in either of two ways:

- **Account SSH key:** GitHub → Settings → SSH and GPG keys → New SSH key. Grants git access to repositories the account can access.
- **Repository Deploy Key:** Repository → Settings → Deploy keys → Add deploy key, enable **Allow write access**. Grants access only to that repository.

Then verify:

```bash
node "$SKILL_DIR/scripts/ghub.mjs" auth status
node "$SKILL_DIR/scripts/ghub.mjs" ssh test
```

Successful SSH output contains `Hi USERNAME! You've successfully authenticated`.

### 6. Persistence and revocation

After this one-time setup, no browser login, cookie, or interactive credential prompt is needed. The installation token is regenerated automatically from the persistent App ID, installation ID, and private key.

To revoke access:

1. Suspend or uninstall the GitHub App installation.
2. Delete the local `~/.config/github-ops/` directory if decommissioning the machine.
3. Remove the SSH key from GitHub and delete `~/.ssh/github_ops_ed25519*` if it is no longer needed.

## Limitations

- GitHub Apps cannot access gists or user notifications. Use a PAT via `GITHUB_TOKEN` for those commands.
- An App installation token cannot register an SSH key on the user's account automatically; the public-key step is manual and one-time.
- App permissions are capped by the installation's selected repositories. A `404` may mean the repository was not included during installation.
