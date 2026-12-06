# 让 AI Agent 免登录、无 Cookie 操作 GitHub

[English](README.md) | [简体中文](README.zh-CN.md)

**github-ops** 把 GitHub API、官方 MCP 工具和 Git 操作封装成 CLI、Agent Skill 与 MCP Server。首次配置令牌后，Agent 可无人值守管理仓库、文件、Issue、PR、Release 和 Git 远程流程，不再反复要求浏览器登录或注入 Cookie。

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
- MCP：官方 GitHub MCP 工具原样透传，额外提供 Git clone/status/remote/push 和上游状态检查
- Agent 友好：JSON/TSV 输出、字段裁剪、大输出落盘、明确的安全确认门禁

## 环境要求

- Node.js 20+（直接运行 CLI 可用 Node.js 18+；MCP 和 npm 包依赖链要求 Node.js 20+）
- `curl`
- `git`
- Bash（仅安装脚本需要；Windows 使用 Git Bash）
- SSH 模式还需要 `ssh` 和 `ssh-keygen`

CLI 本身不依赖 npm 包；MCP Server 使用 `@modelcontextprotocol/sdk`，运行 MCP 前需执行 `npm install`（或 `npm ci`）。MCP 依赖链要求 Node.js 20+，以避免已知安全漏洞。

## 快速开始

### 方式一：浏览器辅助 PAT 登录（推荐）

首次使用只需运行：

```bash
node scripts/ghub.mjs auth login
```

命令会自动打开 GitHub 的 Fine-grained PAT 创建页。按页面提示选择资源 owner、仓库和最小权限，生成令牌后回到终端粘贴；输入不会回显。CLI 会在线验证令牌、自动获取用户名，并以权限 `600` 保存到 `~/.config/github-ops/config.json`。

常用选项：

```bash
# 浏览器无法自动打开时，手动访问打印的网址
node scripts/ghub.mjs auth login --no-browser

# 经典 PAT（仅当 Fine-grained PAT 不支持所需接口时）
node scripts/ghub.mjs auth login --classic

# CI / Agent 自动化：从标准输入读取令牌，不打开浏览器
printf '%s' "$GITHUB_TOKEN" | node scripts/ghub.mjs auth login --token-stdin --no-browser
```

> 不要把真实 token 写进仓库、Issue、日志或聊天记录。PAT 过期后重新运行 `auth login` 即可；GitHub App 模式仍适合需要自动续期的服务器。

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

### 作为 MCP Server 使用

MCP 模式保留现有 CLI/Skill，同时提供两类工具：

- **官方工具透传**：工具名称、参数和返回结果保持原样，默认连接 GitHub 官方远程 MCP Server。
- **本地 Git 增强**：`github_ops_git_clone`、`github_ops_git_status`、`github_ops_git_remote`、`github_ops_git_push`、`github_ops_mcp_status`。

先安装依赖：

```bash
npm install
```

然后在支持 stdio MCP 的客户端中配置（路径替换为实际绝对路径）：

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

Windows 路径示例：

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

PAT 通过客户端环境变量 `GITHUB_TOKEN` / `GH_TOKEN` 注入，或使用现有 `~/.config/github-ops/config.json`。不要把令牌写进 MCP 配置。

常用环境变量：

| 变量 | 用途 |
| --- | --- |
| `GHUB_MCP_URL` | 上游 MCP 地址，默认 `https://api.githubcopilot.com/mcp/` |
| `GHUB_MCP_READ_ONLY=1` | 只暴露上游和自定义工具中明确标记为只读的工具 |
| `GHUB_MCP_DISABLED=1` | 禁用官方透传，仅使用本地 Git 和状态工具 |
| `GHUB_CONFIG_DIR` | 复用现有配置目录 |

官方远程 MCP 需要 PAT；GitHub App installation token 继续用于 CLI 和 Git，不冒充 PAT 发送给官方 MCP。调用 `github_ops_mcp_status` 可查看连接状态、工具数量和最近错误。完整说明见 [references/mcp.md](references/mcp.md)。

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

- REST 请求使用 `curl`，支持可选 SOCKS5 代理和直连回退；官方 MCP 透传使用 Node HTTPS，当前不走该 SOCKS5 配置。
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
