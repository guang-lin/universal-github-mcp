#!/usr/bin/env node
/**
 * universal-github-mcp —— 通用 GitHub MCP 服务器
 *
 * 传输方式：
 *   - stdio（默认）：给 Claude Desktop / Cursor / Cline / Codex / Cherry Studio 等本地客户端用
 *   - Streamable HTTP（--http [端口]）：给需要远程 URL 接入的智能体用
 *
 * 零依赖：只需要 Node.js 18+（建议 20+）。
 */

import http from 'node:http';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { GitHubClient, GitHubError } from './lib/github-client.mjs';
import { TOOLS, PROMPTS, buildContext } from './lib/tools.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let pkg = { name: 'universal-github-mcp', version: '1.0.0' };
try {
  pkg = JSON.parse(readFileSync(path.join(HERE, 'package.json'), 'utf8'));
} catch {
  /* 打包时没有 package.json 也能跑 */
}

const SERVER_NAME = pkg.name || 'universal-github-mcp';
const VERSION = pkg.version || '1.0.0';
const PROTOCOL_VERSIONS = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const FALLBACK_PROTOCOL = '2025-06-18';
const MAX_BODY_BYTES = 20 * 1024 * 1024;

const INSTRUCTIONS = [
  '这是 universal-github-mcp：通过 GitHub REST API 读写仓库、Issue、PR、Release 与 Actions。',
  '使用建议：',
  '1. 先调用 github_get_me 确认登录身份和 token 权限；不确定仓库状态时先 github_get_repo / github_list_contents。',
  '2. 发布项目：github_create_repo → github_push_files（一次提交多个文件，只产生一个 commit）→ github_get_repo 验证。',
  '3. 日常维护：github_list_issues / github_get_issue / github_add_issue_comment / github_update_issue；PR 用 github_list_pull_requests / github_get_pull_request / github_create_pr_review / github_merge_pull_request。',
  '4. 发版：github_create_release（会自动打 tag）。',
  '5. 删除仓库、分支、文件、评论必须显式传 confirm=true。',
  '6. owner 参数可省略：默认取 GITHUB_DEFAULT_OWNER，否则取 token 对应的登录名。',
].join('\n');

// ---------- 日志（只写 stderr，绝不能污染 stdout 上的 JSON-RPC 流） ----------

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

function makeLogger(level) {
  const threshold = LEVELS[String(level || 'info').toLowerCase()] ?? 20;
  return (lvl, ...args) => {
    if ((LEVELS[lvl] ?? 20) < threshold) return;
    const text = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
    process.stderr.write(`[universal-github-mcp][${lvl}] ${text}\n`);
  };
}

// ---------- 命令行参数 ----------

function parseArgs(argv) {
  const cli = { help: false, version: false, check: false, httpPort: null, host: null, readOnly: undefined, toolsets: null, tools: null, logLevel: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    const takeValue = () => {
      if (next === undefined || next.startsWith('--')) throw new Error(`选项 ${arg} 需要一个参数值`);
      i += 1;
      return next;
    };
    switch (arg) {
      case '-h':
      case '--help':
        cli.help = true;
        break;
      case '-V':
      case '--version':
        cli.version = true;
        break;
      case '--check':
        cli.check = true;
        break;
      case '--read-only':
        cli.readOnly = true;
        break;
      case '--http': {
        if (next !== undefined && !next.startsWith('--')) {
          i += 1;
          const n = Number(next);
          if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error(`--http 的端口号无效: ${next}`);
          cli.httpPort = n;
        } else {
          cli.httpPort = 3333;
        }
        break;
      }
      case '--host':
        cli.host = takeValue();
        break;
      case '--toolsets':
        cli.toolsets = takeValue().split(',').map((s) => s.trim()).filter(Boolean);
        break;
      case '--tools':
        cli.tools = takeValue().split(',').map((s) => s.trim()).filter(Boolean);
        break;
      case '--log-level':
        cli.logLevel = takeValue();
        break;
      default:
        throw new Error(`未知参数: ${arg}（用 --help 查看用法）`);
    }
  }
  return cli;
}

