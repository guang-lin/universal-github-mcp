# 设计说明与调研结论

本文记录 `universal-github-mcp` 的调研过程、借鉴来源、踩过的坑和不采用的做法，方便后续维护者理解"为什么这样写"。

## 1. 需求

- 各个支持 MCP 的智能体（Claude Desktop / Cursor / Windsurf / Cline / Cherry Studio …）都能接入；
- 连接 GitHub，**不只是读**，还要能**发布**（建仓库、提交多文件）和**维护**（Issue、PR、Review、Release、Actions、搜索）。

## 2. 调研的参考项目

| 项目 | 链接 | 许可 | 观察结论 |
| --- | --- | --- | --- |
| GitHub 官方 MCP Server | https://github.com/github/github-mcp-server | MIT | 事实标准。Go 实现 + Docker 镜像，提供 stdio 与"远程托管"两种形态；用 toolset 分组、`--read-only` 只读模式、`--tools` 精细开关；工具输出做了裁剪，避免把整段 JSON 塞给模型 |
| GitHub 官方 MCP Server（Gitee 镜像） | https://gitee.com/mirrors/github-mcp-server | MIT | 国内访问 GitHub 慢时的参考副本，内容与上游一致 |
| GitHub 官方 MCP Server（Gitee 其他镜像） | https://gitee.com/mirrors_github/github-mcp-server 、https://gitee.com/repomesh/github-mcp-server | MIT | 用于交叉确认 README 的网络抓包版（`--toolsets`、`--read-only`、`GITHUB_PERSONAL_ACCESS_TOKEN` 等参数名），活跃度不如上游，不看代码 |
| MCP 传输规范 | https://modelcontextprotocol.io/specification/2025-06-18/basic/transports | 规范文档 | stdio 是"一行一个 JSON-RPC 消息"；Streamable HTTP 用 `POST /mcp` 收发消息、`GET` 开 SSE 流、`DELETE` 结束会话，服务端需校验 `Origin` 防 DNS rebinding |
| MCP 生命周期与工具规范 | https://modelcontextprotocol.io/specification/2025-06-18/server/tools | 规范文档 | `initialize` 必须协商 `protocolVersion`；`tools/list` / `tools/call` 结构；`annotations.readOnlyHint` / `destructiveHint` 供客户端做安全提示 |

调研时间：2026-12。以上项目与规范都只看"思路、参数命名、坑"，**没有复制任何代码**。

### 借鉴了什么

1. **工具集（toolsets）分组 + `--toolsets/--tools` 过滤**。官方把所有工具按领域分组并按需启停，我们沿用同样的分层（account / repos / issues / prs / releases / actions / search），让用户能"只给智能体它该用的工具"。
2. **`--read-only` 只读模式**。官方默认就有一个只读开关，用来把"会写仓库"的能力整体关掉。我们的实现是：只读模式直接从 `tools/list` 里剔除写工具，而不是调用时才报错——这样模型压根看不到写工具，不会去尝试。
3. **工具注解（annotations）**。每个工具都带 `readOnlyHint` / `destructiveHint`，客户端可以据此加确认弹窗。
4. **输出裁剪**。官方对返回内容做截断。我们把 issue body 截到 4000 字符、diff patch 截到 1500 字符、评论截到 1000 字符，避免一次调用把上下文撑爆。
5. **环境变量命名**沿用生态习惯：`GITHUB_TOKEN` 为主，兼认 `GITHUB_PERSONAL_ACCESS_TOKEN` / `GH_TOKEN`。

### 别人已经踩过的坑（在设计里已规避）

- **token 权限与 SSO**：官方 issue 里大量"403 Resource not accessible by personal access token"，一半是缺 `repo` / `workflow` scope，一半是组织开启了 SAML SSO 但 token 没授权。所以我们的错误提示里会直接把 GitHub 的 message 原文回显，并在 README「故障排查」里写清楚。
- **速率限制**：匿名 60 次/小时，带 token 5000 次/小时；search API 单独限额（30 次/分钟）。我们在 `github_get_me` / `github_get_rate_limit` 里直接暴露剩余额度。
- **空仓库没有默认分支**：`GET /repos/{o}/{r}/git/ref/heads/main` 会 409 "Git Repository is empty."。我们让 `github_push_files` 专门处理这种情况：空仓库时自动建分支、`parent_sha: null`、返回 `empty_repo: true`。
- **Contents API 的 1MB / 一次一个文件限制**：批量发布必须用 Git Data API（blob → tree → commit → 更新 ref）。我们的 `github_push_files` 就是这条路径，一次调用只产生一个 commit。
- **路径里的 `/` 与空格需要 URL 编码**：分支名 `feature/demo`、文件路径 `src/index.js` 都要 `encodeURIComponent`，且 ref 只能用 `refs/heads/` 前缀创建。
- **删除默认分支会被拒**：GitHub 返回 422 "Cannot delete the default branch"，我们在 mock 和测试里都覆盖了这条。
- **MCP 客户端配置是静态读取的**：改完配置必须重启客户端；路径写成相对路径经常失败。所以示例配置用绝对路径。
- **Windows 上的 Node 证书问题**：公司代理环境下 `fetch` 可能报证书错误，README 里给了 `node --use-system-ca` 的用法。

### 哪些做法不适合我们

- **官方那种 Go + Docker + 多租户远程托管**：它把不同用户的 GitHub 身份放在一个服务里做 OAuth 代理，需要数据库、会话、加固、审计，个人/小团队用起来太重。我们不采用：**一个服务器进程 = 一个 GitHub 身份**，配置一个 `GITHUB_TOKEN` 即可。
- **GraphQL API**：官方部分工具走 GraphQL（更省调用次数），但调试和 mock 成本更高。我们统一用 REST，行为更好预测。
- **上传 Release 附件（assets）、下载 Actions 日志、git clone/push 代理**：需要额外传输通道或对象存储，超出"MCP 工具"的边界，明确不做（README 的「限制」里列出）。
- **直接复制官方源码**：虽然同为 MIT，但语言不同、模型不同，照搬只会带来维护负担。我们只要它的接口设计经验。

## 3. 我们的设计

### 总体结构

```
server.mjs            MCP 协议层：stdio + Streamable HTTP、协议握手、参数校验、错误包装、CLI/环境变量
lib/github-client.mjs 极小 GitHub REST 客户端（fetch + 限速信息采集 + 中文错误翻译）
lib/tools.mjs         50 个工具 + 4 个提示词的注册表（含 inputSchema、handler、annotations）
tests/mock-github.mjs 内存版 GitHub REST 模拟服务（约 50KB，覆盖本项目用到的全部端点）
tests/run.mjs         端到端自测：真实子进程 + 真实 JSON-RPC 协议
configs/              各客户端的复制粘贴用配置
```

- **零依赖**：只用 Node.js 内置模块（`node:http`、`fetch`、`node:child_process` 等），`node_modules` 为空，离线可跑。
- **Node >= 18**（推荐 20+，因为依赖内置 `fetch`）。
- **传输**：默认 stdio（本地客户端首选）；`--http <port>` 切到 Streamable HTTP。
- **状态**：无状态。每个请求独立处理，不发 `Mcp-Session-Id`，也不维护会话表——这让 HTTP 模式可以被多个客户端共享，也让重试变得安全（工具本身幂等性另说）。

### 工具分层

| toolset | 数量 | 内容 |
| --- | --- | --- |
| account | 3 | 身份、限速、仓库列表 |
| repos | 15 | 仓库 CRUD、分支、文件读写、`github_push_files` 批量发布、提交历史、比较 |
| issues | 11 | Issue 与评论、标签、里程碑 |
| prs | 8 | PR CRUD、合并、变更文件、评审、评审人 |
| releases | 5 | Release 与 tag |
| actions | 5 | 工作流与运行记录、重跑、取消 |
| search | 3 | 仓库 / 代码 / Issue 搜索 |

### 发布（publish）的核心：`github_push_files`

一次调用完成"写多个文件 + 删若干文件 + 一个 commit + 更新分支指针"：

1. `GET /git/ref/heads/{branch}` 拿当前提交（分支不存在则从 `from`（默认默认分支）创建；空仓库则跳过）；
2. 逐个 `POST /git/blobs`（支持文本 / base64）；
3. `POST /git/trees` 带上 `base_tree`，一次写入全部文件，`sha: null` 表示删除；
4. `POST /git/commits`；
5. `PATCH /git/refs/heads/{branch}` 移动分支指针。

返回值含 `commit_sha`、`commit_url`、`parent_sha`、`files_count`、`deleted_count`，让模型能直接把链接给用户。

### 安全设计

1. **只读模式**（`--read-only` / `GITHUB_MCP_READ_ONLY=1`）：写工具不出现在 `tools/list` 里。
2. **危险操作二次确认**：`github_delete_repo`、`github_delete_branch`、`github_delete_file`、`github_delete_comment` 必须显式传 `confirm: true`，否则直接拒绝（不会发出任何 API 请求）。
3. **仓库白名单**（`GITHUB_MCP_ALLOWED_REPOS=me/repo,my-org/*`）：不在名单内的仓库一律拒绝，连读取都不行。
4. **HTTP 访问令牌**（`GITHUB_MCP_HTTP_TOKEN`）：HTTP 模式要求 `Authorization: Bearer <值>`；默认只监听 `127.0.0.1`。
5. **Origin 校验**：非 localhost 的浏览器 `Origin` 默认拒绝（防 DNS rebinding），可用 `GITHUB_MCP_HTTP_ALLOWED_ORIGINS` 放行。
6. **请求体上限**：20MB，超出直接断开。
7. **令牌只从环境变量读**：不落盘、不写日志（日志里也不打印 token）。
8. **错误信息不吞细节**：把 GitHub 原始 message 回显出来（含 422 的 `errors` 摘要），方便定位是权限还是参数问题。

### 测试策略

`tests/mock-github.mjs` 用 `node:http` 起一个内存 GitHub，`tests/run.mjs` 用 `child_process` 启动真实的 `server.mjs`，
通过真实的 stdio 逐行 JSON-RPC 驱动 67 个断言（含 HTTP 模式、只读模式、白名单、工具集过滤、错误路径）。
好处：不联网、不需要真 token、CI 里可跑、而且测到的是真实的协议层而不是内部函数。

之所以自己写 mock 而不是打真实 GitHub：真实 API 会消耗配额、会产生脏数据、不适合每次提交都跑。

## 4. 已知限制与后续计划

现在不支持：

- 多用户 OAuth / 多人共用一份部署（一个进程一个身份）；
- Release 资产（二进制附件）上传、下载；
- Actions 日志与产物下载；
- git 协议代理（clone / push 仍然走 git 命令行）；
- 分页自动翻页（`per_page` / `page` 手动控制，返回体里给总量）；
- 资源（resources）与通知推送（`resources` 能力目前为空）。

可能的后续方向：

1. HTTP 模式加上可选的有状态会话（`Mcp-Session-Id`）与 SSE 进度通知；
2. 增加 `github_upload_release_asset`（走 uploads.github.com）；
3. 支持 `GITHUB_APP_ID` + 私钥的 GitHub App 身份（更适合组织）；
4. 把工具集拆成更细的权限档（例如只允许提 PR 不允许合并）。