# 配置示例说明

本目录是给不同 MCP 客户端"复制粘贴"用的示例配置。两个文件都是**合法 JSON**（不含注释），
所以可以直接复制到客户端的 MCP 配置文件里，不需要再删注释。

> Windows 上懒得手工改 JSON：直接跑仓库根目录的 `scripts\setup.cmd`（或 `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\setup.ps1`）。
> 它会隐藏输入令牌、自动找到本机的 Codex / Claude Code / Cursor 等客户端并按本目录的配置格式写进去，改之前先备份。详见主 README 的「一键接入向导」。

## 1. `generic-mcp-servers.example.json`（推荐，stdio 方式）

适用于几乎所有支持 `mcpServers` 配置格式的客户端，例如：

- Claude Desktop（macOS / Windows）
- Claude Code（`claude mcp add` 或项目内 `.mcp.json`）
- Cursor（`.cursor/mcp.json` 或设置里的 MCP 面板）
- Windsurf、Cline、Roo Code、Continue
- Cherry Studio、Chatbox、Dify 等支持 MCP 的桌面客户端
- WorkBuddy（`~/.workbuddy/mcp.json`，条目里要带 `"type": "stdio"`）
- DeepSeek Harness（`~/.dsh/profiles/desktop/cordis.patch.yml`，YAML 的 `- insert:` 列表；建议直接用向导写入）

用法：

1. 复制文件内容到客户端的 MCP 配置文件中（或把路径加入已有的 `mcpServers` 对象）。
2. 把 `args` 里的 `server.mjs` 绝对路径改成你电脑上的真实路径：
   - Windows 用正斜杠 `C:/你的目录/universal-github-mcp/server.mjs`，或转义反斜杠 `F:\\...\\server.mjs`；
   - 路径里有空格、中文没关系，只要整段是 JSON 字符串即可；
   - 不建议写相对路径，客户端的工作目录不一定是本目录。
3. 把 `GITHUB_TOKEN` 换成你的 GitHub 个人访问令牌（见 README 的"创建令牌"一节）。
4. 把 `GITHUB_DEFAULT_OWNER` 换成你的 GitHub 用户名或组织名（可留空，留空时默认取 token 对应的登录名）。
5. 保存后**重启客户端**（大多数客户端只在启动时读取 MCP 配置）。

验证是否接通：在对话框里让智能体调用 `github_get_me`，能返回你的登录名和 scopes 就说明成功。

## 2. `http.example.json`（Streamable HTTP 方式）

先在本机启动服务：

```bash
node server.mjs --http 3333
```

再让客户端连接 `http://127.0.0.1:3333/mcp`。客户端支持自定义请求头时，加上
`Authorization: Bearer <GITHUB_MCP_HTTP_TOKEN>`。

注意：

- 不带 `--host` 时只监听 `127.0.0.1`，只有本机可以访问。
- 要对外暴露必须设 `--host 0.0.0.0` 并且**一定要**设置 `GITHUB_MCP_HTTP_TOKEN`，
  前面最好再加一层 HTTPS 反向代理（Nginx / Caddy / Cloudflare Tunnel）。
- 不支持远程 HTTP 的客户端，用 stdio 方式即可，效果完全一样。

## 3. 常用可选设置

在 `env` 里按需追加（不要加只有自己认识的字段）：

| 键 | 作用 |
| --- | --- |
| `GITHUB_MCP_READ_ONLY` | 设为 `1` 时等价于 `--read-only`，只暴露只读工具 |
| `GITHUB_MCP_ALLOWED_REPOS` | 仓库白名单，如 `me/my-repo,my-org/*` |
| `GITHUB_MCP_TOOLSETS` | 只启用某些工具集，如 `repos,issues,prs` |
| `GITHUB_MCP_TOOLS` | 只启用某些工具，如 `github_get_repo,github_push_files` |
| `GITHUB_API_URL` | GitHub Enterprise 的 API 地址，如 `https://ghe.example.com/api/v3` |
| `GITHUB_MCP_LOG_LEVEL` | `debug` / `info` / `warn` / `error` |

也支持在 `args` 里写命令行选项，例如 `[".../server.mjs", "--read-only", "--toolsets", "repos,issues"]`。
## 4. 如果连不上 GitHub：证书 / 代理

公司或校园网做了 HTTPS 拦截（TLS 中间人）时，Node 会报：

```
无法连接 GitHub API（api.github.com）：fetch failed / unable to verify the first certificate
```

三种解法，任选其一（推荐 A）：

- **A. 让 Node 用系统根证书**（Node 22+）：在 `args` 最前面加 `--use-system-ca`

  ```json
  "args": ["--use-system-ca", "F:/你的目录/universal-github-mcp/server.mjs"]
  ```

  或在 `env` 里加 `"NODE_OPTIONS": "--use-system-ca"`。

- **B. 指定根证书文件**：`"env": { "NODE_EXTRA_CA_CERTS": "C:/certs/company-root.pem" }`

- **C. 走代理**：`"env": { "HTTPS_PROXY": "http://proxy.corp:8080" }`

改完同样要重启客户端。用 `node server.mjs --check` 能看到当前解析到的配置。