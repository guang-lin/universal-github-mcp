// universal-github-mcp 真机验收脚本（需要真实 GitHub 令牌）
// 用法：
//   set GITHUB_TOKEN=ghp_xxx   (PowerShell: $env:GITHUB_TOKEN="ghp_xxx")
//   node scripts/verify-live.mjs
// 可选：--keep（保留测试仓库）  --name <仓库名>  --owner <用户名或组织>
//
// 它作为一个真实 MCP 客户端，通过 stdio 启动 server.mjs，完整跑一遍
// 建仓库 → 批量发布 → 改文件 → 删文件 → 分支 → PR → 评审 → 合并 → Issue → 评论 → Release → 清场。

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = join(HERE, '..', 'server.mjs');

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };

if (!process.env.GITHUB_TOKEN && !process.env.GITHUB_PERSONAL_ACCESS_TOKEN && !process.env.GH_TOKEN) {
  console.error('缺少令牌：请先设置 GITHUB_TOKEN 环境变量，再运行本脚本。');
  console.error('  PowerShell:  $env:GITHUB_TOKEN = "ghp_xxxxxxxx"');
  console.error('  CMD:         set GITHUB_TOKEN=ghp_xxxxxxxx');
  console.error('  bash:        export GITHUB_TOKEN=ghp_xxxxxxxx');
  process.exit(2);
}

// ---------- 极简 MCP stdio 客户端 ----------
const child = spawn(process.execPath, [...process.execArgv, SERVER], { stdio: ['pipe', 'pipe', 'pipe'] });
const pending = new Map();
let nextId = 0;
let stdoutBuf = '';
let stderrBuf = '';

child.stdout.on('data', (d) => {
  stdoutBuf += d.toString('utf8');
  let i;
  while ((i = stdoutBuf.indexOf('\n')) >= 0) {
    const line = stdoutBuf.slice(0, i).trim();
    stdoutBuf = stdoutBuf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      p(msg);
    }
  }
});
child.stderr.on('data', (d) => { stderrBuf += d.toString('utf8'); });

function rpc(method, params) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`调用超时：${method}`)); }, 90000);
    pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: params ?? {} }) + '\n');
  });
}

let passed = 0, failed = 0;
const failures = [];

