# Operations cookbook

Set a shell alias in the current command block:

```bash
GHUB="node scripts/ghub.mjs"
```

## Output control

- Default: one compact JSON value on stdout, errors on stderr with a nonzero exit.
- `--field full_name,private`: project only selected fields.
- `--table`: TSV table for list commands.
- `--limit N`: cap list results and stop pagination early.
- `--paginate`: follow `Link: rel="next"` headers.
- `--pretty`: indented JSON.
- `--full`: reserved for full-content workflows; normal output is not silently truncated.
- Output over 500 KB is saved to a `/tmp/ghub-output-*.json` path instead of flooding context.

## Raw REST escape hatch

```bash
$GHUB api GET /repos/OWNER/REPO
$GHUB api GET /repos/OWNER/REPO/contents/README.md --param ref=main
$GHUB api POST /repos/OWNER/REPO/issues \
  -f title="Bug title" -f body="Reproduction steps"
$GHUB api PATCH /repos/OWNER/REPO -f description="Updated"
$GHUB api GET /search/issues -f q='repo:OWNER/REPO is:pr is:open' --paginate
$GHUB api POST /some/endpoint --data '{"key":"value"}'
$GHUB api POST /some/endpoint --data @/path/to/body.json
```

`-f` parses valid JSON values (numbers, booleans, arrays, objects); `-F` always sends a literal string. Use `--param` for query parameters and `--dry-run` to preview writes.

## Repositories

```bash
$GHUB repo list --owner USERNAME --limit 20 --table
$GHUB repo get OWNER/REPO
$GHUB repo create new-repo --owner USERNAME --private --description "..."
$GHUB repo create from-template --template OWNER/TEMPLATE --private
$GHUB repo edit OWNER/REPO --description "..." --topics cli,automation
$GHUB repo archive OWNER/REPO
$GHUB repo unarchive OWNER/REPO
$GHUB repo fork OWNER/REPO --owner USERNAME --default-branch-only
$GHUB repo delete OWNER/REPO --yes
```

`repo delete` requires explicit approval and `--yes`. Creating from a template uses the template repository's generation endpoint.

## Files, commits, and branches

```bash
$GHUB file tree OWNER/REPO --recursive --ref main --table
$GHUB file get OWNER/REPO README.md --ref main --raw
$GHUB file get OWNER/REPO src/app.js --ref main --json

$GHUB branch list OWNER/REPO
$GHUB branch create OWNER/REPO fix/login --from main --yes
$GHUB file put OWNER/REPO src/app.js --file ./app.js \
  --new-branch fix/login --from main --message "Fix login redirect"
$GHUB file put OWNER/REPO README.md --content "New README" \
  --branch main --message "Update README"
$GHUB file delete OWNER/REPO old.txt --sha BLOB_SHA --branch main --yes
$GHUB branch delete OWNER/REPO fix/login --yes
```

`file put` automatically reads the current blob SHA when updating an existing file. Use `--new-branch` to avoid writing directly to the default branch. The default branch cannot be deleted.

## Issues

```bash
$GHUB issue list OWNER/REPO --state open --limit 20 --table
$GHUB issue get OWNER/REPO 42
$GHUB issue create OWNER/REPO --title "Bug" --body "Details" --labels bug,urgent
$GHUB issue edit OWNER/REPO 42 --state closed --labels triaged
$GHUB issue comment OWNER/REPO 42 --body "Fixed in #51"
$GHUB issue comments OWNER/REPO 42
```

## Pull requests

```bash
$GHUB pr list OWNER/REPO --state open --limit 20 --table
$GHUB pr get OWNER/REPO 51 --comments
$GHUB pr create OWNER/REPO --title "Fix login" --body "Summary" \
  --base main --head fix/login --yes
$GHUB pr files OWNER/REPO 51
$GHUB pr diff OWNER/REPO 51
$GHUB pr checks OWNER/REPO 51
$GHUB pr comment OWNER/REPO 51 --body "Looks good to me"
$GHUB pr review OWNER/REPO 51 --approve
$GHUB pr review OWNER/REPO 51 --request-changes --body "Please add a test"
$GHUB pr ready OWNER/REPO 51
$GHUB pr update-branch OWNER/REPO 51 --yes
$GHUB pr merge OWNER/REPO 51 --method squash --yes
```

Before merging, inspect `pr get`, `pr checks`, and `pr diff`. Merging requires explicit approval and `--yes`; the CLI refuses already-merged or closed PRs.

## Releases and search

```bash
$GHUB release list OWNER/REPO
$GHUB release create OWNER/REPO --tag v1.2.3 --name "v1.2.3" \
  --body "Changelog" --generate-notes
$GHUB release upload OWNER/REPO RELEASE_ID ./dist/app.tar.gz
$GHUB release get OWNER/REPO v1.2.3
$GHUB release delete OWNER/REPO v1.2.3 --yes

$GHUB search repos "topic:automation language:python"
$GHUB search code "path:src filename:*.js"
$GHUB search issues "repo:OWNER/REPO is:open label:bug"
```

## PAT-only extras

```bash
GITHUB_TOKEN=... $GHUB gist list
GITHUB_TOKEN=... $GHUB gist create notes.md --content "..." --public
GITHUB_TOKEN=... $GHUB notify list --unread
GITHUB_TOKEN=... $GHUB notify read --thread THREAD_ID
```

GitHub Apps cannot access gists or user notifications. Do not weaken App permissions to work around this; use a narrowly scoped PAT.
