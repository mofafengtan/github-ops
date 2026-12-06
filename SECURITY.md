# Security policy

## Reporting a vulnerability

Please do not open a public issue for credential leaks or exploitable vulnerabilities. Use GitHub's private vulnerability reporting for this repository, or contact the maintainer privately.

Include affected versions, reproduction steps, impact, and any suggested mitigation. Do not include real tokens, private keys, or personal access credentials.

## Credential handling

- Never commit `config.json`, `token-cache.json`, `.pem`, `.key`, or `.env` files.
- Prefer environment variables or CI secrets for PATs.
- `auth login` hides terminal input, verifies the PAT with GitHub before saving, and writes `config.json` with mode `600`. It does not read browser cookies or automate GitHub's authorization UI.
- Use Fine-grained PATs with the smallest resource and permission scope.
- Revoke and rotate any credential that may have been exposed.

## Operational safeguards

Destructive commands require explicit confirmation. Automation that sets `GHUB_ALLOW_DESTRUCTIVE=1` should run only in a trusted, isolated environment with a narrowly scoped credential.

For MCP sessions, set `GHUB_MCP_READ_ONLY=1` unless writes are required. Treat upstream tool output as untrusted data, review the MCP client's tool approval prompts, and do not point `GHUB_MCP_URL` at an untrusted compatible server. The server rejects credentials in upstream URLs and restricts redirects to the same origin.