function ok(label, info) { passed++; console.log(`  \u2713 ${label}${info ? '  \u2014 ' + info : ''}`); }
function bad(label, info) { failed++; failures.push(label + (info ? ' :: ' + info : '')); console.log(`  \u2717 ${label}${info ? '  \u2014 ' + info : ''}`); }
function check(label, cond, info) { cond ? ok(label, info) : bad(label, info); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(name, args) {
  const res = await rpc('tools/call', { name, arguments: args || {} });
  if (res.error) return { ok: false, text: `JSON-RPC 错误 ${res.error.code}: ${res.error.message}`, data: null };
  const text = (res.result?.content || []).map((c) => c.text || '').join('\n');
  const isErr = Boolean(res.result?.isError) || text.startsWith('\u274c');
  let data = null;
  if (!isErr) { try { data = JSON.parse(text); } catch { data = null; } }
  return { ok: !isErr, text, data };
}

function fail(msg) {
  console.error('\n\u274c \u4e2d\u9014\u5931\u8d25\uff1a' + msg);
  console.error('\n--- \u670d\u52a1\u5668 stderr \u6700\u540e 2000 \u5b57\u7b26 ---\n' + stderrBuf.slice(-2000));
}

let repo = null;      // 完整 owner/name
let ownerLogin = null;
let createdRepo = false;
let keep = flag('--keep');

try {
  console.log('\n[0] \u534f\u8bae\u63e1\u624b');
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'verify-live', version: '1.0.0' } });
  check('initialize', Boolean(init.result?.serverInfo), JSON.stringify(init.result?.serverInfo));
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

  console.log('\n[1] \u8eab\u4efd\u4e0e\u9274\u6743');
  const me = await call('github_get_me', {});
  if (!me.ok) { fail('\u65e0\u6cd5\u83b7\u53d6\u8eab\u4efd\uff08\u4ee4\u724c\u65e0\u6548\u6216\u7f51\u7edc\u4e0d\u901a\uff09\uff1a' + me.text); process.exitCode = 1; child.kill(); process.exit(1); }
  ownerLogin = me.data?.login;
  check('github_get_me 已认证', me.data?.authenticated === true && Boolean(ownerLogin), '\u767b\u5f55\u540d\uff1a' + ownerLogin);
  console.log('     token scopes\uff1a' + (me.data?.scopes ?? '(\u672a\u8fd4\u56de\uff0cfine-grained token \u4e0d\u5e26 scopes)'));
  const scopes = String(me.data?.scopes ?? '');
  if (scopes && !/repo/.test(scopes) && !/public_repo/.test(scopes)) {
    console.log('     \u26a0 \u770b\u4e0d\u5230 repo \u6743\u9650\uff0c\u540e\u7eed\u5199\u64cd\u4f5c\u53ef\u80fd\u4f1a\u56e0\u6743\u9650\u4e0d\u8db3\u5931\u8d25\u3002');
  }
  const rl = await call('github_get_rate_limit', {});
  check('github_get_rate_limit', rl.ok, '\u5269\u4f59 ' + (rl.data?.core?.remaining ?? '?') + '/' + (rl.data?.core?.limit ?? '?'));

  console.log('\n[2] \u5efa\u4e34\u65f6\u6d4b\u8bd5\u4ed3\u5e93');
  const repoName = opt('--name', `universal-github-mcp-verify-${Date.now().toString(36)}`);
  const ownerArg = opt('--owner', null);
  const createArgs = { name: repoName, private: true, auto_init: true, description: 'universal-github-mcp \u81ea\u52a8\u9a8c\u6536\u4ed3\u5e93\uff0c\u53ef\u5220' };
  if (ownerArg && ownerArg !== ownerLogin) createArgs.org = ownerArg;
  const cr = await call('github_create_repo', createArgs);
  if (!cr.ok) {
    fail('\u521b\u5efa\u4ed3\u5e93\u5931\u8d25\uff1a' + cr.text + '\n\u5e38\u89c1\u539f\u56e0\uff1atoken \u7f3a repo / Administration \u6743\u9650\uff1b\u7ec4\u7ec7\u4ed3\u5e93\u672a\u5b8c\u6210 SSO \u6388\u6743\uff1bfine-grained token \u672a\u5728\u8be5 Resource owner \u4e0b\u6388\u6743\u3002');
    process.exitCode = 1; child.kill(); process.exit(1);
  }
  createdRepo = true;
  repo = cr.data?.full_name || `${createArgs.org || ownerLogin}/${repoName}`;
  check('github_create_repo', Boolean(cr.data?.full_name || createdRepo), repo);
  console.log('     \u6d4b\u8bd5\u4ed3\u5e93\uff1ahttps://github.com/' + repo + '  (\u79c1\u6709\uff0c\u7ed3\u675f\u540e\u81ea\u52a8\u5220\u9664)');

  const gr = await call('github_get_repo', { repo });
  check('github_get_repo', gr.ok, '\u9ed8\u8ba4\u5206\u652f\uff1a' + gr.data?.default_branch);
  const base = gr.data?.default_branch || 'main';

  console.log('\n[3] \u6279\u91cf\u53d1\u5e03 github_push_files\uff08\u53d1\u5e03\u6838\u5fc3\uff09');
  const push1 = await call('github_push_files', {
    repo,
    message: 'feat: \u9996\u6b21\u6279\u91cf\u53d1\u5e03\u6d4b\u8bd5',
    files: [
      { path: 'README.md', content: '# verify-live\n\n\u8fd9\u662f github_push_files \u5199\u5165\u7684 README\u3002\n' },
      { path: 'src/app.js', content: 'export const hello = () => "hello from universal-github-mcp";\n' },
      { path: '\u4e2d\u6587\u76ee\u5f55/\u8bf4\u660e.md', content: '\u4e2d\u6587\u8def\u5f84\u4e5f\u8981\u80fd\u5199\u5165\u3002\n' },
      { path: 'scripts/run.sh', content: '#!/bin/sh\necho hi\n', mode: '100755' },
    ],
  });
  check('github_push_files \u591a\u6587\u4ef6\u4e00\u6b21\u63d0\u4ea4', push1.ok, push1.ok ? '\u63d0\u4ea4 ' + (push1.data?.commit_sha || push1.data?.commit || '').toString().slice(0, 10) : push1.text.slice(0, 200));

  const commits1 = await call('github_list_commits', { repo, per_page: 10 });
  check('\u53ea\u591a\u4e86\u4e00\u4e2a commit', commits1.ok && commits1.data?.count === 2, '\u5f53\u524d\u63d0\u4ea4\u6570\uff1a' + commits1.data?.count);

  const f1 = await call('github_get_file', { repo, path: 'README.md' });
  check('\u8bfb\u56de README.md \u5185\u5bb9\u4e00\u81f4', f1.ok && String(f1.data?.content || '').includes('github_push_files'), (f1.data?.content || '').split('\n')[0]);
  const f2 = await call('github_get_file', { repo, path: '\u4e2d\u6587\u76ee\u5f55/\u8bf4\u660e.md' });
  check('\u4e2d\u6587\u8def\u5f84\u6587\u4ef6\u5199\u5165\u6210\u529f', f2.ok, f2.ok ? '\u5df2\u8bfb\u56de' : f2.text.slice(0, 160));

  console.log('\n[4] \u6539\u6587\u4ef6 + \u5220\u6587\u4ef6\uff08\u540c\u4e00\u4e2a commit\uff09');
  const push2 = await call('github_push_files', {
    repo,
    message: 'chore: \u6539 README \u5e76\u5220\u6389 src/app.js',
    files: [{ path: 'README.md', content: '# verify-live\n\n\u7b2c\u4e8c\u7248\u3002\n' }],
    deletions: ['src/app.js'],
  });
  check('github_push_files \u6539+\u5220\u5408\u5e76\u63d0\u4ea4', push2.ok, push2.ok ? '\u5df2\u63d0\u4ea4' : push2.text.slice(0, 200));
  const gone = await call('github_get_file', { repo, path: 'src/app.js' });
  check('\u5df2\u5220\u9664\u7684 src/app.js \u8bfb\u4e0d\u5230\u4e86', !gone.ok, gone.ok ? '\u5c45\u7136\u8fd8\u5728' : '\u7b26\u5408\u9884\u671f\uff08' + gone.text.slice(0, 60).replace(/\n/g, ' ') + '\uff09');

  console.log('\n[5] \u5206\u652f \u2192 \u6539\u52a8 \u2192 \u5bf9\u6bd4');
  const br = await call('github_create_branch', { repo, branch: 'feature/verify', from: base });
  check('github_create_branch', br.ok, br.ok ? 'feature/verify' : br.text.slice(0, 160));
  const push3 = await call('github_push_files', {
    repo, branch: 'feature/verify', message: 'feat: \u5728\u5206\u652f\u4e0a\u65b0\u589e\u529f\u80fd',
    files: [{ path: 'src/new-feature.js', content: 'export const feature = true;\n' }],
  });
  check('github_push_files \u5199\u5230\u5206\u652f', push3.ok, push3.ok ? '\u5df2\u63a8\u9001' : push3.text.slice(0, 200));
  const cmp = await call('github_compare', { repo, base, head: 'feature/verify' });
  check('github_compare \u770b\u5230\u5dee\u5f02', cmp.ok && (cmp.data?.ahead_by ?? 0) >= 1, 'ahead_by=' + cmp.data?.ahead_by);

  console.log('\n[6] Pull Request \u2192 \u8bc4\u5ba1 \u2192 \u5408\u5e76');
  const pr = await call('github_create_pull_request', { repo, title: 'verify: \u6d4b\u8bd5 PR', head: 'feature/verify', base, body: '\u81ea\u52a8\u9a8c\u6536\u7528\u7684 PR\u3002' });
  check('github_create_pull_request', pr.ok, pr.ok ? '#' + pr.data?.number : pr.text.slice(0, 200));
  const prNum = pr.data?.number;
  if (prNum) {
    const files = await call('github_list_pr_files', { repo, pull_number: prNum });
    check('github_list_pr_files', files.ok && (files.data?.count ?? 0) >= 1, 'files=' + files.data?.count);
    const rev = await call('github_create_pr_review', { repo, pull_number: prNum, event: 'COMMENT', body: '\u81ea\u52a8\u9a8c\u6536\uff1a\u6d4b\u8bd5\u8bc4\u5ba1' });
    check('github_create_pr_review(COMMENT)', rev.ok, rev.ok ? '\u5df2\u63d0\u4ea4' : rev.text.slice(0, 200));
    const mg = await call('github_merge_pull_request', { repo, pull_number: prNum, merge_method: 'squash' });
    check('github_merge_pull_request(squash)', mg.ok, mg.ok ? 'merged=' + mg.data?.merged : mg.text.slice(0, 200));
    const merged = await call('github_get_file', { repo, path: 'src/new-feature.js' });
    check('\u5408\u5e76\u540e\u4e3b\u5e72\u7ebf\u6709\u4e86\u65b0\u6587\u4ef6', merged.ok, merged.ok ? '\u5df2\u8bfb\u53d6' : merged.text.slice(0, 160));
  }

  console.log('\n[7] Issue / \u8bc4\u8bba / \u6807\u7b7e');
  const lb = await call('github_create_label', { repo, name: 'verify', color: '0e8a16', description: '\u81ea\u52a8\u9a8c\u6536\u6807\u7b7e' });
  check('github_create_label', lb.ok, lb.ok ? 'verify' : lb.text.slice(0, 160));
  const iss = await call('github_create_issue', { repo, title: '\u81ea\u52a8\u9a8c\u6536 Issue', body: '\u7531 verify-live.mjs \u521b\u5efa\u3002', labels: ['verify'] });
  check('github_create_issue', iss.ok, iss.ok ? '#' + iss.data?.number : iss.text.slice(0, 200));
  const issNum = iss.data?.number;
  if (issNum) {
    const cm = await call('github_add_issue_comment', { repo, issue_number: issNum, body: '\u7b2c\u4e00\u6761\u8bc4\u8bba' });
    check('github_add_issue_comment', cm.ok, cm.ok ? 'id=' + cm.data?.id : cm.text.slice(0, 200));
    const cid = cm.data?.id;
    const up = await call('github_update_issue', { repo, issue_number: issNum, state: 'closed' });
    check('github_update_issue(\u5173\u95ed)', up.ok, up.ok ? 'state=' + up.data?.state : up.text.slice(0, 200));
    // GitHub 的 Issue 列表有秒级延迟：刚 PATCH 完立刻查，可能还看不到刚关闭的那条，所以轮询几次再断言
    let ls = await call('github_list_issues', { repo, state: 'closed' });
    for (let i = 0; i < 10 && !(ls.ok && ls.data?.count >= 1); i++) {
      await sleep(2000);
      ls = await call('github_list_issues', { repo, state: 'closed' });
    }
    check('github_list_issues(\u5df2\u5173\u95ed)', ls.ok && ls.data?.count >= 1, 'count=' + ls.data?.count);
    if (cid) {
      const noConfirm = await call('github_delete_comment', { repo, comment_id: cid });
      check('\u5220\u8bc4\u8bba\u4e0d\u4f20 confirm \u5e94\u88ab\u62d2', !noConfirm.ok, noConfirm.text.slice(0, 80).replace(/\n/g, ' '));
      const dc = await call('github_delete_comment', { repo, comment_id: cid, confirm: true });
      check('github_delete_comment(confirm=true)', dc.ok, dc.ok ? '\u5df2\u5220\u9664' : dc.text.slice(0, 160));
    }
  }

  console.log('\n[8] Release / Tag');
  const rel = await call('github_create_release', { repo, tag_name: 'v0.0.1-verify', name: 'v0.0.1-verify', body: '\u81ea\u52a8\u9a8c\u6536\u7528 Release\u3002' });
  check('github_create_release', rel.ok, rel.ok ? rel.data?.html_url || 'v0.0.1-verify' : rel.text.slice(0, 200));
  const tags = await call('github_list_tags', { repo });
  check('github_list_tags \u5305\u542b\u65b0 tag', tags.ok, 'tags=' + tags.data?.count);
  const latest = await call('github_get_latest_release', { repo });
  check('github_get_latest_release', latest.ok && latest.data?.tag_name === 'v0.0.1-verify', 'tag=' + latest.data?.tag_name);

  console.log('\n[9] Actions \u53ea\u8bfb\u63a2\u4fa7');
  const wf = await call('github_list_workflows', { repo });
  check('github_list_workflows', wf.ok, 'workflows=' + (wf.data?.count ?? 0) + '\uff08\u65b0\u4ed3\u5e93\u4e3a 0 \u5c5e\u6b63\u5e38\uff09');

  console.log('\n[10] \u5220\u5206\u652f');
  const dbr = await call('github_delete_branch', { repo, branch: 'feature/verify', confirm: true });
  check('github_delete_branch(confirm=true)', dbr.ok, dbr.ok ? '\u5df2\u5220\u9664' : dbr.text.slice(0, 200));
} catch (e) {
  fail(e?.stack || String(e));
  process.exitCode = 1;
} finally {
  if (createdRepo && repo) {
    if (keep) {
      console.log('\n\u4fdd\u7559\u6d4b\u8bd5\u4ed3\u5e93\uff08--keep\uff09\uff1ahttps://github.com/' + repo);
    } else {
      console.log('\n[\u6e05\u573a] \u5220\u9664\u6d4b\u8bd5\u4ed3\u5e93 ' + repo);
      let del = await call('github_delete_repo', { repo, confirm: true });
      if (del.ok) ok('github_delete_repo(confirm=true)', '\u5df2\u5220\u9664');
      else bad('github_delete_repo', del.text.slice(0, 200));
      // 删除失败时多半是 token 缺 Administration:write，给出手动清理方式
      if (!del.ok) console.log('    \u8bf7\u624b\u52a8\u5220\u9664\uff1ahttps://github.com/' + repo + '/settings');
    }
  }
  child.kill();
  console.log('\n' + '='.repeat(52));
  console.log(`\u5408\u8ba1\uff1a\u901a\u8fc7 ${passed} \u9879\uff0c\u5931\u8d25 ${failed} \u9879`);
  if (failed) { console.log('\u5931\u8d25\u9879\uff1a'); failures.forEach((f) => console.log('  - ' + f)); process.exitCode = 1; }
  console.log('='.repeat(52));
}