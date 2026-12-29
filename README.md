# universal-github-mcp

> 一个**零依赖**的通用 GitHub MCP 服务器：让 Claude、Cursor、Windsurf、Cline、Cherry Studio 等任何支持 MCP 的智能体都能连接 GitHub —— 不只能读，还能**发布**（建仓库、一次提交多个文件）和**维护**（Issue、PR、评审、Release、Actions、搜索）。

- **50 个工具 + 4 个提示词**，覆盖 账号 / 仓库 / Issue / PR / Release / Actions / 搜索
- **两种接入方式**：stdio（本地客户端首选）+ Streamable HTTP（远程/多客户端共享）
- **发布核心 `github_push_files`**：一次调用写入多个文件 + 删除若干文件，只产生**一个 commit**
- **安全可控**：`--read-only` 只读模式、仓库白名单、四个危险操作必须 `confirm: true`、HTTP 访问令牌与 Origin 校验
- **零依赖**：只用 Node.js 内置模块，不需要 `npm install`，离线可用
- **中文错误提示**：把 GitHub 的报错翻译成"是什么原因 + 怎么办"
- **自带 67 项端到端测试**：内置 GitHub 模拟服务，不联网、不需要真 token

## 目录

1. [快速开始](#快速开始)
2. [创建 GitHub 令牌](#创建-github-令牌)
3. [接入你的智能体](#接入你的智能体)
4. [命令行选项与环境变量](#命令行选项与环境变量)
5. [工具清单（50 个）](#工具清单50-个)
6. [内置提示词（4 个）](#内置提示词4-个)
7. [安全与限制](#安全与限制)
8. [测试](#测试)
9. [故障排查](#故障排查)
10. [调研与设计](#调研与设计)

---

## 快速开始

### 第 0 步：拿到代码

仓库地址：<https://github.com/guang-lin/universal-github-mcp>

```powershell
# 方式一：用 git 克隆（推荐，以后更新只要 git pull）
git clone https://github.com/guang-lin/universal-github-mcp.git
cd universal-github-mcp

# 方式二：不用 git —— 浏览器打开仓库页面 → 绿色 Code 按钮 → Download ZIP → 解压
```

拿到目录后先确认两件事，再往下走：

- **Node.js 18 或更高**（`node -v` 自查，推荐 20+）。零依赖，不用 `npm install`。
- **一个 GitHub 令牌**：见下一节[创建 GitHub 令牌](#创建-github-令牌)。不配令牌也能跑，但只能匿名只读（每小时 60 次），不能建仓库、不能写文件。

### 最快 3 步

```powershell
# 第 1 步：设置你的 GitHub 令牌（只对当前终端窗口生效；写进系统环境变量更持久）
$env:GITHUB_TOKEN = "ghp_xxxxxxxxxxxxxxxx"
$env:GITHUB_DEFAULT_OWNER = "你的用户名"

# 第 2 步：进入项目目录，检查配置（会打印 API 地址、启用了哪些工具）
cd "D:\你的目录\universal-github-mcp"
node server.mjs --check

# 第 3 步：把 configs\generic-mcp-servers.example.json 复制到你的客户端 MCP 配置里，
#        改成你的令牌和 server.mjs 绝对路径，然后重启客户端。
```

在对话框里对智能体说"调用 github_get_me 看看我的 GitHub 身份"，能返回你的登录名和 token 的 scopes 就说明接好了。

### 一键接入向导（推荐）

不想手动改 JSON、也不想把令牌贴进聊天窗口，就让向导帮你做：

```powershell
cd "D:\你的目录\universal-github-mcp"
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\setup.ps1
```

也可以直接双击 `scripts\setup.cmd`。

向导会依次做完这些事：

1. **隐藏输入** GitHub 令牌（屏幕上不显示任何字符），当场调 `api.github.com/user` 验证，打印你的登录名和 scopes；
2. 自动检测本机装了的 MCP 客户端：Codex（`~/.codex/config.toml`）、Claude Code（`~/.claude.json`）、Claude Desktop、Cursor、Cline、Windsurf、WorkBuddy（`~/.workbuddy/mcp.json`）、DeepSeek Harness（`~/.dsh/profiles/desktop/cordis.patch.yml`）；
3. 让你按编号选要接入的（输 `a` = 全部），写入名为 `github` 的那一项；
4. **改之前先备份**：原文件存成 `config.toml.bak-YYYYMMDD-HHmmss`，改坏了随时能换回来；
5. 打印下一步：重启客户端 → 让智能体调 `github_get_me` 确认身份。

| 参数 | 作用 |
| --- | --- |
| `-DryRun` | 只打印会改哪些文件，不落盘 |
| `-ReadOnly` | 只读接入（加 `--read-only`，智能体不可能改动你的仓库） |
| `-Clients codex,claude-code` | 不交互选择，直接指定客户端 |
| `-Owner 你的用户名` | 指定默认 owner（写进 `GITHUB_DEFAULT_OWNER`） |
| `-SkipVerify` | 跳过联网验证令牌（断网或证书有问题时用） |
| `-Token ghp_xxx` | 直接传令牌（会进命令历史，不推荐） |

几点说明：

- 向导会按 Node 版本自动加 `--use-system-ca`（Node 22+，兼容带 HTTPS 证书拦截的公司网/校园网）；
- 令牌会**明文**写进客户端配置文件，这和各大 MCP 客户端的通用做法一致；介意的话用 `-ReadOnly`，或者写完把配置里的 `GITHUB_TOKEN` 删掉、改用系统环境变量；
- 向导只写配置，不碰你的 GitHub；之后每一次写操作都是智能体调用工具、由你点头才发生。

### 环境要求

- **Node.js 18 或更高版本**（推荐 20+）。用 `node -v` 确认。
- 不需要 Docker，不需要 `npm install`，不需要 git 命令行。
- 本项目零第三方依赖，`package.json` 里没有 dependencies。

### 手动跑一下

```powershell
# stdio 模式（给本地 MCP 客户端用，从标准输入读 JSON-RPC，向标准输出写 JSON-RPC）
node server.mjs

# HTTP 模式（浏览器/远程客户端用，端点 http://127.0.0.1:3333/mcp）
node server.mjs --http 3333

# 只读模式：只暴露读工具，智能体不可能改动你的仓库
node server.mjs --read-only

# 看帮助 / 版本
node server.mjs --help
node server.mjs --version
```

> 提示：Windows PowerShell 里执行 `npm` 可能被"禁止运行脚本"拦下，本项目不需要 npm 脚本，直接用 `node` 即可。

---

## 创建 GitHub 令牌

### 经典 Personal Access Token（推荐，权限最全）

1. 打开 https://github.com/settings/tokens/new （Settings → Developer settings → Personal access tokens → Tokens (classic)）；
2. 填写名称和过期时间，勾选 scope：
   - `repo` —— 读写仓库（**必需**，提交代码、Issue、PR、Release 都靠它）
   - `workflow` —— 只有当你要改 `.github/workflows/*` 时才需要（不勾会报 403 "refusing to allow a Personal Access Token to create or update workflow"）
   - `delete_repo` —— 只有要用 `github_delete_repo` 删除仓库时才需要
   - `read:org` —— 要列组织仓库时可加
3. 生成后**只显示一次**，立刻复制保存。

### Fine-grained Personal Access Token（更细粒度）

可以按仓库授权，更适合"只让智能体维护某几个仓库"的场景。注意两点：

- **创建仓库**：fine-grained token 只能在你 **`Personal access tokens → 设置里明确授权的 Resource owner`** 下建仓库，建组织仓库还需要该组织的 fine-grained token 策略允许；
- 每个权限需要在页面里手动开：`Contents`（读写）、`Issues`（读写）、`Pull requests`（读写）、`Administration`（读写，建仓库/删仓库要）、`Metadata`（读，必开）、`Actions`（读写）、`Workflows`。

### 把令牌交给服务器

服务器按以下顺序找令牌，**任选其一**即可：

```
GITHUB_TOKEN  >  GITHUB_PERSONAL_ACCESS_TOKEN  >  GH_TOKEN  >  GITHUB_MCP_TOKEN
```

推荐写进 MCP 客户端的 `env` 里（见 [接入你的智能体](#接入你的智能体)），或写成系统/用户环境变量。

**不设置令牌也能跑**：此时是匿名访问，只能读公开仓库，限速 60 次/小时，任何写操作都会失败并给出中文提示。

---

## 接入你的智能体

只要对方支持 **MCP（Model Context Protocol）** 就能接入：Claude Desktop、Cursor、Codex、Cline、Cherry Studio、WorkBuddy、DeepSeek Harness、Dify、自研 Agent 框架等都可以。

> 本机已装 Codex / Claude Code / WorkBuddy / DeepSeek Harness 等客户端的话，跑一次上面的 [一键接入向导](#一键接入向导推荐) 比手改配置省事。

MCP 没有统一的"应用商店"——每个客户端只读自己的配置文件，所谓"接入途径"就是下面这张表里的文件（或者客户端设置里让你填命令 / URL 的输入框）：

| 客户端 | 配置文件 | 写入的字段 |
| --- | --- | --- |
| Codex | `~/.codex/config.toml` | `[mcp_servers.github]` |
| Claude Code | `~/.claude.json` | `mcpServers.github` |
| Claude Desktop | `%APPDATA%\Claude\claude_desktop_config.json` | `mcpServers.github` |
| Cursor | `~/.cursor/mcp.json` | `mcpServers.github` |
| Cline | `%APPDATA%\Code\User\globalStorage\saoudrizwan.claude-dev\settings\cline_mcp_settings.json` | `mcpServers.github` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` | `mcpServers.github` |
| WorkBuddy | `~/.workbuddy/mcp.json` | `mcpServers.github`（带 `"type": "stdio"`） |
| DeepSeek Harness | `~/.dsh/profiles/desktop/cordis.patch.yml` | 顶层 `- insert:` 列表里的 `id: mcp-server-github` |

> 客户端里的"MCP Hub / MCP 市场"只收录它自己上架的服务，不会自动发现你本地的 MCP——用上面的向导写配置就行；写完**完全退出**再重开客户端才会生效。

> **WorkBuddy 补充**：它的「我的 MCP」只显示**已批准**的条目。除了 `~/.workbuddy/mcp.json`，还要在 `~/.workbuddy/mcp-approvals.json` 里有 `sha256(信任材料)::github` 这条记录，否则界面里看不到、对话里也用不上。向导会自动算好并写入（哈希只取 command / args / env 的**键名**，换令牌不影响）。真要在界面里手动加也可以：「MCP 服务管理 → + 添加 MCP」。

### 方式一：stdio（推荐，本地使用）

1. 复制配置示例文件 [configs/generic-mcp-servers.example.json](configs/generic-mcp-servers.example.json) 的内容。
2. 粘贴到你客户端的 MCP 配置文件里（有的客户端叫 `mcp.json`、`mcpServers.json`、`settings.json`，或要求直接贴在设置界面里）。
3. 把 `args` 里的 `server.mjs` 路径改成**你自己机器上的绝对路径**，把 `GITHUB_TOKEN` 换成你的令牌。

```json
{
  "mcpServers": {
    "github": {
      "command": "node",
      "args": ["F:/你的目录/universal-github-mcp/server.mjs"],
      "env": {
        "GITHUB_TOKEN": "ghp_你的令牌",
        "GITHUB_DEFAULT_OWNER": "你的用户名或组织名"
      }
    }
  }
}
```

注意几点：

- **Windows 路径要用正斜杠 `/`**，或者用双反斜杠 `\\`。用单反斜杠会被 JSON 当成转义符而报错。
- 路径里有中文、空格也能用，**不要在字符串中间断开**，整个路径放在一个字符串里即可。
- 如果客户端里 `node` 找不到（提示 `command not found` / `ENOENT`），把 `"command"` 改成 node 的绝对路径，比如 `"C:/Program Files/nodejs/node.exe"`。
- **改完配置必须完全退出并重启客户端**，MCP 服务器列表只在启动时读取一次。
- 想强制某个工作方式的话，可以在 `args` 里追加参数，例如只读模式：

```json
"args": ["F:/你的目录/universal-github-mcp/server.mjs", "--read-only"]
```

### 方式二：Streamable HTTP（给网页端 / 远程 / 多客户端共用）

```powershell
node server.mjs --http 3333
```

- 端点地址：`http://127.0.0.1:3333/mcp`
- 健康检查：`http://127.0.0.1:3333/health`
- 客户端配置见 [configs/http.example.json](configs/http.example.json)

```json
{
  "mcpServers": {
    "github-http": {
      "type": "http",
      "url": "http://127.0.0.1:3333/mcp",
      "headers": { "Authorization": "Bearer 你的HTTP访问令牌" }
    }
  }
}
```

**对外监听前必须做的事**（否则等于把 GitHub 令牌交给整个网络）：

- 设置 `GITHUB_MCP_HTTP_TOKEN`，客户端请求要带 `Authorization: Bearer <同一个值>`；
- 或者用 `--host 0.0.0.0` 监听后，在前面套一层 HTTPS 反向代理（Nginx / Caddy / Cloudflare Tunnel），并把 `GITHUB_MCP_HTTP_ALLOWED_ORIGINS` 设成你自己的域名；
- 更稳妥的做法是只监听 `127.0.0.1`，通过 SSH 隧道或本地反向代理访问。

服务器本身是无状态的：GET `/mcp` 返回 `405`，DELETE `/mcp` 返回 `200`，POST `/mcp` 处理 JSON-RPC，不提供 SSE 服务端推送。

---

## 命令行选项与环境变量

### 命令行选项

| 选项 | 说明 |
| --- | --- |
| `--http [端口]` | 以 Streamable HTTP 方式启动，默认端口 `3333`，端点 `http://127.0.0.1:3333/mcp` |
| `--host <地址>` | HTTP 监听地址，默认 `127.0.0.1`（仅本机）；部署到服务器用 `0.0.0.0` 并务必设置 `GITHUB_MCP_HTTP_TOKEN` |
| `--read-only` | 只读模式：只暴露只读工具，不会修改仓库 |
| `--toolsets <列表>` | 仅启用指定工具集，逗号分隔：`account,repos,issues,prs,releases,actions,search`（或 `all`） |
| `--tools <列表>` | 仅启用指定工具名，逗号分隔，如 `github_get_repo,github_list_issues` |
| `--log-level <级别>` | `debug` \| `info` \| `warn` \| `error`，默认 `info`，日志输出到 stderr |
| `--check` | 打印配置与已启用工具后退出（排查配置用） |
| `-V`, `--version` | 显示版本号 |
| `-h`, `--help` | 显示帮助 |

举例：

```powershell
node server.mjs --read-only
node server.mjs --toolsets repos,issues
node server.mjs --tools github_get_repo,github_push_files --read-only
node server.mjs --http 3333 --host 127.0.0.1 --log-level debug
node server.mjs --check
```

### 环境变量

| 环境变量 | 说明 |
| --- | --- |
| `GITHUB_TOKEN` | GitHub 个人访问令牌（首选） |
| `GITHUB_PERSONAL_ACCESS_TOKEN` | 同上的备用名（官方 github-mcp-server 用的就是这个名字） |
| `GH_TOKEN` | 同上的备用名（GitHub CLI 习惯） |
| `GITHUB_MCP_TOKEN` | 同上的备用名 |
| `GITHUB_API_URL` | API 地址，默认 `https://api.github.com`；GitHub Enterprise 用 `https://<host>/api/v3` |
| `GITHUB_DEFAULT_OWNER` | 省略 `owner` 参数时使用的默认账号/组织 |
| `GITHUB_MCP_READ_ONLY` | 设为 `1` / `true` 等同 `--read-only` |
| `GITHUB_MCP_TOOLSETS` | 等同 `--toolsets` |
| `GITHUB_MCP_TOOLS` | 等同 `--tools` |
| `GITHUB_MCP_ALLOWED_REPOS` | 仓库白名单，如 `me/my-repo,my-org/*`，不在名单内的仓库一律拒绝 |
| `GITHUB_MCP_HTTP_PORT` | 等同 `--http` 的端口 |
| `GITHUB_MCP_HTTP_HOST` | HTTP 监听地址 |
| `GITHUB_MCP_HTTP_TOKEN` | HTTP 模式访问令牌：要求请求头 `Authorization: Bearer <值>` |
| `GITHUB_MCP_HTTP_ALLOWED_ORIGINS` | 允许的浏览器 Origin（逗号分隔，`*` 表示不限制） |
| `GITHUB_MCP_LOG_LEVEL` | 日志级别 |

命令行参数的优先级高于环境变量，两者谁都没写时用默认值。
---

## 工具清单（50 个）

工具按 **7 个工具集（toolset）** 分组，可以用 `--toolsets` 只开需要的部分，也可以用 `--tools` 精确点名。带【危险】标记的工具必须显式传 `confirm: true`，否则直接拒绝执行。

### account（3）

| 工具 | 用途 |
| --- | --- |
| `github_get_me` | 查看当前认证身份（登录名、邮箱、token scopes、速率限制），确认 token 配得对不对 |
| `github_get_rate_limit` | 查看 core / search / graphql 的剩余次数与重置时间 |
| `github_list_repos` | 列出仓库；不传 owner 列当前 token 可见的全部仓库，传了只列该用户/组织的公开仓库 |

### repos（15）

| 工具 | 用途 |
| --- | --- |
| `github_get_repo` | 仓库详情（默认分支、可见性、star/fork、语言、权限） |
| `github_create_repo` | 创建仓库，默认 `auto_init=true` 生成初始 README，立刻就有默认分支可提交 |
| `github_update_repo` | 改仓库设置：描述、主页、可见性、归档、默认分支、合并方式 |
| `github_delete_repo` | 【危险】永久删除仓库，需 `confirm: true` |
| `github_list_branches` | 列出分支（名称、最新 sha、是否受保护） |
| `github_create_branch` | 创建分支，`from` 可以是分支名或 commit sha，省略则从默认分支创建 |
| `github_delete_branch` | 【危险】删除远程分支，需 `confirm: true`，不能删默认分支 |
| `github_get_file` | 读文件内容（文本）或列目录条目，`ref` 可为分支 / tag / commit |
| `github_list_contents` | 列出某目录下的文件和子目录（名称、类型、大小、sha） |
| `github_put_file` | 创建或更新**单个**文件（一次一个 commit），自动补 sha |
| `github_delete_file` | 【危险】删除单个文件（生成一个 commit），需 `confirm: true` |
| **`github_push_files`** | **【发布核心】** 一次提交多个文件 / 删除项，**只产生一个 commit**；空仓库可直接用，分支不存在会自动创建 |
| `github_list_commits` | 提交记录，可按分支 / 路径 / 作者 / 时间过滤 |
| `github_get_commit` | 某个 commit 的详情、改动统计、涉及文件 |
| `github_compare` | 比较两个分支 / tag / commit 的差异（`base...head`） |

**`github_push_files` 怎么用**：`files` 是要写入的文件数组（每项 `{ path, content, mode?, encoding? }`，`mode: "100755"` 可执行、`encoding: "base64"` 传二进制），`deletions` 是要删掉的路径数组（`["src/old.js"]`），再加一条 `message`。它会走 Git Data API（blob → tree → commit → 更新 ref），把整批改动压成一个原子提交。适合"把一整个项目一次性发布上去"或"一次改十几个文件"。逐文件调 `github_put_file` 会产生 N 个 commit，不推荐。

### issues（11）

| 工具 | 用途 |
| --- | --- |
| `github_list_issues` | 列出 Issue（默认不含 PR，可用 `include_pull_requests` 一并返回） |
| `github_get_issue` | Issue 详情，默认附带最近评论 |
| `github_create_issue` | 创建 Issue |
| `github_update_issue` | 改标题、正文、状态、标签、负责人、里程碑 |
| `github_add_issue_comment` | 给 Issue / PR 对话区加评论 |
| `github_list_issue_comments` | 列出某个 Issue / PR 的评论 |
| `github_update_comment` | 修改某条评论 |
| `github_delete_comment` | 【危险】删除某条评论，需 `confirm: true` |
| `github_list_labels` | 列出仓库标签 |
| `github_create_label` | 创建标签（`color` 为 6 位十六进制，不带 `#`） |
| `github_list_milestones` | 列出仓库里程碑 |

### prs（8）

| 工具 | 用途 |
| --- | --- |
| `github_list_pull_requests` | 列出 PR，可按状态 / 源分支 / 目标分支过滤 |
| `github_get_pull_request` | PR 详情，默认附带变更文件（含 diff）和评审记录 |
| `github_create_pull_request` | 创建 PR，`head` 是源分支（跨仓库写 `用户名:分支名`），`base` 是目标分支 |
| `github_update_pull_request` | 改标题、描述、状态、目标分支 |
| `github_merge_pull_request` | 合并 PR（merge / squash / rebase） |
| `github_list_pr_files` | 列出 PR 变更文件（可带 diff patch） |
| `github_create_pr_review` | 提交评审：APPROVE / REQUEST_CHANGES / COMMENT，可带行级评论 |
| `github_request_reviewers` | 请求评审人 |

### releases（5）

| 工具 | 用途 |
| --- | --- |
| `github_list_releases` | 列出 Release |
| `github_get_latest_release` | 最新正式 Release |
| `github_create_release` | 创建 Release 并打 tag（tag 不存在时会按 `target_commitish` 创建） |
| `github_update_release` | 改标题、说明、草稿/预发布状态、tag |
| `github_list_tags` | 列出 tag |

### actions（5）

| 工具 | 用途 |
| --- | --- |
| `github_list_workflows` | 列出工作流 |
| `github_list_workflow_runs` | 列出运行记录，用来确认 CI 是否通过 |
| `github_get_workflow_run` | 某次运行的详情，附带 job 列表与每一步结果 |
| `github_rerun_workflow_run` | 重跑某次工作流 |
| `github_cancel_workflow_run` | 取消正在运行的工作流 |

### search（3）

| 工具 | 用途 |
| --- | --- |
| `github_search_repositories` | 搜仓库，支持 GitHub 搜索语法，如 `mcp server language:python stars:>100` |
| `github_search_code` | 搜代码（必须带 token，建议用 `repo:owner/name` 限定） |
| `github_search_issues` | 搜 Issue / PR，如 `repo:owner/name is:issue is:open label:bug` |

> 每个工具都带 MCP 标准注解 `readOnlyHint` / `destructiveHint`，客户端可以据此画确认弹窗或直接隐藏写操作。

### 一次典型的"发布 + 维护"流程

1. `github_get_me` 确认身份 → `github_create_repo` 建仓库（或 `github_get_repo` 确认已有仓库）
2. `github_push_files` 一次性提交整个项目
3. `github_create_branch` + `github_push_files` 在分支上改 → `github_create_pull_request` → `github_create_pr_review` / `github_merge_pull_request`
4. `github_list_workflow_runs` 看 CI 结果，失败就 `github_get_workflow_run` 看 job 日志
5. `github_create_release` 发版，`github_list_issues` / `github_list_pull_requests` 日常维护

---

## 内置提示词（4 个）

MCP 的 `prompts` 能力也实现了，客户端把它当成"模板"直接调用：

| 提示词 | 参数 | 作用 |
| --- | --- | --- |
| `publish_project` | `project_name`、`description`、`visibility` | 引导智能体把当前项目完整发布成一个 GitHub 仓库：建仓库 → 批量推文件 → 补齐 README / .gitignore / LICENSE |
| `triage_issues` | `repo`、`label_focus` | 拉取 Issue 列表并归类、打标签、给出处理建议 |
| `review_pull_request` | `repo`、`pull_number` | 读 PR 的 diff，按规范逐条评审并提交评审结论 |
| `release_new_version` | `repo`、`version` | 汇总上次发布以来的提交，生成更新说明并创建 Release |
---

## 安全与限制

### 安全设计

- **令牌只从环境变量读取**，不写进任何文件、不写日志、不出现在错误信息里。
- **只读模式**：`--read-only` 会直接不暴露所有写工具，智能体连调用入口都没有。
- **仓库白名单**：`GITHUB_MCP_ALLOWED_REPOS="me/my-repo,my-org/*"`，名单之外的仓库一律拒绝，即使 token 有权限。想让智能体只维护某几个仓库时一定要设。
- **危险操作二次确认**：`github_delete_repo`、`github_delete_branch`、`github_delete_file`、`github_delete_comment` 必须显式传 `confirm: true`，少传这一个字段就拒绝执行。
- **HTTP 访问控制**：Bearer token（`GITHUB_MCP_HTTP_TOKEN`）+ Origin 白名单（`GITHUB_MCP_HTTP_ALLOWED_ORIGINS`），默认只监听本机 `127.0.0.1`。
- **请求体上限 20MB**，防超大 payload 打爆内存。
- **默认最小权限**：建议令牌按需开权限，不用时用只读模式启动。
- 所有报错都是中文并附带原因和下一步建议，参数错误不会静默吞掉。

### 已知限制

- **单进程 = 单个 GitHub 身份**，令牌是进程级配置，不区分调用方。
- **不做多用户 OAuth**。要多人共用，就每个身份跑一个实例（用 `--http` 更好），不要把一个令牌开放给所有人。
- **不支持 Release 二进制附件上传**（GitHub 需要额外的 uploads 主机，本实现只做 release 元信息）。
- **不支持 Actions 日志 / 构建产物下载**：能看运行状态和 job 步骤，日志请去网页或 `gh run view`。
- **不代理 `git clone` / `git push`**：本服务器走 REST API，二进制文件、大仓库请用 git 客户端。
- **无状态 HTTP**，不提供 SSE 服务端推送，也没有服务端会话（每次 POST 自带上下文）。
- **分页要手动传** `per_page` / `page`，不会自动翻完全部结果。
- 不提供 GraphQL 入口；写操作只覆盖上表的 50 个工具。
- **GitHub 的 Issue / PR 列表有秒级延迟**：刚关闭或刚建的 Issue，马上去列可能查不到（GitHub 侧索引延迟，不是本工具丢数据），等几秒再查即可；`scripts/verify-live.mjs` 已做轮询。

---

## 测试

自带 67 项断言的无网络测试，**不需要真实 token、不访问 GitHub**：

```powershell
node tests/run.mjs             # 跑全部
node tests/run.mjs --verbose   # 打印每项明细
```

测试内容：

- 真实子进程启动服务器，按 MCP 协议走 `initialize` / 版本协商 / `ping` / `logging/setLevel` / `tools/list` / `prompts/list` / `prompts/get` / `tools/call`；
- 内置一个内存 mock GitHub（`tests/mock-github.mjs`），完整模拟了仓库、文件、分支、Git Data API、Issue、PR、评审、Release、Actions、搜索等接口；
- 覆盖 50 个工具的正常路径、`github_push_files` 的批量发布 / 删除文件 / 新建分支 / 空仓库首次提交、PR 合并后的文件校验；
- 覆盖错误路径（404、缺参数、未知工具）、只读模式、`--toolsets` / `--tools` 过滤、仓库白名单、Streamable HTTP 的鉴权 / Origin 校验 / 非法 JSON / 405 / 204。

最近一次结果：**通过 67 项，失败 0 项**。

### 真机验收（需要真实令牌）

上面的测试用的是模拟 GitHub，**不碰真实账号**。想确认"真的能建仓库、能推代码、能开 PR、能发 Release"，用自带的一键验收脚本：

```powershell
cd F:\你的目录\universal-github-mcp
$env:GITHUB_TOKEN = "ghp_你的令牌"
node --use-system-ca scripts\verify-live.mjs     # Windows 上建议加 --use-system-ca（见「故障排查」证书一条）

# 想保留测试仓库自己上去看：
node --use-system-ca scripts\verify-live.mjs --keep
```

Windows 也可以直接双击 `scripts\verify-live.cmd`（它已经带好了 `--use-system-ca`；需要你先在同一个窗口里设好 `GITHUB_TOKEN`，否则会提示怎么设）。

它会作为一个真实 MCP 客户端，通过 stdio 启动服务器，然后完整跑一遍：

1. `github_get_me` / `github_get_rate_limit` —— 确认令牌有效并打印你的 scopes
2. 建一个**私有**临时仓库 `universal-github-mcp-verify-<随机串>`
3. `github_push_files` 一次性写入 4 个文件（含中文路径、可执行脚本），并断言"只多出 1 个 commit"
4. 再推一次：改一个文件 + 删一个文件，验证删除后确实读不到
5. 建分支 → 分支上提交 → `github_compare`
6. 开 PR → 看 PR 文件 → 提交评审 → squash 合并 → 确认主干拿到了新文件
7. 标签 → Issue → 评论 → 关 Issue（顺带验证"删评论不传 confirm 会被拒"）
8. 发 Release → 查 tag → 查 latest release
9. 删分支
10. 最后**自动删除这个测试仓库**（`--keep` 可保留，方便你自己上去看）

全程 32 项断言，正常应输出"通过 32 项，失败 0 项"。用到的权限：`repo`（classic）或 fine-grained 的 Contents / Issues / Pull requests / Administration / Metadata 写权限。

> 最后一步“清场删仓库”要额外权限：经典 token 得勾 `delete_repo`（只有 `repo` 不够），fine-grained 得给该仓库 Administration 的 Read and write。没有这两样，`github_delete_repo` 会返回 403，其余 31 项照样通过，脚本会打印手动删除链接。

脚本本身已经对着 mock GitHub 验证过一遍（32 项全过），所以它跑失败就基本是令牌权限或网络问题，脚本会直接告诉你缺什么。

---

## 故障排查

| 现象 | 原因与解决 |
| --- | --- |
| `403 Resource not accessible by integration` / 权限不足 | token 缺 scope。classic token 要勾 `repo`、`workflow`；fine-grained token 要在页面里逐个打开对应权限，并确认 `Metadata` 已开。 |
| 删仓库报 `403 Must have admin rights to Repository.` | 删仓库要单独授权：经典 token 勾选 `delete_repo`（只有 `repo` 不够），fine-grained token 给该仓库 Administration 的 Read and write。两样都没有时，只能打开 `https://github.com/<owner>/<repo>/settings` 页面底部手动删除。 |
| 组织仓库提示 SAML SSO | 组织启用了 SSO，去 Settings → Tokens 里对该 token 点 **Authorize** 授权。 |
| `403 API rate limit exceeded` | 没设 token 时匿名只有 60 次/小时，搜索接口只有 10 次/分钟。设置 `GITHUB_TOKEN` 后提到 5000 次/小时。用 `github_get_rate_limit` 看剩余额度。 |
| `409 Git Repository is empty` | 空仓库没有默认分支。用 `github_create_repo`（默认 `auto_init=true`）建仓库，或直接用 `github_push_files`——它已处理空仓库的首次提交。 |
| 配置文件里路径报错 / 找不到 `server.mjs` | 用**绝对路径**、正斜杠 `/`（或双反斜杠 `\\`），带中文和空格也照写在一个字符串里；`command` 找不到 node 时改成 node 的绝对路径。 |
| 改了配置没生效 | 客户端只在启动时读一次 MCP 配置，**完全退出后重启**。 |
| HTTP 返回 `401` | 请求头没带 `Authorization: Bearer <GITHUB_MCP_HTTP_TOKEN>`，或两者不一致。 |
| HTTP 返回 `403 origin_not_allowed` | 浏览器发来的 `Origin` 不在 `GITHUB_MCP_HTTP_ALLOWED_ORIGINS` 里；开发期可临时设成 `*`，生产请写明确域名。 |
| HTTP 返回 `405 method_not_allowed` | 对 `/mcp` 用了 GET——本服务器不提供 SSE 流，请用 POST。（DELETE `/mcp` 是合法会话关闭，返回 200。） |
| 请求体过大 | 超过 20MB 会被拒绝；大项目请用 `git push` 而不是逐个文件走 API。 |
| 报 `fetch failed` / `unable to verify the first certificate` | 所在网络做了 HTTPS 拦截（公司、校园网、部分代理）。报错里现在会带出根因与对应的处理建议，三种解法任选：① `node --use-system-ca server.mjs`（Node 22+，最省事）；② `NODE_EXTRA_CA_CERTS=公司根证书.pem`；③ 设 `HTTPS_PROXY`。客户端配置里可以写成 `"args": ["--use-system-ca", ".../server.mjs"]` 或 `"env": {"NODE_OPTIONS": "--use-system-ca"}`。 |
| 向导第 2 步报 `基础连接已经关闭: 接收时发生错误` / `安全包中没有可用的凭证` | 这是 Windows 自带 HTTPS（schannel）在证书拦截网络下的毛病，`Invoke-WebRequest`、`curl.exe`、`git` 都可能中招，**与令牌无关**。向导已改用 node 自己的 `fetch` + `--use-system-ca` 验证，一般不会遇到；真不通就加 `-SkipVerify` 先写配置。想单独验一个令牌：先设 `$env:GH_VERIFY_TOKEN="ghp_..."`，再跑 `node --use-system-ca scripts\verify-token.mjs`。 |
| 不确定配置对不对 | 跑 `node server.mjs --check`，它会打印解析出的配置、是否只读、启用了哪些工具后退出。 |

排查问题时加 `--log-level debug`，服务器会把每一步请求和响应摘要打到 stderr（**不会**打印令牌）。

---

## 调研与设计

按工作约定，开工前做了相似项目调研，这里有取舍记录，完整内容见 [docs/design.md](docs/design.md)。

### 参考的项目

| 项目 | 许可证 | 借鉴了什么 |
| --- | --- | --- |
| [github/github-mcp-server](https://github.com/github/github-mcp-server)（官方，Go） | MIT | 工具集（toolset）划分与 `--toolsets` / `--tools` 过滤思路；`--read-only` 模式；`annotations.readOnlyHint` / `destructiveHint` 的用法；环境变量命名（`GITHUB_PERSONAL_ACCESS_TOKEN`）；输出过大时裁剪而非整段返回 |
| [gitee.com/mirrors/github-mcp-server](https://gitee.com/mirrors/github-mcp-server) | MIT | 国内镜像，用于核对官方实现与文档的一致性 |
| [gitee.com/mirrors_github/github-mcp-server](https://gitee.com/mirrors_github/github-mcp-server) | MIT | 同上，交叉比对版本差异 |
| [gitee.com/repomesh/github-mcp-server](https://gitee.com/repomesh/github-mcp-server) | 见仓库 | 中文社区对工具分组的整理方式，用于核对"哪些工具是刚需" |
| [MCP 规范：Transports](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports) | 规范文档 | stdio 与 Streamable HTTP 两种传输、`Mcp-Session-Id`、无状态服务端的处理方式 |
| [MCP 规范：Tools](https://modelcontextprotocol.io/specification/2025-06-18/server/tools) | 规范文档 | `tools/list` / `tools/call` 结构、`annotations`、错误结果的返回约定 |

### 别人踩过的坑（我们已在设计里规避）

- **批量发布不能走 Contents API**：Contents API 一次只能一个文件、内容还要 base64，1MB 以上就失败。正确做法是 Git Data API（create blob → tree → commit → ref），这也是我们 `github_push_files` 的实现方式。
- **空仓库直接提交会 409**：没有默认分支时 refs 不存在，所以要支持"首次提交时自动建分支"。`github_create_repo` 默认 `auto_init=true` 也是同一个原因。
- **不能用 `git/refs` 的 PUT 直接覆盖**：必须先 `PATCH`，且要带非强制标志，否则可能误覆盖别人的提交。
- **路径、分支名里有 `/` 或中文必须 URL 编码**，否则拼出来的 URL 会 404。
- **默认分支删不掉**，GitHub 会返回 422。
- **token scope 与 SSO** 是最高频的报错来源，所以 README 里专门写了 scopes / SAML 的排查。
- **限速**：匿名 60 次/小时、搜索 10 次/分钟，官方客户端不提示用户就经常被卡，我们把它做成 `github_get_rate_limit` 工具并在错误里说明。
- **MCP 客户端只在启动时读配置**，改完必须重启——这也是排障 Top 1。
- **Windows 证书链**问题：企业网络下 Node 不认系统证书，文档里给了 `--use-system-ca`。

### 不采用的做法

- **不复用官方实现代码**（虽然同为 MIT），只借鉴接口划分与经验，代码全部自己写，避免版本和许可证牵连。
- **不做 Go + Docker 的托管多租户版**：那是给云端服务用的，本项目的目标是"任何一个智能体拉起来就能用"。
- **不接 GraphQL**：REST 已经覆盖 50 个刚需工具，加上 GraphQL 会让错误处理、裁剪和测试复杂度成倍上升。
- **不支持 Release 二进制附件、Actions 日志下载、git 代理**：这些交给 git 客户端或官方 CLI 更合适，硬塞进 MCP 只会变成半成品。
- **不引第三方依赖**：零依赖意味着不会因为供应链、Node 版本或 npm 镜像出问题而跑不起来。

### 自己的设计

- **零依赖 Node ESM**（Node ≥ 18），单文件入口 `server.mjs` + `lib/` 两个模块，下载即用。
- **50 个工具 / 7 个工具集 / 4 个提示词**，覆盖"建仓库 → 推代码 → 开 PR → 评审合并 → 看 CI → 发 Release → 维护 Issue"整条链路。
- **`github_push_files` 作为发布核心**：一次原子提交搞定多文件与删除，支持新建分支和空仓库。
- **同时支持 stdio 与无状态 Streamable HTTP**，HTTP 带 Bearer 鉴权与 Origin 校验。
- **多层安全阀**：只读模式、工具/工具集过滤、仓库白名单、危险操作 `confirm`、20MB 请求体上限。
- **可验证**：内置 mock GitHub + 真实子进程协议测试，67 项断言不联网、不需要真 token 即可复现。