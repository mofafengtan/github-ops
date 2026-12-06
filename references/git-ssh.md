# Git over HTTPS and SSH

## Transport selection

`github-ops` selects the Git transport automatically:

- PAT configured: HTTPS using `scripts/git-credential.mjs`
- GitHub App only: SSH using the installer-managed key

Force a transport when needed:

```bash
node scripts/ghub.mjs git clone OWNER/REPO --https
node scripts/ghub.mjs git clone OWNER/REPO --ssh
```

## HTTPS with a PAT

The credential helper reads the token from `GITHUB_TOKEN`, `GH_TOKEN`, or `config.json.token`, then returns it to Git over stdin/stdout. The token is not embedded in the remote URL or written to `.git/config`.

HTTPS operations disable global/system Git config for the child process. This prevents URL rewrite rules from redirecting authenticated traffic through a third-party proxy. Clones store the canonical `https://github.com/OWNER/REPO.git` origin.

`git push` detects GitHub HTTPS origins and repairs proxy-wrapped GitHub URLs before pushing. Non-GitHub remotes are left unchanged.

```bash
GHUB="node scripts/ghub.mjs"
$GHUB git clone OWNER/REPO ./checkout
$GHUB git push ./checkout --upstream
```

For an existing checkout, ordinary Git commands work after `ghub git clone`:

```bash
git -C ./checkout status
git -C ./checkout pull --ff-only
git -C ./checkout add path/to/file
git -C ./checkout commit -m "Update file"
$GHUB git push ./checkout
```

## SSH over port 443

SSH is useful when outbound HTTPS is restricted. The installer adds this managed block to `~/.ssh/config`:

```sshconfig
# BEGIN github-ops managed
Host github.com
    HostName ssh.github.com
    Port 443
    User git
    IdentityFile ~/.ssh/github_ops_ed25519
    IdentitiesOnly yes
    StrictHostKeyChecking accept-new
# END github-ops managed
```

This keeps normal remote URLs working:

```text
git@github.com:OWNER/REPO.git
```

### One-time key registration

```bash
node scripts/ghub.mjs ssh pubkey
```

Add the printed `ssh-ed25519 ... github-ops` line as either:

- an account SSH key, or
- a repository Deploy Key with **Allow write access** enabled.

Then test:

```bash
node scripts/ghub.mjs ssh test
```

Expected message: `Hi USERNAME! You've successfully authenticated, but GitHub does not provide shell access.` The CLI treats this as success even though SSH exits with status 1.

## Safety

Prefer `--force-with-lease` (used by `git push --force`) over `--force`, and require user approval before any force-push.

```bash
$GHUB git push ./checkout --force --yes
```

## Troubleshooting

### `Permission denied (publickey)`

1. Run `node scripts/ghub.mjs ssh pubkey` and confirm the key is registered on the correct account or repository.
2. For a Deploy Key, confirm **Allow write access** is enabled.
3. Inspect the effective SSH config:

```bash
ssh -G github.com | grep -E '^(hostname|port|identityfile|identitiesonly) '
```

4. Test verbose authentication:

```bash
ssh -vv -o BatchMode=yes -T git@github.com
```

Do not paste private key material into logs or chat.

### HTTPS authentication failed

- Confirm the PAT has Contents read/write permission for the repository.
- Confirm `GITHUB_TOKEN` or `config.json.token` is set.
- Run with `GHUB_DEBUG=1` to inspect transport selection.
- Confirm no corporate proxy or Git URL rewrite is intercepting the request.

### `Host key verification failed`

Remove only the stale GitHub host key after verifying the server:

```bash
ssh-keygen -R '[ssh.github.com]:443'
ssh-keygen -R '[github.com]:22'
node scripts/ghub.mjs ssh test
```

### `Repository not found`

- Confirm repository name and owner.
- For a Deploy Key, confirm it belongs to this repository.
- Confirm the App installation includes the repository for API operations.

### Port 443 blocked

Try GitHub's standard SSH port:

```bash
ssh -p 22 -o BatchMode=yes -T git@github.com
```

If that succeeds, change the managed block only after the user approves a persistent SSH configuration change.