function printHelp() {
  const lines = [
    `${SERVER_NAME} ${VERSION} —— 通用 GitHub MCP 服务器（零依赖，Node.js 18+）`,
    '',
    '用法:',
    '  node server.mjs [选项]',
    '',
    '选项:',
    '  --http [端口]        以 Streamable HTTP 方式启动（默认端口 3333），端点形如 http://127.0.0.1:3333/mcp',
    '  --host <地址>        HTTP 监听地址，默认 127.0.0.1（仅本机）。部署到服务器时用 0.0.0.0，并务必设置 GITHUB_MCP_HTTP_TOKEN',
    '  --read-only          只读模式：只暴露只读工具，不会修改仓库',
    '  --toolsets <列表>    仅启用指定工具集，逗号分隔：account,repos,issues,prs,releases,actions,search（或 all）',
    '  --tools <列表>       仅启用指定工具名，逗号分隔，如 github_get_repo,github_list_issues',
    '  --log-level <级别>   debug | info | warn | error（默认 info，输出到 stderr）',
    '  --check              打印配置与已启用工具后退出（排查配置用）',
    '  -V, --version        显示版本',
    '  -h, --help           显示本帮助',
    '',
    '环境变量:',
    '  GITHUB_TOKEN                     GitHub 个人访问令牌（也认 GITHUB_PERSONAL_ACCESS_TOKEN / GH_TOKEN）',
    '  GITHUB_API_URL                   API 地址，默认 https://api.github.com；GitHub Enterprise 用 https://<host>/api/v3',
    '  GITHUB_DEFAULT_OWNER             省略 owner 参数时使用的默认账号/组织',
    '  GITHUB_MCP_READ_ONLY=1           等同 --read-only',
    '  GITHUB_MCP_TOOLSETS=repos,issues 等同 --toolsets',
    '  GITHUB_MCP_TOOLS=...             等同 --tools',
    '  GITHUB_MCP_ALLOWED_REPOS         仓库白名单，如 "me/my-repo,my-org/*"，不在名单内的仓库一律拒绝',
    '  GITHUB_MCP_HTTP_PORT             等同 --http 的端口',
    '  GITHUB_MCP_HTTP_HOST             HTTP 监听地址',
    '  GITHUB_MCP_HTTP_TOKEN            HTTP 模式的访问令牌：要求请求头 Authorization: Bearer <值>',
    '  GITHUB_MCP_HTTP_ALLOWED_ORIGINS  允许的浏览器 Origin（逗号分隔，* 表示不限制）',
    '  GITHUB_MCP_LOG_LEVEL             日志级别',
    '',
    '示例:',
    '  node server.mjs                                  # stdio 模式，给本地 MCP 客户端用',
    '  node server.mjs --read-only                      # 只读模式',
    '  node server.mjs --http 3333 --host 0.0.0.0      # 远程 HTTP 模式',
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

// ---------- 配置 ----------

function csv(value) {
  return String(value ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}

function truthy(value) {
  return ['1', 'true', 'yes', 'on'].includes(String(value ?? '').trim().toLowerCase());
}

function loadConfig(cli) {
  const env = process.env;
  const envToolsets = csv(env.GITHUB_MCP_TOOLSETS).length ? csv(env.GITHUB_MCP_TOOLSETS) : csv(env.GITHUB_TOOLSETS);
  const envPort = env.GITHUB_MCP_HTTP_PORT === undefined || env.GITHUB_MCP_HTTP_PORT === '' ? null : Number(env.GITHUB_MCP_HTTP_PORT);
  const httpPort = cli.httpPort ?? (Number.isInteger(envPort) && envPort >= 0 && envPort <= 65535 ? envPort : null);
  return {
    token: String(env.GITHUB_TOKEN || env.GITHUB_PERSONAL_ACCESS_TOKEN || env.GH_TOKEN || env.GITHUB_MCP_TOKEN || '').trim(),
    apiUrl: String(env.GITHUB_API_URL || env.GITHUB_MCP_API_URL || 'https://api.github.com').trim(),
    defaultOwner: String(env.GITHUB_DEFAULT_OWNER || '').trim() || null,
    readOnly: cli.readOnly ?? truthy(env.GITHUB_MCP_READ_ONLY ?? env.GITHUB_READ_ONLY),
    toolsets: cli.toolsets ?? (envToolsets.length ? envToolsets : null),
    tools: cli.tools ?? (csv(env.GITHUB_MCP_TOOLS).length ? csv(env.GITHUB_MCP_TOOLS) : null),
    allowedRepos: csv(env.GITHUB_MCP_ALLOWED_REPOS),
    logLevel: cli.logLevel ?? env.GITHUB_MCP_LOG_LEVEL ?? 'info',
    http: {
      port: httpPort,
      host: cli.host ?? env.GITHUB_MCP_HTTP_HOST ?? '127.0.0.1',
      token: String(env.GITHUB_MCP_HTTP_TOKEN || ''),
      allowedOrigins: csv(env.GITHUB_MCP_HTTP_ALLOWED_ORIGINS),
    },
  };
}

// ---------- 运行时 ----------

class RpcError extends Error {
  constructor(code, message, data) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

function typeMatches(value, type) {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'array':
      return Array.isArray(value);
    case 'object':
      return value !== null && typeof value === 'object' && !Array.isArray(value);
    case 'null':
      return value === null;
    default:
      return true;
  }
}

function validateArgs(tool, args) {
  const schema = tool.inputSchema || {};
  for (const key of schema.required || []) {
    if (args[key] === undefined || args[key] === null) {
      throw new RpcError(-32602, `缺少必填参数 "${key}"（工具 ${tool.name}）`);
    }
  }
  for (const [key, def] of Object.entries(schema.properties || {})) {
    const value = args[key];
    if (value === undefined || value === null) continue;
    const types = Array.isArray(def.type) ? def.type : def.type ? [def.type] : [];
    if (types.length && !types.some((t) => typeMatches(value, t))) {
      throw new RpcError(-32602, `参数 "${key}" 的类型应为 ${types.join(' | ')}，实际传入的是 ${Array.isArray(value) ? 'array' : typeof value}`);
    }
    if (def.enum && !def.enum.includes(value)) {
      throw new RpcError(-32602, `参数 "${key}" 只能是 ${def.enum.join(' / ')} 之一，实际传入 "${value}"`);
    }
  }
}

function toText(result) {
  if (typeof result === 'string') return result;
  const text = JSON.stringify(result ?? null, null, 2);
  return text.length > 200000 ? `${text.slice(0, 200000)}\n…（结果过长已截断）` : text;
}

function publicTool(tool) {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: {
      readOnlyHint: Boolean(tool.readOnly),
      destructiveHint: Boolean(tool.destructive),
      openWorldHint: true,
    },
  };
}

function buildRuntime(config, log) {
  const gh = new GitHubClient({ token: config.token, apiUrl: config.apiUrl, log });
  const ctx = buildContext({ gh, config, log });

  const hasToolsets = Array.isArray(config.toolsets) && config.toolsets.length > 0;
  const hasTools = Array.isArray(config.tools) && (config.tools || []).length > 0;

  const tools = TOOLS.filter((tool) => {
    let enabled;
    if (!hasToolsets && hasTools) {
      enabled = config.tools.includes(tool.name);
    } else {
      const byToolset = !hasToolsets || config.toolsets.includes('all') || config.toolsets.includes(tool.toolset);
      enabled = byToolset || (hasTools && config.tools.includes(tool.name));
    }
    if (config.readOnly && !tool.readOnly) enabled = false;
    return enabled;
  });

  const toolByName = new Map(tools.map((tool) => [tool.name, tool]));

  async function dispatch(message) {
    const { method, params } = message;
    switch (method) {
      case 'initialize': {
        const requested = params?.protocolVersion;
        const protocolVersion = PROTOCOL_VERSIONS.includes(requested) ? requested : FALLBACK_PROTOCOL;
        log('info', `initialize from ${params?.clientInfo?.name || 'unknown client'} version=${params?.clientInfo?.version || '?'} protocol=${protocolVersion}`);
        return {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
            prompts: { listChanged: false },
            resources: {},
          },
          serverInfo: { name: SERVER_NAME, version: VERSION },
          instructions: INSTRUCTIONS,
        };
      }
      case 'notifications/initialized':
      case 'notifications/cancelled':
        return undefined;
      case 'ping':
        return {};
      case 'logging/setLevel':
        return {};
      case 'tools/list':
        return { tools: tools.map(publicTool) };
      case 'tools/call': {
        const name = params?.name;
        const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
        const tool = toolByName.get(name);
        if (!tool) {
          const known = TOOLS.find((t) => t.name === name);
          if (known) {
            const why = config.readOnly && !known.readOnly ? '当前为只读模式' : '当前 --toolsets / --tools 配置已将其禁用';
            throw new RpcError(-32602, `工具 ${name} 不可用：${why}`);
          }
          throw new RpcError(-32602, `未知工具: ${name}`);
        }
        validateArgs(tool, args);
        const startedAt = Date.now();
        try {
          const result = await tool.handler(args, ctx);
          log('info', `tools/call ${name} ok (${Date.now() - startedAt}ms)`);
          return { content: [{ type: 'text', text: toText(result) }] };
        } catch (err) {
          const text = err instanceof GitHubError ? `❌ ${err.message}` : `❌ ${err?.message ?? String(err)}`;
          log('warn', `tools/call ${name} failed (${Date.now() - startedAt}ms): ${err?.message}`);
          return { content: [{ type: 'text', text }], isError: true };
        }
      }
      case 'prompts/list':
        return { prompts: PROMPTS.map((p) => ({ name: p.name, title: p.title, description: p.description, arguments: p.arguments })) };
      case 'prompts/get': {
        const prompt = PROMPTS.find((p) => p.name === params?.name);
        if (!prompt) throw new RpcError(-32602, `未知提示词: ${params?.name}`);
        return {
          description: prompt.description,
          messages: [{ role: 'user', content: { type: 'text', text: prompt.build(params?.arguments || {}) } }],
        };
      }
      case 'resources/list':
        return { resources: [] };
      case 'resources/templates/list':
        return { resourceTemplates: [] };
      case 'completion/complete':
        return { completion: { values: [], total: 0, hasMore: false } };
      default:
        throw new RpcError(-32601, `Method not found: ${method}`);
    }
  }

  async function handleIncoming(message) {
    if (!message || typeof message !== 'object') return [];
    if (Array.isArray(message)) {
      const results = [];
      for (const item of message) results.push(...(await handleIncoming(item)));
      return results;
    }
    if (typeof message.method !== 'string') return []; // 客户端发来的响应：本服务器不主动发请求，忽略
    const hasId = message.id !== undefined && message.id !== null;
    if (!hasId) {
      // 通知：执行但不回复
      try {
        await dispatch(message);
      } catch (err) {
        log('debug', `notification ${message.method} ignored: ${err?.message}`);
      }
      return [];
    }
    try {
      const result = await dispatch(message);
      return [{ jsonrpc: '2.0', id: message.id, result: result ?? {} }];
    } catch (err) {
      if (err instanceof RpcError) {
        return [{ jsonrpc: '2.0', id: message.id, error: { code: err.code, message: err.message, ...(err.data !== undefined ? { data: err.data } : {}) } }];
      }
      log('error', err?.stack || String(err));
      return [{ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: err?.message ?? 'Internal error' } }];
    }
  }

  return { gh, ctx, tools, toolByName, dispatch, handleIncoming };
}

