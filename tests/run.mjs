#!/usr/bin/env node
/**
 * universal-github-mcp 自测脚本（不联网、不需要真实 GitHub token）。
 *
 *   node tests/run.mjs            # 全部（stdio + HTTP + 只读 + 白名单）
 *   node tests/run.mjs --verbose
 *
 * 做法：内存里起一个 GitHub REST 模拟服务（tests/mock-github.mjs），
 * 再用子进程以真实 MCP stdio / Streamable HTTP 方式驱动 server.mjs。
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMockGitHub } from './mock-github.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const SERVER = path.join(ROOT, 'server.mjs');
const VERBOSE = process.argv.includes('--verbose');

const results = { pass: 0, fail: 0, failures: [] };

function assert(cond, message) {
  if (!cond) throw new Error(message || '断言失败');
}
function assertEqual(actual, expected, what = 'value') {
  if (actual !== expected) throw new Error(`${what}: 期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
}
function assertIncludes(haystack, needle, what = 'text') {
  if (!String(haystack).includes(needle)) throw new Error(`${what}: 未找到 ${JSON.stringify(needle)}，实际内容：${String(haystack).slice(0, 300)}`);
}

async function test(name, fn) {
  const started = Date.now();
  try {
    await fn();
    results.pass += 1;
    console.log(`  \u2713 ${name}`);
  } catch (err) {
    results.fail += 1;
    results.failures.push({ name, err });
    console.log(`  \u2717 ${name}\n      ${String(err && err.message ? err.message : err).split('\n')[0]}`);
  }
  if (VERBOSE) console.log(`      (${Date.now() - started}ms)`);
}

class RpcError extends Error {
  constructor(error) {
    super(`JSON-RPC 错误 ${error.code}: ${error.message}`);
    this.code = error.code;
    this.rpc = error;
  }
}

/** 启动一个 server.mjs 子进程，按行收发 JSON-RPC。 */
function startServer({ env = {}, args = [] } = {}) {
  const child = spawn(process.execPath, [SERVER, ...args], {
    cwd: ROOT,
    env: { ...process.env, GITHUB_MCP_LOG_LEVEL: 'error', ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const pending = new Map();
  const notifications = [];
  const stderrLines = [];
  let nextId = 1;
  let outBuf = '';
  let errBuf = '';
  let onStderr = null;

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    outBuf += chunk;
    let idx;
    while ((idx = outBuf.indexOf('\n')) !== -1) {
      const line = outBuf.slice(0, idx);
      outBuf = outBuf.slice(idx + 1);
      if (!line.trim()) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        console.log(`      [stdout 非 JSON] ${line.slice(0, 200)}`);
        continue;
      }
      if (msg.id !== undefined && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) entry.reject(new RpcError(msg.error));
        else entry.resolve(msg.result);
      } else {
        notifications.push(msg);
      }
    }
  });

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    errBuf += chunk;
    let idx;
    while ((idx = errBuf.indexOf('\n')) !== -1) {
      const line = errBuf.slice(0, idx).trimEnd();
      errBuf = errBuf.slice(idx + 1);
      stderrLines.push(line);
      if (onStderr) onStderr(line);
    }
  });

  function write(message) {
    child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  function request(method, params, timeoutMs = 20000) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`请求超时: ${method}（stderr: ${stderrLines.slice(-3).join(' | ')}）`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      write({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });
    });
  }

  function notify(method, params) {
    write({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) });
  }

  async function initialize(protocolVersion = '2025-06-18') {
    const result = await request('initialize', {
      protocolVersion,
      capabilities: {},
      clientInfo: { name: 'universal-github-mcp-tests', version: '1.0.0' },
    });
    notify('notifications/initialized', {});
    return result;
  }

  async function listTools() {
    const res = await request('tools/list', {});
    return res.tools || [];
  }

  /** 调用工具：返回 { text, json, isError }。JSON-RPC 层错误会 throw。 */
  async function callTool(name, args = {}) {
    const res = await request('tools/call', { name, arguments: args });
    const text = (res.content && res.content[0] && res.content[0].text) || '';
    let json = null;
    if (!res.isError) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    return { text, json, isError: Boolean(res.isError), raw: res };
  }

  async function waitForStderr(pattern, timeoutMs = 15000) {
    const found = stderrLines.find((l) => pattern.test(l));
    if (found) return found;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`等待 stderr 超时: ${pattern}（已有: ${stderrLines.join(' | ')}）`)), timeoutMs);
      const prev = onStderr;
      onStderr = (line) => {
        if (prev) prev(line);
        if (pattern.test(line)) {
          clearTimeout(timer);
          resolve(line);
        }
      };
    });
  }

  async function stop() {
    if (child.exitCode !== null) return;
    child.stdin.end();
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
        resolve();
      }, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  return { child, request, notify, initialize, listTools, callTool, waitForStderr, stop, notifications, stderrLines };
}
// ---------- 测试主体 ----------

