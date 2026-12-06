# github-ops

一个零依赖、无 Cookie、可无人值守运行的 GitHub 自动化 CLI，也可以直接作为 AI Agent Skill 使用。

支持两种认证方式：

- **GitHub App**：App ID + PEM 私钥 + Installation ID，自动签发、缓存并续期安装令牌。
- **Fine-grained PAT**：通过环境变量或本地配置复用个人访问令牌。

REST API 与 Git 共用同一套凭据来源。PAT 模式下 `git clone/push` 默认走 HTTPS；App 模式下默认走 SSH over 443。

## 功能

- 仓库：列表、查询、创建、fork、编辑、归档、删除
- 文件：读取、写入、删除、递归目录树
- 分支：列表、创建、删除
- Issue：查询、创建、编辑、评论
- Pull Request：查询、创建、评论、评审、检查、diff、合并
- Release：列表、查询、创建、上传资产、删除
- 搜索：仓库、代码、Issue/PR
- 通用 REST：`ghub api METHOD PATH`，支持分页、查询参数和 dry-run
- Git：clone、remote、push；支持 PAT HTTPS 和 App SSH
- Agent 友好：JSON/TSV 输出、字段裁剪、大输出落盘、明确的安全确认门禁

## 环境要求

- Node.js 18+
- `curl`
- `git`
- Bash（仅安装脚本需要；Windows 使用 Git Bash）
- SSH 模式还需要 `ssh` 和 `ssh-keygen`

无 npm 运行时依赖。

## 快速开始

### 方式一：Fine-grained PAT

1. 在 GitHub 创建 Fine-grained PAT，只授予实际需要的仓库权限。
2. 推荐通过环境变量提供令牌：

```bash
export GITHUB_TOKEN="your_token"
node scripts/ghub.mjs whoami
```

3. 也可以写入本地配置，避免每次设置环境变量：

```bash
mkdir -p ~/.config/github-ops
chmod 700 ~/.config/github-ops
cat > ~/.config/github-ops/config.json <<'JSON'
{
  "token": "your_token",
  "owner": "your-username"
}
JSON
chmod 600 ~/.config/github-ops/config.json
```

Windows PowerShell：

```powershell
$env:GITHUB_TOKEN = "your_token"
node .\scripts\ghub.mjs whoami
```

> 不要把真实 token 写进仓库、Issue、日志或聊天记录。

### 方式二：GitHub App

适合服务器、CI 和需要自动续期的长期自动化。App 安装令牌通常一小时过期，CLI 会自动缓存并在到期前续期。

```bash
bash scripts/install.sh \
  --app-id 12345 \
  --installation-id 123456 \
  --key-file /secure/path/github-app.pem \
  --owner your-username
```

安装脚本会：

- 校验 PEM 私钥；
- 写入权限为 `600` 的配置文件；
- 可选生成专用 SSH key；
- 备份并更新 `~/.ssh/config`，使用 `ssh.github.com:443`。

App 创建、权限和安装步骤见 [references/setup.md](references/setup.md)。

## 使用

在本仓库根目录执行：

```bash
GHUB="node scripts/ghub.mjs"

$GHUB auth status
$GHUB whoami
$GHUB repo list --owner your-username --limit 20 --table
$GHUB repo get owner/repo
$GHUB file tree owner/repo --recursive --ref main --table
$GHUB file get owner/repo README.md --ref main --raw
```

创建分支并提交文件：

```bash
$GHUB file put owner/repo docs/example.md \
  --new-branch docs/example \
  --from main \
  --content "Hello from github-ops" \
  --message "docs: add example"
```

创建 Issue 和 PR：

```bash
$GHUB issue create owner/repo --title "Bug" --body "Details"
$GHUB pr create owner/repo \
  --base main \
  --head docs/example \
  --title "Add example" \
  --body "Summary" \
  --yes
```

Git clone/push：

```bash
# PAT 模式默认 HTTPS；App 模式默认 SSH
$GHUB git clone owner/repo ./checkout
$GHUB git push ./checkout --upstream
```

完整命令示例见 [references/operations.md](references/operations.md)。

### 作为 Agent Skill 使用

将本仓库复制到 Agent 的 Skill 目录，例如：

```text
~/.qoder/skills/github-ops/
~/.claude/skills/github-ops/
~/.agents/skills/github-ops/
```

Skill 入口为 [SKILL.md](SKILL.md)，其中定义了认证、命令选择和安全边界。

### 通过 npm 包形态使用

仓库提供 `bin` 映射，可本地链接后使用 `ghub` 命令：

```bash
npm install
npm link
ghub --help
```

## 实现方式

```text
CLI / Agent
    |
    v
ghub.mjs
    |-- loadConfig(): config.json + environment variables
    |-- resolveAuth(): PAT or GitHub App installation token
    |-- api(): curl transport, proxy retry, JSON/error handling
    |-- command handlers: repo/file/branch/issue/pr/release/search
    |
    +-- git-credential.mjs: Git HTTPS credential helper
```

### 认证

GitHub App 模式：

```text
App ID + PEM
  -> RS256 JWT
  -> POST /app/installations/{id}/access_tokens
  -> installation token
  -> cache in token-cache.json (0600)
  -> automatic renewal before expiry
```

PAT 模式优先级：`GITHUB_TOKEN` / `GH_TOKEN` > `config.json.token` > GitHub App。

### 网络与安全

- REST 请求使用 `curl`，支持可选 SOCKS5 代理和直连回退。
- HTTPS Git 通过 stdin/stdout 传递凭据，不把 token 放进 URL 或 `.git/config`。
- HTTPS Git 隔离全局/系统 Git 配置，防止 URL 重写把认证流量导向第三方代理。
- 删除仓库/文件/分支/Release、合并 PR、强制推送等操作要求显式确认。
- 配置目录和 token 缓存使用限制性权限。
- 默认不输出 token；`auth token --quiet` 仅供明确的 shell 管道使用。

更多细节见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 安全建议

- 优先使用 Fine-grained PAT，并限制资源 owner 和仓库范围。
- 只授予完成工作所需的权限。
- 不要把 `config.json`、`token-cache.json`、`.pem` 或 `.env` 提交到 Git。
- 在 CI 中使用 Secret 注入 `GITHUB_TOKEN`，不要写进 workflow 文件。
- 定期轮换凭据；机器停用后撤销 App installation、PAT 和 SSH key。

## 开发

```bash
npm install
npm test
node scripts/ghub.mjs --help
```

当前测试以语法检查和 CLI 冒烟测试为主；所有会修改云端状态的命令都应先在测试仓库中验证。

## 许可证

[MIT](LICENSE)