// ---------- stdio 传输 ----------

function startStdio(runtime, log) {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let queue = Promise.resolve();

  const processLine = async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let message;
    try {
      message = JSON.parse(trimmed);
    } catch {
      log('warn', 'stdin 收到非法 JSON，已忽略');
      return;
    }
    const responses = await runtime.handleIncoming(message);
    for (const response of responses) process.stdout.write(`${JSON.stringify(response)}\n`);
  };

  rl.on('line', (line) => {
    queue = queue.then(() => processLine(line)).catch((err) => log('error', err?.stack || String(err)));
  });
  rl.on('close', () => {
    queue.then(() => process.exit(0));
  });
  process.on('SIGINT', () => process.exit(0));
  process.on('SIGTERM', () => process.exit(0));

  log('info', `${SERVER_NAME} ${VERSION} 已启动（stdio）`);
}

// ---------- Streamable HTTP 传输 ----------

function originAllowed(origin, httpConfig) {
  if (!origin) return true;
  const allowed = httpConfig.allowedOrigins || [];
  if (allowed.includes('*')) return true;
  try {
    const url = new URL(origin);
    if (['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname)) return true;
    return allowed.some((entry) => entry === origin || entry === url.hostname || entry === url.host);
  } catch {
    return false;
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('请求体超过 20MB 限制'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function startHttp(runtime, config, log) {
  const httpConfig = config.http;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const sendJson = (status, body, headers = {}) => {
      const payload = JSON.stringify(body);
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(payload), ...headers });
      res.end(payload);
    };

    try {
      if (url.pathname === '/health') {
        sendJson(200, { status: 'ok', name: SERVER_NAME, version: VERSION, transport: 'http', readOnly: Boolean(config.readOnly), tools: runtime.tools.length });
        return;
      }
      if (url.pathname !== '/mcp' && url.pathname !== '/') {
        sendJson(404, { error: 'not_found', hint: 'MCP 端点是 /mcp，健康检查是 /health' });
        return;
      }
      if (httpConfig.token && req.headers.authorization !== `Bearer ${httpConfig.token}`) {
        sendJson(401, { error: 'unauthorized', hint: '需要请求头 Authorization: Bearer <GITHUB_MCP_HTTP_TOKEN>' });
        return;
      }
      if (!originAllowed(req.headers.origin, httpConfig)) {
        sendJson(403, { error: 'origin_not_allowed', hint: 'Origin 不在允许列表中（可用 GITHUB_MCP_HTTP_ALLOWED_ORIGINS 配置）' });
        return;
      }
      if (req.method === 'GET') {
        sendJson(405, { error: 'method_not_allowed', hint: '本服务器不提供服务器主动推送的 SSE 流，请用 POST /mcp' }, { Allow: 'POST, DELETE' });
        return;
      }
      if (req.method === 'DELETE') {
        sendJson(200, { ok: true, message: '会话已结束（本服务器为无状态实现）' });
        return;
      }
      if (req.method !== 'POST') {
        sendJson(405, { error: 'method_not_allowed' }, { Allow: 'POST, DELETE' });
        return;
      }

      const raw = await readBody(req);
      let message;
      try {
        message = JSON.parse(raw);
      } catch {
        sendJson(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: 请求体不是合法 JSON' } });
        return;
      }

      const responses = await runtime.handleIncoming(message);
      const extraHeaders = {};
      const requestedProtocol = message?.params?.protocolVersion;
      if (typeof requestedProtocol === 'string') extraHeaders['MCP-Protocol-Version'] = PROTOCOL_VERSIONS.includes(requestedProtocol) ? requestedProtocol : FALLBACK_PROTOCOL;

      if (responses.length === 0) {
        res.writeHead(202, extraHeaders);
        res.end();
        return;
      }
      sendJson(200, Array.isArray(message) ? responses : responses[0], extraHeaders);
    } catch (err) {
      log('error', `HTTP 处理失败: ${err?.stack || err}`);
      if (!res.headersSent) sendJson(500, { jsonrpc: '2.0', id: null, error: { code: -32603, message: err?.message ?? 'Internal error' } });
      else res.end();
    }
  });

  server.on('error', (err) => {
    log('error', `HTTP 服务启动失败: ${err.message}`);
    process.exit(1);
  });

  server.listen(httpConfig.port ?? 3333, httpConfig.host, () => {
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : httpConfig.port;
    log('info', `${SERVER_NAME} ${VERSION} 已启动（Streamable HTTP）: http://${httpConfig.host}:${port}/mcp`);
    log('info', `健康检查: http://${httpConfig.host}:${port}/health`);
    log('info', httpConfig.token ? 'HTTP 访问令牌：已启用' : 'HTTP 访问令牌：未启用（建议本机使用；对外暴露请设置 GITHUB_MCP_HTTP_TOKEN）');
    // 给脚本/测试用的机器可读行
    process.stderr.write(`GITHUB_MCP_HTTP_LISTENING http://${httpConfig.host}:${port}/mcp\n`);
  });

  return server;
}

// ---------- 入口 ----------

function summary(config, runtime) {
  const byToolset = {};
  for (const tool of runtime.tools) byToolset[tool.toolset] = (byToolset[tool.toolset] || 0) + 1;
  return [
    `${SERVER_NAME} ${VERSION}`,
    `  token:        ${config.token ? '已配置' : '未配置（匿名只读，60 次/小时）'}`,
    `  api:          ${config.apiUrl}`,
    `  defaultOwner: ${config.defaultOwner || '(未设置，取 token 登录名)'}`,
    `  readOnly:     ${config.readOnly}`,
    `  toolsets:     ${config.toolsets ? config.toolsets.join(',') : 'all'}`,
    `  tools:        ${(config.tools || []).length ? (config.tools || []).length + " 个" : "未按工具名过滤"} ${JSON.stringify(byToolset)}`,
    `  allowlist:    ${config.allowedRepos.length ? config.allowedRepos.join(',') : '(未限制)'}`,
    `  http:         ${config.http.port !== null && config.http.port !== undefined ? `http://${config.http.host}:${config.http.port}/mcp` : '(未启用，使用 stdio)'}`,
  ].join('\n');
}

function main() {
  let cli;
  try {
    cli = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    process.exit(2);
  }
  if (cli.help) {
    printHelp();
    return;
  }
  if (cli.version) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }

  const config = loadConfig(cli);
  const log = makeLogger(config.logLevel);
  const runtime = buildRuntime(config, log);

  if (cli.check) {
    process.stdout.write(`${summary(config, runtime)}\n`);
    return;
  }

  log('info', summary(config, runtime).replace(/\n\s*/g, ' | '));

  if (config.http.port !== null && config.http.port !== undefined) startHttp(runtime, config, log);
  else startStdio(runtime, log);
}

main();