async function main() {
  const mock = await createMockGitHub();
  const baseEnv = { GITHUB_TOKEN: 'mock-token', GITHUB_API_URL: mock.url, GITHUB_DEFAULT_OWNER: 'octo' };
  console.log(`模拟 GitHub API: ${mock.url}\n`);

  const client = startServer({ env: baseEnv });
  let dir = '';

  try {
    console.log('[1] MCP 协议');
    let init;
    await test('initialize 握手（协议版本、能力、instructions）', async () => {
      init = await client.initialize('2025-06-18');
      assertEqual(init.protocolVersion, '2025-06-18', 'protocolVersion');
      assert(init.serverInfo && init.serverInfo.name === 'universal-github-mcp', 'serverInfo.name 应为 universal-github-mcp');
      assert(init.capabilities && init.capabilities.tools, '应声明 tools 能力');
      assertIncludes(init.instructions, 'github_push_files', 'instructions');
    });

    await test('initialize 协议版本协商（回退到已支持版本）', async () => {
      const other = await client.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } });
      assertEqual(other.protocolVersion, '2024-11-05', 'protocolVersion');
      const unknown = await client.request('initialize', { protocolVersion: '1999-01-01', capabilities: {}, clientInfo: { name: 't', version: '1' } });
      assertEqual(unknown.protocolVersion, '2025-06-18', 'fallback protocolVersion');
    });

    await test('ping / logging.setLevel', async () => {
      assertEqual(JSON.stringify(await client.request('ping', {})), '{}', 'ping 结果');
      assertEqual(JSON.stringify(await client.request('logging/setLevel', { level: 'debug' })), '{}', 'setLevel 结果');
    });

    await test('tools/list 返回 50 个工具且带 annotations', async () => {
      const tools = await client.listTools();
      assertEqual(tools.length, 50, '工具数量');
      dir = tools.map((t) => t.name).join(',');
      for (const name of ['github_push_files', 'github_create_repo', 'github_create_release', 'github_merge_pull_request', 'github_get_me']) {
        assert(dir.includes(name), `缺少工具 ${name}`);
      }
      const getRepo = tools.find((t) => t.name === 'github_get_repo');
      assert(getRepo.annotations.readOnlyHint === true, 'github_get_repo 应标记 readOnlyHint');
      assert(getRepo.annotations.destructiveHint === false, 'github_get_repo 不应标记 destructiveHint');
      const del = tools.find((t) => t.name === 'github_delete_repo');
      assert(del.annotations.destructiveHint === true, 'github_delete_repo 应标记 destructiveHint');
      assert(del.annotations.readOnlyHint === false, 'github_delete_repo 不应标记 readOnlyHint');
      assert(tools.every((t) => t.inputSchema && t.inputSchema.type === 'object'), '每个工具都要有 object inputSchema');
    });

    await test('prompts/list 与 prompts/get', async () => {
      const list = await client.request('prompts/list', {});
      assertEqual(list.prompts.length, 4, '提示词数量');
      const got = await client.request('prompts/get', { name: 'publish_project', arguments: { project_name: 'demo-app', description: '一个演示项目', visibility: 'private' } });
      const text = got.messages[0].content.text;
      assertIncludes(text, 'demo-app', '提示词正文');
      assertIncludes(text, 'github_create_repo', '提示词正文');
      assertIncludes(text, 'github_push_files', '提示词正文');
    });

    await test('未知工具 / 缺必填参数 / 未知方法 的 JSON-RPC 错误', async () => {
      let err = null;
      try {
        await client.callTool('github_not_exists', {});
      } catch (e) {
        err = e;
      }
      assert(err && err.code === -32602, '未知工具应返回 -32602');
      err = null;
      try {
        await client.callTool('github_get_repo', {});
      } catch (e) {
        err = e;
      }
      assert(err && err.code === -32602 && /repo/.test(err.message), '缺必填参数应返回 -32602 并说明 repo');
      err = null;
      try {
        await client.request('nope/nope', {});
      } catch (e) {
        err = e;
      }
      assert(err && err.code === -32601, '未知方法应返回 -32601');
    });

    console.log('\n[2] 账号信息');
    await test('github_get_me 返回登录身份、scopes 与速率限制', async () => {
      const r = await client.callTool('github_get_me', {});
      assert(!r.isError, `不应报错: ${r.text}`);
      assertEqual(r.json.authenticated, true, 'authenticated');
      assertEqual(r.json.login, 'octo', 'login');
      assertIncludes(r.json.scopes, 'repo', 'scopes');
      assert(r.json.rate_limit && r.json.rate_limit.limit === 5000, 'rate_limit.limit 应为 5000');
    });

    await test('github_get_rate_limit', async () => {
      const r = await client.callTool('github_get_rate_limit', {});
      assert(!r.isError, r.text);
      assertEqual(r.json.core.limit, 5000, 'core.limit');
      assert(r.json.core.remaining > 0, 'core.remaining 应大于 0');
    });

    await test('github_list_repos 列出仓库', async () => {
      const r = await client.callTool('github_list_repos', {});
      assert(!r.isError, r.text);
      assert(r.json.repos.some((x) => x.full_name === 'octo/sample'), '应包含 octo/sample');
    });

    console.log('\n[3] 仓库与文件');
    await test('github_get_repo / github_list_contents / github_get_file', async () => {
      const repo = await client.callTool('github_get_repo', { repo: 'sample' });
      assert(!repo.isError, repo.text);
      assertEqual(repo.json.full_name, 'octo/sample', 'full_name');
      assertEqual(repo.json.default_branch, 'main', 'default_branch');

      const root = await client.callTool('github_list_contents', { repo: 'sample' });
      assert(!root.isError, root.text);
      const names = root.json.entries.map((e) => e.name);
      assert(names.includes('README.md') && names.includes('package.json') && names.includes('src'), `根目录条目: ${names.join(',')}`);

      const file = await client.callTool('github_get_file', { repo: 'sample', path: 'src/index.js' });
      assert(!file.isError, file.text);
      assertIncludes(file.json.content, 'hello', '文件内容');
    });

    await test('读取不存在的文件返回带中文提示的错误', async () => {
      const r = await client.callTool('github_get_file', { repo: 'sample', path: 'no/such/file.txt' });
      assert(r.isError, '应当是 isError');
      assertIncludes(r.text, '404', '错误文本');
      assertIncludes(r.text, '提示：', '错误文本');
    });

    let releaseCommit = '';
    await test('github_push_files 一次提交多个文件（发布核心）', async () => {
      const r = await client.callTool('github_push_files', {
        repo: 'sample',
        message: 'Release 1.1.0: 增加文档与脚本',
        files: [
          { path: 'package.json', content: '{\n  "name": "sample",\n  "version": "1.1.0"\n}\n' },
          { path: 'docs/guide.md', content: '# Guide\n\n使用说明。\n' },
          { path: 'bin/tool.sh', content: '#!/bin/sh\necho hi\n', mode: '100755' },
        ],
      });
      assert(!r.isError, r.text);
      assertEqual(r.json.files_count, 3, 'files_count');
      assert(r.json.commit_sha && r.json.commit_sha.length >= 40, 'commit_sha 应存在');
      assert(r.json.parent_sha, 'parent_sha 应存在（基于已有提交）');
      releaseCommit = r.json.commit_sha;

      const guide = await client.callTool('github_get_file', { repo: 'sample', path: 'docs/guide.md' });
      assert(!guide.isError, guide.text);
      assertIncludes(guide.json.content, '使用说明', '新文件内容');

      const pkg = await client.callTool('github_get_file', { repo: 'sample', path: 'package.json' });
      assertIncludes(pkg.json.content, '1.1.0', '更新后的 package.json');

      const commits = await client.callTool('github_list_commits', { repo: 'sample' });
      assertEqual(commits.json.commits[0].sha, releaseCommit, '最新提交');
      assertIncludes(commits.json.commits[0].message, 'Release 1.1.0', '提交信息');
    });

    await test('github_get_commit 展示改动文件与统计', async () => {
      const r = await client.callTool('github_get_commit', { repo: 'sample', ref: releaseCommit, include_patch: true });
      assert(!r.isError, r.text);
      const files = r.json.files.map((f) => f.filename);
      assert(files.includes('docs/guide.md') && files.includes('bin/tool.sh'), `改动文件: ${files.join(',')}`);
      const doc = r.json.files.find((f) => f.filename === 'docs/guide.md');
      assertEqual(doc.status, 'added', 'docs/guide.md 状态');
      assert(r.json.stats && r.json.stats.total > 0, 'stats.total 应大于 0');
      assertIncludes(doc.patch, '+# Guide', 'patch 内容');
    });

    await test('github_push_files 同时写入 + 删除文件', async () => {
      const r = await client.callTool('github_push_files', {
        repo: 'sample',
        message: '重写 README 并删除 docs/guide.md',
        files: [{ path: 'README.md', content: '# sample\n\n新的 README。\n' }],
        deletions: ['docs/guide.md'],
      });
      assert(!r.isError, r.text);
      assertEqual(r.json.deleted_count, 1, 'deleted_count');
      const readme = await client.callTool('github_get_file', { repo: 'sample', path: 'README.md' });
      assertIncludes(readme.json.content, '新的 README', 'README 内容');
      const gone = await client.callTool('github_get_file', { repo: 'sample', path: 'docs/guide.md' });
      assert(gone.isError, '被删除的文件应当 404');
    });

    await test('github_push_files 自动创建新分支（feature/demo）', async () => {
      const r = await client.callTool('github_push_files', {
        repo: 'sample',
        branch: 'feature/demo',
        message: 'feat: 新分支上的功能文件',
        files: [{ path: 'src/feature.js', content: "export const flag = true;\n" }],
      });
      assert(!r.isError, r.text);
      assertEqual(r.json.branch, 'feature/demo', 'branch');
      const file = await client.callTool('github_get_file', { repo: 'sample', path: 'src/feature.js', ref: 'feature/demo' });
      assert(!file.isError, file.text);
      assertIncludes(file.json.content, 'flag', '新分支文件内容');

      const branches = await client.callTool('github_list_branches', { repo: 'sample' });
      const names = branches.json.branches.map((b) => b.name);
      assert(names.includes('main') && names.includes('feature/demo'), `分支列表: ${names.join(',')}`);
    });

    await test('github_compare 比较 main...feature/demo', async () => {
      const r = await client.callTool('github_compare', { repo: 'sample', base: 'main', head: 'feature/demo' });
      assert(!r.isError, r.text);
      assertEqual(r.json.status, 'ahead', 'status');
      assert(r.json.ahead_by >= 1, 'ahead_by 应 >= 1');
      assert(r.json.files.some((f) => f.filename === 'src/feature.js'), '变更文件应含 src/feature.js');
    });

    await test('带斜杠的分支名：compare / get_commit 不把 / 编成 %2F（真机回归）', async () => {
      const cmpUrl = mock.state.calls.filter((c) => c.includes('/compare/')).pop() || '';
      assertIncludes(cmpUrl, '/compare/main...feature/demo', 'compare 请求路径');
      assert(!/%2F/i.test(cmpUrl), `compare 路径不应出现 %2F：${cmpUrl}`);

      const gc = await client.callTool('github_get_commit', { repo: 'sample', ref: 'feature/demo' });
      assert(!gc.isError, gc.text);
      const gcUrl = mock.state.calls.filter((c) => c.includes('/commits/feature')).pop() || '';
      assertIncludes(gcUrl, '/commits/feature/demo', 'get_commit 请求路径');
      assert(!/%2F/i.test(gcUrl), `get_commit 路径不应出现 %2F：${gcUrl}`);
    });

    await test('github_create_branch / github_delete_branch（confirm 保护）', async () => {
      const created = await client.callTool('github_create_branch', { repo: 'sample', branch: 'release/v2', from: 'main' });
      assert(!created.isError, created.text);
      assertEqual(created.json.branch, 'release/v2', 'branch');

      const denied = await client.callTool('github_delete_branch', { repo: 'sample', branch: 'release/v2', confirm: false });
      assert(denied.isError, 'confirm=false 应被拒绝');
      assertIncludes(denied.text, 'confirm=true', '拒绝提示');

      const okdeleted = await client.callTool('github_delete_branch', { repo: 'sample', branch: 'release/v2', confirm: true });
      assert(!okdeleted.isError, okdeleted.text);
      assertEqual(okdeleted.json.deleted, true, 'deleted');

      const list = await client.callTool('github_list_branches', { repo: 'sample' });
      assert(!list.json.branches.some((b) => b.name === 'release/v2'), '分支应已删除');

      const mainDelete = await client.callTool('github_delete_branch', { repo: 'sample', branch: 'main', confirm: true });
      assert(mainDelete.isError, '删除默认分支应失败');
      assertIncludes(mainDelete.text, 'Cannot delete the default branch', '默认分支错误');
    });

    await test('github_put_file 新建/更新 + github_delete_file（confirm）', async () => {
      const created = await client.callTool('github_put_file', { repo: 'sample', path: 'notes/todo.md', content: '- [ ] 第一项\n', message: 'docs: 新增 todo' });
      assert(!created.isError, created.text);
      assertEqual(created.json.created, true, 'created');

      const updated = await client.callTool('github_put_file', { repo: 'sample', path: 'notes/todo.md', content: '- [x] 第一项\n', message: 'docs: 勾选 todo' });
      assert(!updated.isError, updated.text);
      assertEqual(updated.json.created, false, '再次写入应为更新');

      const denied = await client.callTool('github_delete_file', { repo: 'sample', path: 'notes/todo.md', confirm: false });
      assert(denied.isError, '未确认应被拒绝');
      const deleted = await client.callTool('github_delete_file', { repo: 'sample', path: 'notes/todo.md', confirm: true });
      assert(!deleted.isError, deleted.text);
      assert(deleted.json.commit_sha, '删除应产生 commit');
    });

    console.log('\n[4] 创建 / 更新 / 删除仓库');
    await test('github_create_repo（空仓库）→ github_push_files 首次提交', async () => {
      const created = await client.callTool('github_create_repo', { name: 'empty-proj', description: '空仓库测试', auto_init: false });
      assert(!created.isError, created.text);
      assertEqual(created.json.full_name, 'octo/empty-proj', 'full_name');

      const pushed = await client.callTool('github_push_files', {
        repo: 'empty-proj',
        message: 'chore: 初始提交',
        files: [
          { path: 'README.md', content: '# empty-proj\n' },
          { path: 'src/index.js', content: "export const x = 1;\n" },
        ],
      });
      assert(!pushed.isError, pushed.text);
      assertEqual(pushed.json.empty_repo, true, 'empty_repo 标记');
      assert(!pushed.json.parent_sha, '空仓库首次提交不应有 parent');

      const file = await client.callTool('github_get_file', { repo: 'empty-proj', path: 'src/index.js' });
      assertIncludes(file.json.content, 'export const x', '空仓库提交后的文件');
    });

    await test('github_create_repo 重名返回 422 中文提示', async () => {
      const dup = await client.callTool('github_create_repo', { name: 'empty-proj' });
      assert(dup.isError, '重名应报错');
      assertIncludes(dup.text, '422', '错误文本');
    });

    await test('github_update_repo 修改描述与可见性', async () => {
      const r = await client.callTool('github_update_repo', { repo: 'empty-proj', description: '已更新的描述', private: true });
      assert(!r.isError, r.text);
      assertEqual(r.json.description, '已更新的描述', 'description');
      assertEqual(r.json.private, true, 'private');
    });

    await test('github_delete_repo 必须 confirm=true', async () => {
      const denied = await client.callTool('github_delete_repo', { repo: 'empty-proj', confirm: false });
      assert(denied.isError, '未确认应被拒绝');
      const deleted = await client.callTool('github_delete_repo', { repo: 'empty-proj', confirm: true });
      assert(!deleted.isError, deleted.text);
      assertEqual(deleted.json.deleted, true, 'deleted');
      const gone = await client.callTool('github_get_repo', { repo: 'empty-proj' });
      assert(gone.isError, '删除后应 404');
    });
    console.log('\n[5] Issues / 标签 / 里程碑');
    let issueNumber = 0;
    await test('github_create_issue 创建带标签/负责人/里程碑的 Issue', async () => {
      const r = await client.callTool('github_create_issue', {
        repo: 'sample',
        title: '登录按钮在 Safari 下无响应',
        body: '### 复现步骤\n1. 打开首页\n2. 点击登录',
        labels: ['bug'],
        assignees: ['alice'],
        milestone: 1,
      });
      assert(!r.isError, r.text);
      assertEqual(r.json.state, 'open', 'state');
      assert(r.json.number > 1, '新 Issue 编号应大于 1');
      assert(r.json.labels.includes('bug'), 'labels 应包含 bug');
      assert(r.json.assignees.includes('alice'), 'assignees 应包含 alice');
      issueNumber = r.json.number;
    });

    await test('github_update_issue 改标题/正文/标签并关闭', async () => {
      const r = await client.callTool('github_update_issue', {
        repo: 'sample',
        issue_number: issueNumber,
        title: '登录按钮在 Safari 下无响应（已定位）',
        body: '已定位到事件绑定问题。',
        labels: ['bug', 'docs'],
        state: 'closed',
        state_reason: 'completed',
      });
      assert(!r.isError, r.text);
      assertEqual(r.json.state, 'closed', 'state');
      assertIncludes(r.json.title, '已定位', 'title');
      assert(r.json.labels.includes('docs'), 'labels 应包含 docs');
    });

    await test('github_list_issues 支持 state / labels / include_pull_requests', async () => {
      const all = await client.callTool('github_list_issues', { repo: 'sample', state: 'all', include_pull_requests: false });
      assert(!all.isError, all.text);
      assert(all.json.count >= 2, '应有至少 2 个 issue');
      assert(all.json.issues.every((i) => !i.is_pull_request), '不应包含 PR');

      const open = await client.callTool('github_list_issues', { repo: 'sample', state: 'open' });
      assert(open.json.issues.every((i) => i.state === 'open'), 'open 过滤');
      assert(!open.json.issues.some((i) => i.number === issueNumber), '已关闭的 issue 不应出现在 open 列表');

      const byLabel = await client.callTool('github_list_issues', { repo: 'sample', state: 'all', labels: ['docs'] });
      assert(byLabel.json.issues.some((i) => i.number === issueNumber), 'labels 过滤应命中');
    });

    await test('github_get_issue 默认附带评论', async () => {
      const r = await client.callTool('github_get_issue', { repo: 'sample', issue_number: 1 });
      assert(!r.isError, r.text);
      assertEqual(r.json.number, 1, 'number');
      assert(Array.isArray(r.json.comments_detail), 'comments_detail 应为数组');
    });

    let commentId = 0;
    await test('Issue 评论增删改查', async () => {
      const added = await client.callTool('github_add_issue_comment', { repo: 'sample', issue_number: 1, body: '我也能复现这个问题。' });
      assert(!added.isError, added.text);
      commentId = added.json.id;
      assert(commentId, '应返回评论 id');

      const listed = await client.callTool('github_list_issue_comments', { repo: 'sample', issue_number: 1 });
      assert(!listed.isError, listed.text);
      assert(listed.json.comments.some((c) => c.id === commentId), '列表应包含新评论');

      const updated = await client.callTool('github_update_comment', { repo: 'sample', comment_id: commentId, body: '已确认，是事件绑定的问题。' });
      assert(!updated.isError, updated.text);
      assertEqual(updated.json.id, commentId, 'id');

      const denied = await client.callTool('github_delete_comment', { repo: 'sample', comment_id: commentId, confirm: false });
      assert(denied.isError, '未确认应被拒绝');

      const deleted = await client.callTool('github_delete_comment', { repo: 'sample', comment_id: commentId, confirm: true });
      assert(!deleted.isError, deleted.text);
      assertEqual(deleted.json.deleted, true, 'deleted');

      const after = await client.callTool('github_list_issue_comments', { repo: 'sample', issue_number: 1 });
      assert(!after.json.comments.some((c) => c.id === commentId), '删除后不应再出现');
    });

    await test('github_list_labels / github_create_label', async () => {
      const listed = await client.callTool('github_list_labels', { repo: 'sample' });
      assert(!listed.isError, listed.text);
      assert(listed.json.labels.some((l) => l.name === 'bug'), '应包含内置标签 bug');

      const created = await client.callTool('github_create_label', { repo: 'sample', name: 'triage', color: '#12ab34', description: '待分类' });
      assert(!created.isError, created.text);
      assertEqual(created.json.name, 'triage', 'name');
      assertEqual(created.json.color, '12ab34', 'color 应去掉 #');

      const again = await client.callTool('github_create_label', { repo: 'sample', name: 'triage', color: '12ab34' });
      assert(again.isError, '重复标签应报错');
      assertIncludes(again.text, '422', '重复标签错误');
    });

    await test('github_list_milestones', async () => {
      const listed = await client.callTool('github_list_milestones', { repo: 'sample' });
      assert(!listed.isError, listed.text);
      assert(listed.json.count >= 1, '应至少有 1 个里程碑');
      assert(listed.json.milestones.some((m) => m.title === 'v1'), '应包含 v1 里程碑');
    });
    console.log('\n[6] Pull Request');
    let prNumber = 0;
    await test('github_create_pull_request（feature/demo → main）', async () => {
      const r = await client.callTool('github_create_pull_request', {
        repo: 'sample',
        title: 'feat: 增加 feature 模块',
        head: 'feature/demo',
        base: 'main',
        body: '新增 src/feature.js。',
      });
      assert(!r.isError, r.text);
      assertEqual(r.json.state, 'open', 'state');
      assertEqual(r.json.head, 'feature/demo', 'head');
      assertEqual(r.json.base, 'main', 'base');
      prNumber = r.json.number;
    });

    await test('github_list_pull_requests', async () => {
      const open = await client.callTool('github_list_pull_requests', { repo: 'sample', state: 'open' });
      assert(!open.isError, open.text);
      assert(open.json.pulls.some((p) => p.number === prNumber), 'open 列表应包含新 PR');
      const head = await client.callTool('github_list_pull_requests', { repo: 'sample', state: 'all', head: 'octo:feature/demo' });
      assert(!head.isError, head.text);
    });

    await test('github_get_pull_request 默认带 files 与 reviews', async () => {
      const r = await client.callTool('github_get_pull_request', { repo: 'sample', pull_number: prNumber });
      assert(!r.isError, r.text);
      assertEqual(r.json.number, prNumber, 'number');
      assert(Array.isArray(r.json.files) && r.json.files.length >= 1, 'files 应非空');
      assert(r.json.files.some((f) => f.filename === 'src/feature.js'), 'files 应含 src/feature.js');
      assert(typeof r.json.files[0].patch === 'string' && r.json.files[0].patch.length > 0, 'files 应带 patch');
      assert(Array.isArray(r.json.reviews), 'reviews 应为数组');
    });

    await test('github_list_pr_files', async () => {
      const r = await client.callTool('github_list_pr_files', { repo: 'sample', pull_number: prNumber });
      assert(!r.isError, r.text);
      assert(r.json.count >= 1, 'count');
      assert(r.json.files.some((f) => f.filename === 'src/feature.js'), 'files');
      const noPatch = await client.callTool('github_list_pr_files', { repo: 'sample', pull_number: prNumber, include_patch: false });
      assert(noPatch.json.files.every((f) => f.patch === undefined), 'include_patch=false 不应带 patch');
    });

    await test('github_create_pr_review（COMMENT → APPROVE）与 github_request_reviewers', async () => {
      const comment = await client.callTool('github_create_pr_review', { repo: 'sample', pull_number: prNumber, event: 'COMMENT', body: '看了一遍，思路没问题。' });
      assert(!comment.isError, comment.text);
      assertEqual(comment.json.state, 'COMMENTED', 'COMMENT 评审状态');

      const approve = await client.callTool('github_create_pr_review', { repo: 'sample', pull_number: prNumber, event: 'APPROVE', body: 'LGTM' });
      assert(!approve.isError, approve.text);
      assertEqual(approve.json.state, 'APPROVED', 'APPROVE 评审状态');

      const reviewers = await client.callTool('github_request_reviewers', { repo: 'sample', pull_number: prNumber, reviewers: ['alice'] });
      assert(!reviewers.isError, reviewers.text);
      assert(reviewers.json.requested_reviewers.includes('alice'), 'requested_reviewers 应包含 alice');

      const pr = await client.callTool('github_get_pull_request', { repo: 'sample', pull_number: prNumber });
      assertEqual(pr.json.reviews.length, 2, '评审记录数量');
    });

    await test('github_update_pull_request 改标题与正文', async () => {
      const r = await client.callTool('github_update_pull_request', { repo: 'sample', pull_number: prNumber, title: 'feat: 增加 feature 模块（含测试）', body: '新增 src/feature.js，并补充说明。' });
      assert(!r.isError, r.text);
      assertIncludes(r.json.title, '含测试', 'title');
      assertIncludes(r.json.body, '补充说明', 'body');
    });

    await test('github_merge_pull_request 合并后 main 上可见新文件', async () => {
      const merged = await client.callTool('github_merge_pull_request', { repo: 'sample', pull_number: prNumber, merge_method: 'squash', commit_title: 'feat: 合并 feature/demo' });
      assert(!merged.isError, merged.text);
      assertEqual(merged.json.merged, true, 'merged');
      assertEqual(merged.json.method, 'squash', 'method');
      assert(merged.json.sha, '应返回 sha');

      const open = await client.callTool('github_list_pull_requests', { repo: 'sample', state: 'open' });
      assert(!open.json.pulls.some((p) => p.number === prNumber), '合并后不应在 open 列表');

      const file = await client.callTool('github_get_file', { repo: 'sample', path: 'src/feature.js', ref: 'main' });
      assert(!file.isError, file.text);
      assertIncludes(file.json.content, 'export const', 'main 上的 src/feature.js');

      const again = await client.callTool('github_merge_pull_request', { repo: 'sample', pull_number: prNumber });
      assert(again.isError, '重复合并应报错');
    });

    await test('合并后 main 与 feature/demo 无差异', async () => {
      const cmp = await client.callTool('github_compare', { repo: 'sample', base: 'main', head: 'feature/demo' });
      assert(!cmp.isError, cmp.text);
      assertEqual(cmp.json.ahead_by, 0, 'ahead_by');
      assertEqual(cmp.json.behind_by, 0, 'behind_by');
    });
    console.log('\n[7] Releases / Tags');
    let releaseId = 0;
    await test('github_create_release 创建 v1.1.0', async () => {
      const r = await client.callTool('github_create_release', {
        repo: 'sample',
        tag_name: 'v1.1.0',
        name: 'v1.1.0',
        body: '## 变更\n- 新增 feature 模块\n- 修复若干问题',
        target_commitish: 'main',
      });
      assert(!r.isError, r.text);
      assertEqual(r.json.tag_name, 'v1.1.0', 'tag_name');
      releaseId = r.json.id;
      assert(releaseId, '应返回 release id');
    });

    await test('重复 tag 创建 Release 返回 422', async () => {
      const dup = await client.callTool('github_create_release', { repo: 'sample', tag_name: 'v1.1.0', name: 'v1.1.0' });
      assert(dup.isError, '重复 tag 应报错');
      assertIncludes(dup.text, '422', '错误文本');
    });

    await test('github_list_releases / github_get_latest_release / github_list_tags', async () => {
      const listed = await client.callTool('github_list_releases', { repo: 'sample' });
      assert(!listed.isError, listed.text);
      assert(listed.json.releases.some((r) => r.tag_name === 'v1.1.0'), 'releases 应含 v1.1.0');

      const latest = await client.callTool('github_get_latest_release', { repo: 'sample' });
      assert(!latest.isError, latest.text);
      assertEqual(latest.json.tag_name, 'v1.1.0', 'latest tag');

      const tags = await client.callTool('github_list_tags', { repo: 'sample' });
      assert(!tags.isError, tags.text);
      assert(tags.json.tags.some((t) => t.name === 'v1.1.0'), 'tags 应含 v1.1.0');
    });

    await test('github_update_release 修改标题与说明', async () => {
      const r = await client.callTool('github_update_release', { repo: 'sample', release_id: releaseId, name: 'v1.1.0 正式版', body: '### 更新内容\n- feature 模块\n- Bug 修复' });
      assert(!r.isError, r.text);
      assertEqual(r.json.name, 'v1.1.0 正式版', 'name');
      assertIncludes(r.json.body, '更新内容', 'body');
    });

    console.log('\n[8] Actions / CI');
    await test('github_list_workflows', async () => {
      const r = await client.callTool('github_list_workflows', { repo: 'sample' });
      assert(!r.isError, r.text);
      assert(r.json.workflows.some((w) => w.name === 'CI'), '应包含 CI 工作流');
    });

    await test('github_list_workflow_runs（全部 + 指定 workflow_id）', async () => {
      const all = await client.callTool('github_list_workflow_runs', { repo: 'sample' });
      assert(!all.isError, all.text);
      assert(all.json.total_count >= 1, 'total_count');
      assert(all.json.runs.some((r) => r.id === 7001), 'runs 应含 7001');

      const scoped = await client.callTool('github_list_workflow_runs', { repo: 'sample', workflow_id: 100 });
      assert(!scoped.isError, scoped.text);
      assert(scoped.json.runs.some((r) => r.id === 7001), '按 workflow_id 过滤应含 7001');

      const byStatus = await client.callTool('github_list_workflow_runs', { repo: 'sample', status: 'success' });
      assert(!byStatus.isError, byStatus.text);
    });

    await test('github_get_workflow_run 带 jobs 与 steps', async () => {
      const r = await client.callTool('github_get_workflow_run', { repo: 'sample', run_id: 7001 });
      assert(!r.isError, r.text);
      assertEqual(r.json.id, 7001, 'id');
      assertEqual(r.json.conclusion, 'success', 'conclusion');
      assertEqual(r.json.jobs.length, 1, 'jobs 数量');
      assertEqual(r.json.jobs[0].name, 'build', 'job 名称');
      assertEqual(r.json.jobs[0].steps.length, 3, 'steps 数量');
    });

    await test('github_rerun_workflow_run / github_cancel_workflow_run', async () => {
      const rerun = await client.callTool('github_rerun_workflow_run', { repo: 'sample', run_id: 7001 });
      assert(!rerun.isError, rerun.text);
      assertEqual(rerun.json.ok, true, 'rerun ok');
      const cancel = await client.callTool('github_cancel_workflow_run', { repo: 'sample', run_id: 7001 });
      assert(!cancel.isError, cancel.text);
      assertEqual(cancel.json.ok, true, 'cancel ok');
    });
    console.log('\n[9] 搜索');
    await test('github_search_repositories', async () => {
      const r = await client.callTool('github_search_repositories', { q: 'sample' });
      assert(!r.isError, r.text);
      assert(r.json.items.some((i) => i.full_name === 'octo/sample'), 'items 应含 octo/sample');
    });

    await test('github_search_issues', async () => {
      const r = await client.callTool('github_search_issues', { q: 'Sample repo:octo/sample' });
      assert(!r.isError, r.text);
      assert(r.json.count >= 1, '应至少命中 1 条');
      assert(r.json.items.some((i) => i.number === 1), '应命中 #1');
    });

    await test('github_search_code（结果为空也算成功）', async () => {
      const r = await client.callTool('github_search_code', { q: 'hello repo:octo/sample' });
      assert(!r.isError, r.text);
      assertEqual(typeof r.json.total_count, 'number', 'total_count');
    });

    console.log('\n[10] 错误路径');
    await test('不存在的仓库返回中文 404 提示', async () => {
      const r = await client.callTool('github_get_repo', { repo: 'no-such-repo' });
      assert(r.isError, '应标记 isError');
      assertIncludes(r.text, '404', '错误文本');
      assertIncludes(r.text, '提示：', '中文提示');
    });

    await test('参数类型非法返回 JSON-RPC -32602', async () => {
      let code = null;
      try {
        await client.callTool('github_list_commits', { repo: 'sample', per_page: 'abc' });
      } catch (err) {
        if (!(err instanceof RpcError)) throw err;
        code = err.code;
      }
      assertEqual(code, -32602, 'JSON-RPC 错误码');

      let code2 = null;
      try {
        await client.callTool('github_create_repo', { description: '缺少 name' });
      } catch (err) {
        if (!(err instanceof RpcError)) throw err;
        code2 = err.code;
      }
      assertEqual(code2, -32602, '缺少必填参数应返回 -32602');
    });
  } finally {
    await client.stop();
  }
  console.log('\n[11] 只读模式');
  {
    const ro = startServer({ env: baseEnv, args: ['--read-only'] });
    try {
      await ro.initialize();
      await test('--read-only 只暴露只读工具', async () => {
        const tools = await ro.listTools();
        const names = tools.map((t) => t.name);
        assert(!names.includes('github_create_repo'), '不应有 github_create_repo');
        assert(!names.includes('github_push_files'), '不应有 github_push_files');
        assert(!names.includes('github_delete_repo'), '不应有 github_delete_repo');
        assert(!names.includes('github_create_release'), '不应有 github_create_release');
        assert(names.includes('github_get_repo'), '应有 github_get_repo');
        assert(names.includes('github_get_me'), '应有 github_get_me');
        assert(tools.every((t) => t.annotations.readOnlyHint === true), '只读模式下所有工具都应标记 readOnlyHint');
        assert(tools.length > 0 && tools.length < 50, '工具数应少于全量');
      });

      await test('只读模式下调用写工具被拒绝并说明原因', async () => {
        let err = null;
        try {
          await ro.callTool('github_create_repo', { name: 'nope' });
        } catch (e) {
          err = e;
        }
        assert(err instanceof RpcError, '应返回 JSON-RPC 错误');
        assertEqual(err.code, -32602, '错误码');
        assertIncludes(err.message, '只读', '错误信息');
      });

      await test('只读模式下读工具仍可用', async () => {
        const r = await ro.callTool('github_get_repo', { repo: 'sample' });
        assert(!r.isError, r.text);
        assertEqual(r.json.full_name, 'octo/sample', 'full_name');
      });
    } finally {
      await ro.stop();
    }
  }

  console.log('\n[12] --toolsets / --tools 过滤');
  {
    const ts = startServer({ env: baseEnv, args: ['--toolsets', 'issues'] });
    try {
      await ts.initialize();
      await test('--toolsets issues 只启用 issues 工具集（11 个）', async () => {
        const tools = await ts.listTools();
        assertEqual(tools.length, 11, '工具数量');
        assert(tools.every((t) => t.name.startsWith('github_') && (t.name.includes('issue') || t.name.includes('label') || t.name.includes('milestone') || t.name.includes('comment'))), '应只含 issues 相关工具');
        const ok = await ts.callTool('github_list_issues', { repo: 'sample' });
        assert(!ok.isError, ok.text);
        let err = null;
        try {
          await ts.callTool('github_get_repo', { repo: 'sample' });
        } catch (e) {
          err = e;
        }
        assert(err instanceof RpcError && err.code === -32602, '未启用工具应返回 -32602');
      });
    } finally {
      await ts.stop();
    }

    const tt = startServer({ env: baseEnv, args: ['--tools', 'github_get_repo,github_list_issues'] });
    try {
      await tt.initialize();
      await test('--tools 精确指定 2 个工具', async () => {
        const tools = await tt.listTools();
        assertEqual(tools.length, 2, '工具数量');
        assertEqual(tools.map((t) => t.name).sort().join(','), 'github_get_repo,github_list_issues', '工具名');
      });
    } finally {
      await tt.stop();
    }
  }

  console.log('\n[13] 仓库白名单');
  {
    mock.seedRepo('octo', 'other');
    const wl = startServer({ env: { ...baseEnv, GITHUB_MCP_ALLOWED_REPOS: 'octo/sample' } });
    try {
      await wl.initialize();
      await test('白名单内的仓库可访问', async () => {
        const r = await wl.callTool('github_get_repo', { repo: 'sample' });
        assert(!r.isError, r.text);
        assertEqual(r.json.full_name, 'octo/sample', 'full_name');
      });

      await test('白名单外的仓库被拒绝', async () => {
        const r = await wl.callTool('github_get_repo', { repo: 'other' });
        assert(r.isError, '应被拒绝');
        assertIncludes(r.text, '白名单', '错误文本');
        const r2 = await wl.callTool('github_get_repo', { repo: 'octo/other' });
        assert(r2.isError, 'owner/repo 写法也应被拒绝');
      });
    } finally {
      await wl.stop();
    }
  }

  console.log('\n[14] Streamable HTTP 模式');
  {
    const token = 'http-secret';
    const hc = startServer({ env: { ...baseEnv, GITHUB_MCP_HTTP_TOKEN: token }, args: ['--http', '0'] });
    try {
      const line = await hc.waitForStderr(/GITHUB_MCP_HTTP_LISTENING/);
      const endpoint = (line.match(/GITHUB_MCP_HTTP_LISTENING\s+(\S+)/) || [])[1];
      assert(endpoint, `无法从 stderr 解析 HTTP 地址：${line}`);
      const base = endpoint.replace(/\/mcp$/, '');
      const authHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
      let id = 0;
      const post = (body, headers = authHeaders) =>
        fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(body) });

      await test('GET /health 无需鉴权', async () => {
        const res = await fetch(`${base}/health`);
        assertEqual(res.status, 200, 'status');
        const body = await res.json();
        assertEqual(body.status, 'ok', 'status 字段');
        assertEqual(body.tools, 50, '工具数量');
      });

      await test('缺少 Authorization 返回 401', async () => {
        const res = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, { 'Content-Type': 'application/json' });
        assertEqual(res.status, 401, 'status');
      });

      await test('POST /mcp initialize 返回 200 与协议版本头', async () => {
        const res = await post({
          jsonrpc: '2.0',
          id: (id += 1),
          method: 'initialize',
          params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'http-tests', version: '1.0.0' } },
        });
        assertEqual(res.status, 200, 'status');
        assertEqual(res.headers.get('mcp-protocol-version'), '2025-06-18', 'MCP-Protocol-Version 头');
        const body = await res.json();
        assertEqual(body.result.serverInfo.name, 'universal-github-mcp', 'serverInfo.name');
        assert(body.result.capabilities.tools, '应声明 tools 能力');
      });

      await test('notifications/initialized 返回 202', async () => {
        const res = await post({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
        assertEqual(res.status, 202, 'status');
      });

      await test('POST /mcp tools/list 返回 50 个工具', async () => {
        const res = await post({ jsonrpc: '2.0', id: (id += 1), method: 'tools/list', params: {} });
        assertEqual(res.status, 200, 'status');
        const body = await res.json();
        assertEqual(body.result.tools.length, 50, '工具数量');
      });

      await test('POST /mcp tools/call 可读仓库', async () => {
        const res = await post({ jsonrpc: '2.0', id: (id += 1), method: 'tools/call', params: { name: 'github_get_repo', arguments: { repo: 'sample' } } });
        assertEqual(res.status, 200, 'status');
        const body = await res.json();
        const text = body.result.content[0].text;
        assertIncludes(text, 'octo/sample', '返回内容');
      });

      await test('非法 Origin 返回 403，localhost Origin 允许', async () => {
        const bad = await post({ jsonrpc: '2.0', id: 99, method: 'ping', params: {} }, { ...authHeaders, Origin: 'http://evil.example' });
        assertEqual(bad.status, 403, '非法 Origin');
        const ok = await post({ jsonrpc: '2.0', id: 100, method: 'ping', params: {} }, { ...authHeaders, Origin: 'http://localhost:5173' });
        assertEqual(ok.status, 200, 'localhost Origin');
      });

      await test('GET /mcp 返回 405，DELETE /mcp 返回 200，未知路径 404', async () => {
        const get = await fetch(endpoint, { method: 'GET', headers: { Authorization: `Bearer ${token}` } });
        assertEqual(get.status, 405, 'GET /mcp');
        const del = await fetch(endpoint, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
        assertEqual(del.status, 200, 'DELETE /mcp');
        const nf = await fetch(`${base}/nope`);
        assertEqual(nf.status, 404, '未知路径');
      });

      await test('非法 JSON 返回 400 / -32700', async () => {
        const res = await fetch(endpoint, { method: 'POST', headers: authHeaders, body: '{not json' });
        assertEqual(res.status, 400, 'status');
        const body = await res.json();
        assertEqual(body.error.code, -32700, 'JSON-RPC 错误码');
      });
    } finally {
      await hc.stop();
    }
  }
  await mock.stop();
}

main()
  .then(() => {
    console.log(`\n合计：通过 ${results.pass} 项，失败 ${results.fail} 项`);
    if (results.fail) {
      for (const f of results.failures) console.log(`\n\u2717 ${f.name}\n${f.err && f.err.stack ? f.err.stack : f.err}`);
      process.exitCode = 1;
    }
  })
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });