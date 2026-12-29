/**
 * 内存 GitHub REST API 模拟服务（仅用于离线测试，不联网、不需要 token）。
 *
 * 用法：
 *   import { createMockGitHub } from './mock-github.mjs';
 *   const mock = await createMockGitHub();          // 自动 start()，返回 { url, state, stop() }
 *   ...
 *   await mock.stop();
 *
 * 覆盖范围：/user、/rate_limit、仓库 CRUD、Git Data（blob/tree/commit/ref）、contents 读写、
 * branches、commits、compare、issues、comments、labels、milestones、pulls、reviews、releases、
 * tags、actions、search。
 */

import http from 'node:http';
import { createHash } from 'node:crypto';

const sha1 = (input) => createHash('sha1').update(input).digest('hex');
const nowIso = () => new Date().toISOString();
let commitSeq = 0;

function createRepo(state, owner, name, extra = {}) {
  const full = `${owner}/${name}`;
  const repo = {
    owner: owner,
    name,
    full_name: full,
    description: extra.description ?? null,
    private: Boolean(extra.private),
    visibility: extra.private ? 'private' : 'public',
    default_branch: extra.default_branch || 'main',
    homepage: extra.homepage || '',
    language: 'JavaScript',
    topics: [],
    stargazers_count: 0,
    forks_count: 0,
    open_issues_count: 0,
    archived: false,
    size: 0,
    license: null,
    permissions: { admin: true, push: true, pull: true },
    has_issues: true,
    has_wiki: true,
    allow_squash_merge: true,
    allow_merge_commit: true,
    allow_rebase_merge: true,
    delete_branch_on_merge: false,
    created_at: nowIso(),
    updated_at: nowIso(),
    pushed_at: nowIso(),
    html_url: `https://github.com/${full}`,
    git: { commits: new Map(), trees: new Map(), blobs: new Map(), refs: new Map(), tags: new Map() },
    issues: [],
    pulls: [],
    comments: [],
    reviews: [],
    labels: [
      { name: 'bug', color: 'd73a4a', description: "Something isn't working" },
      { name: 'enhancement', color: 'a2eeef', description: 'New feature or request' },
    ],
    milestones: [{ number: 1, title: 'v1', state: 'open', description: null, due_on: null, open_issues: 0, closed_issues: 0 }],
    releases: [],
    workflows: [{ id: 100, name: 'CI', path: '.github/workflows/ci.yml', state: 'active' }],
    runs: [],
    jobs: new Map(),
    seq: { issue: 0, comment: 0, label: 100, release: 0, run: 7000, job: 8000, review: 0 },
  };
  state.repos.set(full.toLowerCase(), repo);
  if (extra.init !== false) {
    const files = {};
    files['README.md'] = `# ${name}\n\n${extra.description || 'demo repo'}\n`;
    seedCommit(repo, files, 'Initial commit');
  }
  return repo;
}

// ---------- Git 数据模型 ----------

function makeBlob(repo, content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  const sha = sha1(buf);
  repo.git.blobs.set(sha, buf);
  return sha;
}

/** entries: Map<path, {sha, mode}> */
function makeTree(repo, entries) {
  const obj = {};
  for (const path of [...entries.keys()].sort()) {
    const e = entries.get(path);
    obj[path] = { sha: e.sha, mode: e.mode || '100644' };
  }
  const sha = sha1(JSON.stringify(obj));
  const stored = new Map();
  for (const [path, e] of Object.entries(obj)) stored.set(path, { sha: e.sha, mode: e.mode });
  repo.git.trees.set(sha, stored);
  return sha;
}

function makeCommit(repo, { tree, parents = [], message, author, committer }) {
  commitSeq += 1;
  const date = nowIso();
  const a = { name: author?.name || 'Octo Cat', email: author?.email || 'octo@example.com', date };
  const c = { name: committer?.name || a.name, email: committer?.email || a.email, date };
  const sha = sha1(JSON.stringify({ tree, parents, message, date, n: commitSeq }));
  const commit = { sha, message, tree, parents: parents.slice(), author: a, committer: c, html_url: `https://github.com/${repo.full_name}/commit/${sha}` };
  repo.git.commits.set(sha, commit);
  return commit;
}

function seedCommit(repo, files, message = 'Initial commit') {
  const entries = new Map();
  for (const [path, content] of Object.entries(files)) entries.set(path, { sha: makeBlob(repo, content), mode: '100644' });
  const tree = makeTree(repo, entries);
  const commit = makeCommit(repo, { tree, parents: [], message });
  repo.git.refs.set(repo.default_branch, commit.sha);
  repo.updated_at = nowIso();
  repo.pushed_at = repo.updated_at;
  return commit;
}

function headOf(repo, branch) {
  const sha = repo.git.refs.get(branch);
  return sha ? repo.git.commits.get(sha) : null;
}

function resolveCommit(repo, ref) {
  if (!ref) return headOf(repo, repo.default_branch);
  if (repo.git.commits.has(ref)) return repo.git.commits.get(ref);
  if (repo.git.refs.has(ref)) return repo.git.commits.get(repo.git.refs.get(ref));
  if (repo.git.tags.has(ref)) return repo.git.commits.get(repo.git.tags.get(ref));
  for (const [sha, commit] of repo.git.commits) if (sha.startsWith(ref)) return commit;
  return null;
}

function filesOf(repo, commit) {
  if (!commit) return new Map();
  const tree = repo.git.trees.get(commit.tree);
  return tree ? new Map(tree) : new Map();
}

/** 在指定分支上基于当前 tree 做改动并提交；mutate 接收 Map<path,{sha,mode}> 直接改 */
function commitOnBranch(repo, branch, mutate, message, identity = {}) {
  const parent = headOf(repo, branch);
  const entries = parent ? new Map(repo.git.trees.get(parent.tree)) : new Map();
  mutate(entries);
  const tree = makeTree(repo, entries);
  const commit = makeCommit(repo, { tree, parents: parent ? [parent.sha] : [], message, author: identity.author, committer: identity.committer });
  repo.git.refs.set(branch, commit.sha);
  repo.updated_at = nowIso();
  repo.pushed_at = repo.updated_at;
  return commit;
}

function commitJson(repo, c) {
  return {
    sha: c.sha,
    commit: { message: c.message, author: c.author, committer: c.committer, tree: { sha: c.tree } },
    parents: c.parents.map((sha) => ({ sha })),
    html_url: c.html_url,
    author: { login: 'octo' },
    committer: { login: 'octo' },
  };
}

function makePatch(oldLines, newLines) {
  const lines = [`@@ -1,${oldLines.length} +1,${newLines.length} @@`];
  for (const l of oldLines) lines.push(`-${l}`);
  for (const l of newLines) lines.push(`+${l}`);
  return lines.join('\n');
}

function diffTrees(repo, baseTreeSha, headTreeSha) {
  const before = baseTreeSha ? repo.git.trees.get(baseTreeSha) || new Map() : new Map();
  const after = headTreeSha ? repo.git.trees.get(headTreeSha) || new Map() : new Map();
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort();
  const files = [];
  for (const filename of paths) {
    const a = before.get(filename);
    const b = after.get(filename);
    if (a && b && a.sha === b.sha && a.mode === b.mode) continue;
    const oldText = a ? repo.git.blobs.get(a.sha).toString('utf8') : null;
    const newText = b ? repo.git.blobs.get(b.sha).toString('utf8') : null;
    const oldLines = oldText === null ? [] : oldText.split('\n');
    const newLines = newText === null ? [] : newText.split('\n');
    let status = 'modified';
    let additions = newLines.length;
    let deletions = oldLines.length;
    if (!a) { status = 'added'; deletions = 0; }
    else if (!b) { status = 'removed'; additions = 0; }
    files.push({ filename, status, additions, deletions, changes: additions + deletions, sha: (b || a).sha, patch: makePatch(oldLines, newLines) });
  }
  return files;
}

function ancestorChain(repo, sha) {
  const out = [];
  const seen = new Set();
  let cursor = sha;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const commit = repo.git.commits.get(cursor);
    if (!commit) break;
    out.push(commit);
    cursor = commit.parents[0] || null;
  }
  return out;
}

function mergeBase(repo, a, b) {
  const ancestors = new Set(ancestorChain(repo, a).map((c) => c.sha));
  for (const commit of ancestorChain(repo, b)) if (ancestors.has(commit.sha)) return commit.sha;
  return null;
}

function commitsBetween(repo, baseSha, headSha) {
  const baseAncestors = new Set(ancestorChain(repo, baseSha).map((c) => c.sha));
  const list = ancestorChain(repo, headSha).filter((c) => !baseAncestors.has(c.sha));
  return list.reverse();
}
// ---------- 各种 JSON 视图 ----------

function repoJson(repo) {
  return {
    id: sha1(repo.full_name).slice(0, 8),
    name: repo.name,
    full_name: repo.full_name,
    owner: { login: repo.owner, type: 'User' },
    description: repo.description,
    private: repo.private,
    visibility: repo.visibility,
    default_branch: repo.default_branch,
    homepage: repo.homepage,
    language: repo.language,
    topics: repo.topics,
    stargazers_count: repo.stargazers_count,
    forks_count: repo.forks_count,
    open_issues_count: repo.open_issues_count,
    archived: repo.archived,
    size: repo.size,
    license: repo.license,
    permissions: repo.permissions,
    created_at: repo.created_at,
    updated_at: repo.updated_at,
    pushed_at: repo.pushed_at,
    html_url: repo.html_url,
    has_issues: repo.has_issues,
    has_wiki: repo.has_wiki,
  };
}

function labelRef(repo, name) {
  let label = repo.labels.find((l) => l.name === name);
  if (!label) {
    label = { name, color: 'ededed', description: null };
    repo.labels.push(label);
  }
  return { name: label.name, color: label.color, description: label.description };
}

function createIssueRecord(repo, body) {
  const number = (repo.seq.issue += 1);
  const ts = nowIso();
  const issue = {
    number,
    title: body.title,
    state: 'open',
    state_reason: null,
    user: { login: 'octo' },
    labels: (body.labels || []).map((n) => labelRef(repo, n)),
    assignees: (body.assignees || []).map((l) => ({ login: l })),
    milestone: body.milestone ? repo.milestones.find((m) => m.number === Number(body.milestone)) || null : null,
    comments: 0,
    created_at: ts,
    updated_at: ts,
    closed_at: null,
    html_url: `https://github.com/${repo.full_name}/issues/${number}`,
    body: body.body ?? '',
  };
  repo.issues.push(issue);
  if (issue.state === 'open') repo.open_issues_count += 1;
  return issue;
}

function issueJson(repo, issue) {
  return {
    id: sha1(`${repo.full_name}#${issue.number}`).slice(0, 8),
    number: issue.number,
    title: issue.title,
    state: issue.state,
    state_reason: issue.state_reason,
    user: issue.user,
    labels: issue.labels,
    assignees: issue.assignees,
    milestone: issue.milestone,
    comments: issue.comments,
    created_at: issue.created_at,
    updated_at: issue.updated_at,
    closed_at: issue.closed_at,
    html_url: issue.html_url,
    body: issue.body,
  };
}

function pullAsIssue(repo, pr) {
  return {
    id: sha1(`${repo.full_name}#${pr.number}`).slice(0, 8),
    number: pr.number,
    title: pr.title,
    state: pr.state,
    user: pr.user,
    labels: [],
    assignees: [],
    milestone: null,
    comments: pr.comments || 0,
    created_at: pr.created_at,
    updated_at: pr.updated_at,
    closed_at: pr.closed_at || null,
    html_url: `https://github.com/${repo.full_name}/pull/${pr.number}`,
    body: pr.body ?? '',
    pull_request: { url: `https://api.github.com/repos/${repo.full_name}/pulls/${pr.number}` },
  };
}

function pullJson(repo, pr) {
  return {
    id: sha1(`pr-${repo.full_name}#${pr.number}`).slice(0, 8),
    number: pr.number,
    title: pr.title,
    state: pr.state,
    draft: pr.draft,
    merged: pr.merged,
    mergeable: pr.merged ? null : true,
    merged_at: pr.merged_at,
    user: pr.user,
    head: { ref: pr.head.ref, sha: pr.head.sha, label: `${repo.owner}:${pr.head.ref}` },
    base: { ref: pr.base.ref, sha: pr.base.sha },
    comments: pr.comments || 0,
    commits: pr.commits || 0,
    additions: pr.additions || 0,
    deletions: pr.deletions || 0,
    changed_files: pr.changed_files || 0,
    created_at: pr.created_at,
    updated_at: pr.updated_at,
    closed_at: pr.closed_at || null,
    html_url: `https://github.com/${repo.full_name}/pull/${pr.number}`,
    body: pr.body ?? '',
    requested_reviewers: (pr.requested_reviewers || []).map((login) => ({ login })),
  };
}

function reviewJson(repo, r) {
  return {
    id: r.id,
    user: { login: r.user },
    state: r.state,
    body: r.body ?? '',
    submitted_at: r.submitted_at,
    html_url: `https://github.com/${repo.full_name}/pull/${r.pull_number}#pullrequestreview-${r.id}`,
  };
}

function releaseJson(repo, r) {
  return {
    id: r.id,
    tag_name: r.tag_name,
    name: r.name,
    draft: r.draft,
    prerelease: r.prerelease,
    target_commitish: r.target_commitish,
    author: { login: 'octo' },
    created_at: r.created_at,
    published_at: r.published_at,
    html_url: `https://github.com/${repo.full_name}/releases/tag/${encodeURIComponent(r.tag_name)}`,
    body: r.body ?? '',
    assets: [],
  };
}

function runJson(repo, run) {
  return {
    id: run.id,
    name: run.name,
    display_title: run.display_title,
    event: run.event,
    status: run.status,
    conclusion: run.conclusion,
    workflow_id: run.workflow_id,
    run_number: run.run_number,
    head_branch: run.head_branch,
    head_sha: run.head_sha,
    actor: { login: 'octo' },
    created_at: run.created_at,
    updated_at: run.updated_at,
    html_url: `https://github.com/${repo.full_name}/actions/runs/${run.id}`,
  };
}

function repoOrNull(state, owner, name) {
  return state.repos.get(`${owner}/${name}`.toLowerCase()) || null;
}
// ---------- 路由处理器片段 ----------

const ok = (status, body) => ({ status, body });
const fail = (status, message, extra) => ({ status, body: { message, ...(extra || {}) } });

function refJson(repo, branch, sha) {
  return {
    ref: `refs/heads/${branch}`,
    node_id: 'mock',
    url: `https://api.github.com/repos/${repo.full_name}/git/refs/heads/${branch}`,
    object: { sha, type: 'commit', url: `https://api.github.com/repos/${repo.full_name}/git/commits/${sha}` },
  };
}

function fileEntry(repo, path, entry, commitSha) {
  const buf = repo.git.blobs.get(entry.sha) || Buffer.alloc(0);
  return {
    name: path.split('/').pop(),
    path,
    sha: entry.sha,
    size: buf.length,
    url: `https://api.github.com/repos/${repo.full_name}/contents/${path}?ref=${commitSha}`,
    html_url: `https://github.com/${repo.full_name}/blob/${commitSha}/${path}`,
    git_url: `https://api.github.com/repos/${repo.full_name}/git/blobs/${entry.sha}`,
    download_url: `https://raw.githubusercontent.com/${repo.full_name}/${commitSha}/${path}`,
    type: 'file',
    content: buf.toString('base64'),
    encoding: 'base64',
  };
}

function dirEntry(repo, path) {
  return {
    name: path.split('/').pop(),
    path,
    sha: sha1(path),
    size: 0,
    url: `https://api.github.com/repos/${repo.full_name}/contents/${path}`,
    html_url: `https://github.com/${repo.full_name}/tree/${repo.default_branch}/${path}`,
    git_url: null,
    download_url: null,
    type: 'dir',
  };
}

function contentsGet(repo, path, ref) {
  const commit = resolveCommit(repo, ref);
  if (!commit) return fail(404, `No commit found for the ref ${ref || repo.default_branch}`);
  const files = filesOf(repo, commit);
  if (path && files.has(path)) return ok(200, fileEntry(repo, path, files.get(path), commit.sha));
  const prefix = path ? `${path}/` : '';
  const children = new Map();
  for (const p of files.keys()) {
    if (!p.startsWith(prefix)) continue;
    const rest = p.slice(prefix.length);
    const idx = rest.indexOf('/');
    const name = idx === -1 ? rest : rest.slice(0, idx);
    if (!name) continue;
    if (!children.has(name)) children.set(name, { kind: idx === -1 ? 'file' : 'dir', path: prefix + name });
  }
  if (!children.size) return fail(404, 'Not Found');
  const list = [...children.values()]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((c) => (c.kind === 'file' ? fileEntry(repo, c.path, files.get(c.path), commit.sha) : dirEntry(repo, c.path)));
  return ok(200, list);
}

function contentsPut(repo, path, body) {
  if (!path) return fail(422, 'Invalid request.\n\n"path" wasn\'t supplied.');
  const branch = body.branch || repo.default_branch;
  if (!repo.git.refs.has(branch)) return fail(404, `Branch not found: ${branch}`);
  const parent = headOf(repo, branch);
  const existing = filesOf(repo, parent).get(path);
  if (existing && !body.sha) return fail(422, 'Invalid request.\n\n"sha" wasn\'t supplied.');
  if (existing && body.sha && body.sha !== existing.sha) return fail(409, `${path} does not match ${body.sha}`);
  if (!existing && body.sha) return fail(422, 'Invalid request.\n\nsha does not match any file');
  const buf = Buffer.from(String(body.content ?? ''), 'base64');
  const blobSha = makeBlob(repo, buf);
  const commit = commitOnBranch(repo, branch, (entries) => entries.set(path, { sha: blobSha, mode: existing?.mode || '100644' }), body.message || `Update ${path}`);
  const entry = fileEntry(repo, path, { sha: blobSha }, commit.sha);
  return ok(existing ? 200 : 201, { content: entry, commit: { sha: commit.sha, html_url: commit.html_url } });
}

function contentsDelete(repo, path, body) {
  const branch = body.branch || repo.default_branch;
  if (!repo.git.refs.has(branch)) return fail(404, `Branch not found: ${branch}`);
  const parent = headOf(repo, branch);
  const existing = filesOf(repo, parent).get(path);
  if (!existing) return fail(404, 'Not Found');
  if (!body.sha) return fail(422, 'Invalid request.\n\n"sha" wasn\'t supplied.');
  if (body.sha !== existing.sha) return fail(409, `${path} does not match ${body.sha}`);
  const commit = commitOnBranch(repo, branch, (entries) => entries.delete(path), body.message || `Delete ${path}`);
  return ok(200, { content: null, commit: { sha: commit.sha, html_url: commit.html_url } });
}

function createRepoApi(state, owner, body) {
  if (!body || !body.name) return fail(422, 'Repository creation failed.', { errors: [{ resource: 'Repository', field: 'name', code: 'missing_field' }] });
  if (repoOrNull(state, owner, body.name)) {
    return fail(422, 'Repository creation failed.', { errors: [{ resource: 'Repository', code: 'custom', field: 'name', message: 'name already exists on this account' }] });
  }
  const repo = createRepo(state, owner, body.name, {
    description: body.description ?? null,
    private: Boolean(body.private),
    default_branch: body.default_branch || 'main',
    homepage: body.homepage || '',
    init: body.auto_init === true,
  });
  return ok(201, repoJson(repo));
}

function createPull(repo, body) {
  const baseBranch = body.base || repo.default_branch;
  const headBranch = body.head;
  if (!headBranch) return fail(422, 'Validation Failed', { errors: [{ resource: 'PullRequest', field: 'head', code: 'missing_field' }] });
  if (!repo.git.refs.has(headBranch)) return fail(422, 'Validation Failed', { errors: [{ resource: 'PullRequest', field: 'head', code: 'invalid' }] });
  if (!repo.git.refs.has(baseBranch)) return fail(422, 'Validation Failed', { errors: [{ resource: 'PullRequest', field: 'base', code: 'invalid' }] });
  const headCommit = headOf(repo, headBranch);
  const baseCommit = headOf(repo, baseBranch);
  const baseSha = mergeBase(repo, baseCommit.sha, headCommit.sha);
  if (baseSha === headCommit.sha) return fail(422, 'Validation Failed', { errors: [{ resource: 'PullRequest', message: 'No commits between ' + baseBranch + ' and ' + headBranch }] });
  const number = (repo.seq.issue += 1);
  const ts = nowIso();
  const files = diffTrees(repo, baseCommit.tree, headCommit.tree);
  const pr = {
    number,
    title: body.title,
    state: 'open',
    draft: Boolean(body.draft),
    merged: false,
    merged_at: null,
    user: { login: 'octo' },
    head: { ref: headBranch, sha: headCommit.sha },
    base: { ref: baseBranch, sha: baseCommit.sha },
    body: body.body ?? '',
    comments: 0,
    commits: commitsBetween(repo, baseCommit.sha, headCommit.sha).length,
    additions: files.reduce((n, f) => n + f.additions, 0),
    deletions: files.reduce((n, f) => n + f.deletions, 0),
    changed_files: files.length,
    created_at: ts,
    updated_at: ts,
    closed_at: null,
    requested_reviewers: [],
  };
  repo.pulls.push(pr);
  return ok(201, pullJson(repo, pr));
}
// ---------- 总路由 ----------

function route(state, req) {
  const { method, seg, query, body } = req;
  const b = body && typeof body === 'object' ? body : {};

  // ===== 账号 =====
  if (seg[0] === 'user' && seg.length === 1 && method === 'GET') {
    if (!req.authenticated) return fail(401, 'Requires authentication');
    return ok(200, { login: state.login, id: 1, name: 'Octo Cat', email: null, html_url: `https://github.com/${state.login}`, company: null, public_repos: state.repos.size, type: 'User' });
  }
  if (seg[0] === 'rate_limit' && method === 'GET') {
    const reset = Math.floor(Date.now() / 1000) + 3600;
    const mk = (limit) => ({ limit, remaining: state.remaining, reset, used: limit - state.remaining });
    return ok(200, { resources: { core: mk(5000), search: mk(30), graphql: mk(5000) } });
  }
  if (seg[0] === 'user' && seg[1] === 'repos' && seg.length === 2) {
    if (method === 'GET') {
      if (!req.authenticated) return fail(401, 'Requires authentication');
      let repos = [...state.repos.values()];
      if (query.visibility && query.visibility !== 'all') repos = repos.filter((r) => r.visibility === query.visibility);
      return ok(200, repos.map(repoJson));
    }
    if (method === 'POST') {
      if (!req.authenticated) return fail(401, 'Requires authentication');
      return createRepoApi(state, state.login, b);
    }
  }
  if (seg[0] === 'users' && seg[2] === 'repos' && seg.length === 3 && method === 'GET') {
    const owner = seg[1];
    const repos = [...state.repos.values()].filter((r) => r.owner === owner && r.visibility === 'public');
    return ok(200, repos.map(repoJson));
  }
  if (seg[0] === 'orgs' && seg[2] === 'repos' && seg.length === 3 && method === 'POST') {
    if (!req.authenticated) return fail(401, 'Requires authentication');
    return createRepoApi(state, seg[1], b);
  }

  // ===== 搜索 =====
  if (seg[0] === 'search' && seg[1] === 'repositories' && method === 'GET') {
    const q = String(query.q || '').toLowerCase();
    const terms = q.split(/\s+/).filter((t) => t && !t.includes(':'));
    const items = [...state.repos.values()]
      .filter((r) => r.visibility === 'public')
      .filter((r) => !terms.length || terms.some((t) => r.full_name.toLowerCase().includes(t) || String(r.description || '').toLowerCase().includes(t)))
      .map(repoJson);
    return ok(200, { total_count: items.length, incomplete_results: false, items });
  }
  if (seg[0] === 'search' && seg[1] === 'code' && method === 'GET') {
    if (!req.authenticated) return fail(401, 'Requires authentication');
    return ok(200, { total_count: 0, incomplete_results: false, items: [] });
  }
  if (seg[0] === 'search' && seg[1] === 'issues' && method === 'GET') {
    const q = String(query.q || '').toLowerCase();
    const terms = q.split(/\s+/).filter((t) => t && !t.includes(':'));
    const repoFilter = /repo:([^\s]+)/i.exec(q);
    const items = [];
    for (const repo of state.repos.values()) {
      if (repoFilter && repo.full_name.toLowerCase() !== repoFilter[1].toLowerCase()) continue;
      for (const issue of repo.issues) {
        const hay = `${issue.title} ${issue.body}`.toLowerCase();
        if (!terms.length || terms.some((t) => hay.includes(t))) items.push(issueJson(repo, issue));
      }
    }
    return ok(200, { total_count: items.length, incomplete_results: false, items });
  }

  // ===== 仓库 =====
  if (seg[0] !== 'repos' || seg.length < 3) return null;
  const repo = repoOrNull(state, seg[1], seg[2]);
  if (!repo) return fail(404, 'Not Found');
  const r = seg.slice(3);

  if (r.length === 0) {
    if (method === 'GET') return ok(200, repoJson(repo));
    if (method === 'PATCH') {
      for (const key of ['name', 'description', 'homepage', 'private', 'archived', 'default_branch', 'has_issues', 'has_wiki', 'allow_squash_merge', 'allow_merge_commit', 'allow_rebase_merge', 'delete_branch_on_merge']) {
        if (b[key] !== undefined) repo[key] = b[key];
      }
      if (b.private !== undefined) repo.visibility = b.private ? 'private' : 'public';
      repo.updated_at = nowIso();
      return ok(200, repoJson(repo));
    }
    if (method === 'DELETE') {
      state.repos.delete(repo.full_name.toLowerCase());
      return ok(204, null);
    }
    return null;
  }

  if (r[0] === 'branches' && r.length === 1 && method === 'GET') {
    const branches = [...repo.git.refs.entries()].map(([name, sha]) => ({ name, commit: { sha }, protected: name === repo.default_branch }));
    return ok(200, branches);
  }

  // ----- Git Data -----
  if (r[0] === 'git' && r[1] === 'ref' && r[2] === 'heads' && method === 'GET') {
    if (repo.git.refs.size === 0) return fail(409, 'Git Repository is empty.');
    const branch = r.slice(3).join('/');
    const sha = repo.git.refs.get(branch);
    if (!sha) return fail(404, 'Not Found');
    return ok(200, refJson(repo, branch, sha));
  }
  if (r[0] === 'git' && r[1] === 'refs') {
    if (r.length === 2 && method === 'POST') {
      const refName = String(b.ref || '');
      if (!refName.startsWith('refs/heads/')) return fail(422, 'Reference name must start with refs/heads/');
      const branch = refName.slice('refs/heads/'.length);
      if (repo.git.refs.has(branch)) return fail(422, 'Reference already exists');
      if (!b.sha || !repo.git.commits.has(b.sha)) return fail(422, 'Object does not exist');
      repo.git.refs.set(branch, b.sha);
      return ok(201, refJson(repo, branch, b.sha));
    }
    if (r[2] === 'heads') {
      const branch = r.slice(3).join('/');
      if (method === 'PATCH') {
        if (!repo.git.refs.has(branch)) return fail(422, 'Reference does not exist');
        if (!b.sha || !repo.git.commits.has(b.sha)) return fail(422, 'Object does not exist');
        repo.git.refs.set(branch, b.sha);
        return ok(200, refJson(repo, branch, b.sha));
      }
      if (method === 'DELETE') {
        if (!repo.git.refs.has(branch)) return fail(422, 'Reference does not exist');
        if (branch === repo.default_branch) return fail(422, 'Cannot delete the default branch');
        repo.git.refs.delete(branch);
        return ok(204, null);
      }
    }
    return null;
  }
  if (r[0] === 'git' && r[1] === 'blobs' && method === 'POST') {
    const buf = b.encoding === 'base64' ? Buffer.from(String(b.content ?? ''), 'base64') : Buffer.from(String(b.content ?? ''), 'utf8');
    const sha = makeBlob(repo, buf);
    return ok(201, { sha, url: `https://api.github.com/repos/${repo.full_name}/git/blobs/${sha}` });
  }
  if (r[0] === 'git' && r[1] === 'trees' && method === 'POST') {
    const entries = b.base_tree && repo.git.trees.has(b.base_tree) ? new Map(repo.git.trees.get(b.base_tree)) : new Map();
    for (const item of b.tree || []) {
      const p = String(item.path || '').replace(/^\.?\//, '');
      if (!p) continue;
      if (item.sha === null) entries.delete(p);
      else entries.set(p, { sha: item.sha, mode: item.mode || '100644' });
    }
    const sha = makeTree(repo, entries);
    return ok(201, { sha, url: `https://api.github.com/repos/${repo.full_name}/git/trees/${sha}`, truncated: false });
  }
  if (r[0] === 'git' && r[1] === 'commits' && r.length === 3 && method === 'GET') {
    const commit = resolveCommit(repo, r[2]);
    if (!commit) return fail(404, 'Not Found');
    return ok(200, commitJson(repo, commit));
  }
  if (r[0] === 'git' && r[1] === 'commits' && r.length === 2 && method === 'POST') {
    if (!b.tree || !repo.git.trees.has(b.tree)) return fail(422, 'Tree does not exist');
    const parents = Array.isArray(b.parents) ? b.parents : [];
    for (const p of parents) if (!repo.git.commits.has(p)) return fail(422, 'Parent does not exist');
    const commit = makeCommit(repo, { tree: b.tree, parents, message: b.message || '', author: b.author, committer: b.committer });
    return ok(201, { sha: commit.sha, tree: { sha: commit.tree }, message: commit.message, author: commit.author, committer: commit.committer, parents: parents.map((sha) => ({ sha })), html_url: commit.html_url });
  }

  // ----- contents -----
  if (r[0] === 'contents') {
    const path = r.slice(1).join('/');
    if (method === 'GET') return contentsGet(repo, path, query.ref);
    if (method === 'PUT') return contentsPut(repo, path, b);
    if (method === 'DELETE') return contentsDelete(repo, path, b);
    return null;
  }

  // ----- commits / compare -----
  if (r[0] === 'commits' && r.length === 1 && method === 'GET') {
    const commit = resolveCommit(repo, query.sha);
    if (!commit) return fail(404, 'No commit found for SHA: ' + (query.sha || ''));
    let chain = ancestorChain(repo, commit.sha);
    if (query.path) chain = chain.filter((c) => {
      const cur = filesOf(repo, c);
      const parent = c.parents[0] ? repo.git.commits.get(c.parents[0]) : null;
      const prev = filesOf(repo, parent);
      return JSON.stringify(cur.get(query.path) || null) !== JSON.stringify(prev.get(query.path) || null);
    });
    if (query.author) chain = chain.filter((c) => c.author.name.toLowerCase().includes(String(query.author).toLowerCase()) || c.author.email.includes(query.author));
    return ok(200, chain.map((c) => commitJson(repo, c)));
  }
  if (r[0] === 'commits' && r.length >= 2 && method === 'GET') {
    const ref = r.slice(1).join('/');
    const commit = resolveCommit(repo, ref);
    if (!commit) return fail(404, 'No commit found for SHA: ' + ref);
    const parent = commit.parents[0] ? repo.git.commits.get(commit.parents[0]) : null;
    const files = diffTrees(repo, parent ? parent.tree : null, commit.tree);
    const out = commitJson(repo, commit);
    out.stats = { additions: files.reduce((n, f) => n + f.additions, 0), deletions: files.reduce((n, f) => n + f.deletions, 0), total: files.reduce((n, f) => n + f.changes, 0) };
    out.files = files;
    return ok(200, out);
  }
  if (r[0] === 'compare' && method === 'GET') {
    const spec = r.slice(1).join('/');
    const idx = spec.indexOf('...');
    const baseRef = idx === -1 ? spec : spec.slice(0, idx);
    const headRef = idx === -1 ? '' : spec.slice(idx + 3);
    const baseCommit = resolveCommit(repo, baseRef);
    const headCommit = resolveCommit(repo, headRef);
    if (!baseCommit || !headCommit) return fail(404, 'Not Found');
    const mb = mergeBase(repo, baseCommit.sha, headCommit.sha);
    const ahead = commitsBetween(repo, mb, headCommit.sha);
    const behind = commitsBetween(repo, mb, baseCommit.sha);
    let status = 'diverged';
    if (!ahead.length && !behind.length) status = 'identical';
    else if (!behind.length) status = 'ahead';
    else if (!ahead.length) status = 'behind';
    const files = diffTrees(repo, (baseCommit.sha === mb ? baseCommit : repo.git.commits.get(mb)).tree, headCommit.tree);
    return ok(200, { status, ahead_by: ahead.length, behind_by: behind.length, total_commits: ahead.length, base_commit: commitJson(repo, baseCommit), merge_base_commit: commitJson(repo, repo.git.commits.get(mb)), commits: ahead.map((c) => commitJson(repo, c)), files });
  }
  // ----- issues -----
  if (r[0] === 'issues') {
    if (r[1] === 'comments' && r.length === 3) {
      const id = Number(r[2]);
      const idx = repo.comments.findIndex((cm) => cm.id === id);
      if (idx === -1) return fail(404, 'Not Found');
      if (method === 'PATCH') {
        repo.comments[idx].body = b.body ?? repo.comments[idx].body;
        repo.comments[idx].updated_at = nowIso();
        return ok(200, commentJson(repo, repo.comments[idx]));
      }
      if (method === 'DELETE') {
        repo.comments.splice(idx, 1);
        const owner = repo.issues.find((i) => i.number === id);
        if (owner) owner.comments = Math.max(0, owner.comments - 1);
        return ok(204, null);
      }
      return null;
    }
    if (r.length === 1 && method === 'GET') {
      const stateFilter = query.state || 'open';
      let items = repo.issues.map((i) => issueJson(repo, i)).concat(repo.pulls.map((p) => pullAsIssue(repo, p)));
      if (stateFilter !== 'all') items = items.filter((i) => i.state === stateFilter);
      if (query.labels) {
        const want = String(query.labels).split(',').map((s) => s.trim()).filter(Boolean);
        items = items.filter((i) => want.every((w) => i.labels.some((l) => l.name === w)));
      }
      if (query.creator) items = items.filter((i) => i.user?.login === query.creator);
      if (query.assignee) items = items.filter((i) => i.assignees.some((a) => a.login === query.assignee));
      items.sort((a, b2) => b2.number - a.number);
      return ok(200, items);
    }
    if (r.length === 1 && method === 'POST') {
      if (!b.title) return fail(422, 'Validation Failed', { errors: [{ resource: 'Issue', field: 'title', code: 'missing_field' }] });
      return ok(201, issueJson(repo, createIssueRecord(repo, b)));
    }
    if (r.length === 2) {
      const number = Number(r[1]);
      const issue = repo.issues.find((i) => i.number === number);
      const pr = repo.pulls.find((p) => p.number === number);
      if (!issue && !pr) return fail(404, 'Not Found');
      if (method === 'GET') return ok(200, issue ? issueJson(repo, issue) : pullAsIssue(repo, pr));
      if (method === 'PATCH') {
        const target = issue || pr;
        if (b.title !== undefined) target.title = b.title;
        if (b.body !== undefined) target.body = b.body;
        if (b.state !== undefined) {
          target.state = b.state;
          target.state_reason = b.state_reason ?? null;
          target.closed_at = b.state === 'closed' ? nowIso() : null;
          if (issue) repo.open_issues_count = Math.max(0, repo.open_issues_count + (b.state === 'closed' ? -1 : 1));
        }
        if (b.labels !== undefined && issue) issue.labels = b.labels.map((n) => labelRef(repo, n));
        if (b.assignees !== undefined && issue) issue.assignees = b.assignees.map((l) => ({ login: l }));
        if (b.milestone !== undefined && issue) {
          issue.milestone = b.milestone === null ? null : repo.milestones.find((m) => m.number === Number(b.milestone)) || null;
        }
        target.updated_at = nowIso();
        return ok(200, issue ? issueJson(repo, issue) : pullAsIssue(repo, pr));
      }
      return null;
    }
    if (r.length === 3 && r[2] === 'comments') {
      const number = Number(r[1]);
      const issue = repo.issues.find((i) => i.number === number);
      const pr = repo.pulls.find((p) => p.number === number);
      if (!issue && !pr) return fail(404, 'Not Found');
      if (method === 'GET') {
        return ok(200, repo.comments.filter((cm) => cm.issue_number === number).map((cm) => commentJson(repo, cm)));
      }
      if (method === 'POST') {
        if (!b.body) return fail(422, 'Validation Failed', { errors: [{ resource: 'IssueComment', field: 'body', code: 'missing_field' }] });
        const ts = nowIso();
        const comment = { id: 1000 + (repo.seq.comment += 1), issue_number: number, user: { login: 'octo' }, body: b.body, created_at: ts, updated_at: ts };
        repo.comments.push(comment);
        if (issue) issue.comments += 1; else pr.comments = (pr.comments || 0) + 1;
        return ok(201, commentJson(repo, comment));
      }
      return null;
    }
    return null;
  }

  // ----- labels / milestones -----
  if (r[0] === 'labels' && r.length === 1) {
    if (method === 'GET') return ok(200, repo.labels.map((l) => ({ ...l, id: sha1(l.name).slice(0, 8) })));
    if (method === 'POST') {
      if (!b.name) return fail(422, 'Validation Failed', { errors: [{ resource: 'Label', field: 'name', code: 'missing_field' }] });
      if (repo.labels.some((l) => l.name === b.name)) return fail(422, 'Validation Failed', { errors: [{ resource: 'Label', code: 'already_exists', field: 'name' }] });
      const label = { name: b.name, color: String(b.color || 'ededed').replace(/^#/, ''), description: b.description ?? null };
      repo.labels.push(label);
      return ok(201, { ...label, id: sha1(label.name).slice(0, 8) });
    }
    return null;
  }
  if (r[0] === 'milestones' && r.length === 1 && method === 'GET') {
    const sf = query.state || 'open';
    const ms = repo.milestones.filter((m) => sf === 'all' || m.state === sf);
    return ok(200, ms.map((m) => ({ ...m, id: sha1(m.title).slice(0, 8), html_url: `https://github.com/${repo.full_name}/milestone/${m.number}` })));
  }

  // ----- pulls -----
  if (r[0] === 'pulls') {
    if (r.length === 1 && method === 'GET') {
      const sf = query.state || 'open';
      let items = repo.pulls.slice();
      if (sf !== 'all') items = items.filter((p) => p.state === sf);
      if (query.base) items = items.filter((p) => p.base.ref === query.base);
      if (query.head) {
        const wantHead = String(query.head).includes(':') ? String(query.head).split(':')[1] : String(query.head);
        items = items.filter((p) => p.head.ref === wantHead);
      }
      items.sort((a, b2) => b2.number - a.number);
      return ok(200, items.map((p) => pullJson(repo, p)));
    }
    if (r.length === 1 && method === 'POST') return createPull(repo, b);
    if (r.length === 2) {
      const pr = repo.pulls.find((p) => p.number === Number(r[1]));
      if (!pr) return fail(404, 'Not Found');
      if (method === 'GET') return ok(200, pullJson(repo, pr));
      if (method === 'PATCH') {
        for (const key of ['title', 'body', 'state', 'base']) {
          if (b[key] !== undefined && key !== 'base') pr[key] = b[key];
        }
        if (b.state === 'closed') pr.closed_at = nowIso();
        if (b.base !== undefined) {
          if (!repo.git.refs.has(b.base)) return fail(422, 'Validation Failed', { errors: [{ resource: 'PullRequest', field: 'base', code: 'invalid' }] });
          pr.base = { ref: b.base, sha: headOf(repo, b.base).sha };
        }
        pr.updated_at = nowIso();
        return ok(200, pullJson(repo, pr));
      }
      return null;
    }
    if (r.length === 3) {
      const pr = repo.pulls.find((p) => p.number === Number(r[1]));
      if (!pr) return fail(404, 'Not Found');
      if (r[2] === 'files' && method === 'GET') {
        const headCommit = resolveCommit(repo, pr.head.ref) || repo.git.commits.get(pr.head.sha);
        const baseCommit = resolveCommit(repo, pr.base.ref) || repo.git.commits.get(pr.base.sha);
        return ok(200, diffTrees(repo, baseCommit.tree, headCommit.tree));
      }
      if (r[2] === 'reviews') {
        if (method === 'GET') return ok(200, repo.reviews.filter((rv) => rv.pull_number === pr.number).map((rv) => reviewJson(repo, rv)));
        if (method === 'POST') {
          const event = String(b.event || 'COMMENT').toUpperCase();
          if (!['APPROVE', 'REQUEST_CHANGES', 'COMMENT', 'PENDING'].includes(event)) {
            return fail(422, 'Validation Failed', { errors: [{ resource: 'PullRequestReview', field: 'event', code: 'invalid' }] });
          }
          const stateMap = { APPROVE: 'APPROVED', REQUEST_CHANGES: 'CHANGES_REQUESTED', COMMENT: 'COMMENTED', PENDING: 'PENDING' };
          const review = {
            id: 2000 + (repo.seq.review += 1),
            pull_number: pr.number,
            user: 'octo',
            state: stateMap[event],
            body: b.body ?? '',
            submitted_at: nowIso(),
          };
          repo.reviews.push(review);
          pr.updated_at = nowIso();
          return ok(200, reviewJson(repo, review));
        }
      }
      if (r[2] === 'requested_reviewers' && method === 'POST') {
        for (const login of b.reviewers || []) {
          if (!pr.requested_reviewers.includes(login)) pr.requested_reviewers.push(login);
        }
        pr.updated_at = nowIso();
        return ok(201, pullJson(repo, pr));
      }
      if (r[2] === 'merge' && method === 'PUT') {
        if (pr.merged) return fail(405, 'Pull Request is not mergeable');
        if (pr.state !== 'open') return fail(405, 'Pull Request is not mergeable');
        if (b.sha && b.sha !== pr.head.sha) return fail(409, 'Head branch was modified. Review and try the merge again.');
        repo.git.refs.set(pr.base.ref, pr.head.sha);
        pr.merged = true;
        pr.merged_at = nowIso();
        pr.state = 'closed';
        pr.closed_at = pr.merged_at;
        pr.updated_at = pr.merged_at;
        return ok(200, { sha: pr.head.sha, merged: true, message: 'Pull Request successfully merged' });
      }
      return null;
    }
    return null;
  }
  // ----- releases / tags -----
  if (r[0] === 'releases') {
    if (r.length === 1 && method === 'GET') {
      return ok(200, repo.releases.slice().reverse().map((x) => releaseJson(repo, x)));
    }
    if (r.length === 1 && method === 'POST') {
      if (!b.tag_name) return fail(422, 'Validation Failed', { errors: [{ resource: 'Release', field: 'tag_name', code: 'missing_field' }] });
      if (repo.releases.some((x) => x.tag_name === b.tag_name)) {
        return fail(422, 'Validation Failed', { errors: [{ resource: 'Release', code: 'already_exists', field: 'tag_name' }] });
      }
      const target = b.target_commitish || repo.default_branch;
      const commit = resolveCommit(repo, target);
      if (!commit) return fail(422, 'Validation Failed', { errors: [{ resource: 'Release', field: 'target_commitish', code: 'invalid' }] });
      if (!repo.git.tags.has(b.tag_name)) repo.git.tags.set(b.tag_name, commit.sha);
      const ts = nowIso();
      const release = {
        id: 3000 + (repo.seq.release += 1),
        tag_name: b.tag_name,
        name: b.name || b.tag_name,
        draft: Boolean(b.draft),
        prerelease: Boolean(b.prerelease),
        target_commitish: target,
        body: b.body ?? '',
        created_at: ts,
        published_at: b.draft ? null : ts,
      };
      repo.releases.push(release);
      return ok(201, releaseJson(repo, release));
    }
    if (r[1] === 'latest' && r.length === 2 && method === 'GET') {
      const latest = repo.releases.filter((x) => !x.draft && !x.prerelease).slice(-1)[0];
      if (!latest) return fail(404, 'Not Found');
      return ok(200, releaseJson(repo, latest));
    }
    if (r.length === 2 && method === 'PATCH') {
      const release = repo.releases.find((x) => x.id === Number(r[1]));
      if (!release) return fail(404, 'Not Found');
      for (const key of ['tag_name', 'name', 'body', 'draft', 'prerelease', 'target_commitish']) {
        if (b[key] !== undefined) release[key] = b[key];
      }
      if (release.draft === false && !release.published_at) release.published_at = nowIso();
      return ok(200, releaseJson(repo, release));
    }
    return null;
  }
  if (r[0] === 'tags' && r.length === 1 && method === 'GET') {
    const tags = [...repo.git.tags.entries()].map(([name, sha]) => ({
      name,
      commit: { sha },
      zipball_url: `https://api.github.com/repos/${repo.full_name}/zipball/${name}`,
      tarball_url: `https://api.github.com/repos/${repo.full_name}/tarball/${name}`,
    }));
    return ok(200, tags);
  }

  // ----- actions -----
  if (r[0] === 'actions') {
    if (r[1] === 'workflows' && r.length === 2 && method === 'GET') {
      return ok(200, { total_count: repo.workflows.length, workflows: repo.workflows.map((w) => ({ ...w, url: `https://api.github.com/repos/${repo.full_name}/actions/workflows/${w.id}`, html_url: `https://github.com/${repo.full_name}/blob/${repo.default_branch}/${w.path}`, badge_url: `https://github.com/${repo.full_name}/workflows/${encodeURIComponent(w.name)}/badge.svg` })) });
    }
    if (r[1] === 'workflows' && r[3] === 'runs' && method === 'GET') {
      const wf = repo.workflows.find((w) => String(w.id) === r[2] || w.path.endsWith('/' + r[2]));
      const runs = wf ? repo.runs.filter((x) => x.workflow_id === wf.id) : [];
      return ok(200, { total_count: runs.length, workflow_runs: runs.map((x) => runJson(repo, x)) });
    }
    if (r[1] === 'workflows' && r.length === 3 && method === 'GET') {
      const wf = repo.workflows.find((w) => String(w.id) === r[2] || w.path.endsWith('/' + r[2]));
      if (!wf) return fail(404, 'Not Found');
      return ok(200, { ...wf, url: `https://api.github.com/repos/${repo.full_name}/actions/workflows/${wf.id}` });
    }
    if (r[1] === 'runs') {
      if (r.length === 2 && method === 'GET') {
        let runs = repo.runs.slice();
        if (query.branch) runs = runs.filter((x) => x.head_branch === query.branch);
        if (query.event) runs = runs.filter((x) => x.event === query.event);
        if (query.status) {
          const s = String(query.status);
          runs = runs.filter((x) => x.status === s || x.conclusion === s);
        }
        return ok(200, { total_count: runs.length, workflow_runs: runs.map((x) => runJson(repo, x)) });
      }
      const run = repo.runs.find((x) => x.id === Number(r[2]));
      if (!run) return fail(404, 'Not Found');
      if (r.length === 3 && method === 'GET') return ok(200, runJson(repo, run));
      if (r[3] === 'jobs' && method === 'GET') {
        const jobs = repo.jobs.get(run.id) || [];
        return ok(200, { total_count: jobs.length, jobs });
      }
      if (r[3] === 'rerun' && method === 'POST') {
        run.status = 'queued';
        run.conclusion = null;
        run.updated_at = nowIso();
        return ok(201, null);
      }
      if (r[3] === 'cancel' && method === 'POST') {
        run.status = 'completed';
        run.conclusion = 'cancelled';
        run.updated_at = nowIso();
        return ok(202, null);
      }
    }
    return null;
  }

  return null;
}
function commentJson(repo, c) {
  return {
    id: c.id,
    user: c.user,
    body: c.body,
    created_at: c.created_at,
    updated_at: c.updated_at,
    html_url: `https://github.com/${repo.full_name}/issues/${c.issue_number}#issuecomment-${c.id}`,
  };
}

function addRun(repo, opts = {}) {
  const id = opts.id || (repo.seq.run += 1);
  const ts = nowIso();
  const branch = opts.branch || repo.default_branch;
  const head = headOf(repo, branch);
  const run = {
    id,
    name: 'CI',
    display_title: 'ci',
    event: opts.event || 'push',
    status: opts.status || 'completed',
    conclusion: opts.conclusion === undefined ? 'success' : opts.conclusion,
    workflow_id: opts.workflow_id || 100,
    run_number: opts.run_number || 1,
    head_branch: branch,
    head_sha: head ? head.sha : null,
    created_at: ts,
    updated_at: ts,
  };
  repo.runs.push(run);
  const jobId = (repo.seq.job += 1);
  repo.jobs.set(id, [
    {
      id: jobId,
      name: 'build',
      status: run.status,
      conclusion: run.conclusion,
      started_at: ts,
      completed_at: ts,
      runner_name: 'GitHub Actions 1',
      html_url: `https://github.com/${repo.full_name}/actions/runs/${id}/job/${jobId}`,
      steps: [
        { number: 1, name: 'Set up job', status: 'completed', conclusion: 'success' },
        { number: 2, name: 'Run tests', status: 'completed', conclusion: 'success' },
        { number: 3, name: 'Complete job', status: 'completed', conclusion: 'success' },
      ],
    },
  ]);
  return run;
}

function seedSample(state) {
  const sample = createRepo(state, state.login, 'sample', { description: 'mock sample repo' });
  commitOnBranch(
    sample,
    sample.default_branch,
    (entries) => {
      entries.set('package.json', { sha: makeBlob(sample, `${JSON.stringify({ name: 'sample', version: '1.0.0' }, null, 2)}\n`), mode: '100644' });
      entries.set('src/index.js', { sha: makeBlob(sample, "export const hello = () => 'hello';\n"), mode: '100644' });
    },
    'Add source files',
  );
  createIssueRecord(sample, { title: 'Sample issue', body: 'Something to fix' });
  addRun(sample, { id: 7001 });
  return sample;
}

// ---------- HTTP 外壳 ----------

function handleRequest(state, req, res) {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    state.used += 1;
    state.remaining = Math.max(1, 5000 - state.used);
    let url;
    let seg;
    let query;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
      seg = url.pathname
        .split('/')
        .filter(Boolean)
        .map((piece) => {
          try {
            // 真实 GitHub 不把 %2F 还原成路径分隔符（compare / commits 里传 feature%2Fdemo 会 404 / 422）。
            // mock 保持一致，否则会漏掉这类编码问题。
            return decodeURIComponent(piece.replace(/%2F/gi, '%252F'));
          } catch {
            return piece;
          }
        });
      query = Object.fromEntries(url.searchParams.entries());
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'Bad Request' }));
      return;
    }
    state.calls.push(`${req.method} ${url.pathname}${url.search}`);

    const raw = Buffer.concat(chunks).toString('utf8');
    let body = null;
    if (raw) {
      try {
        body = JSON.parse(raw);
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Problems parsing JSON' }));
        return;
      }
    }

    let result;
    try {
      result = route(state, { method: req.method, seg, query, body, authenticated: Boolean(req.headers.authorization), headers: req.headers });
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ message: `mock 内部错误: ${err && err.message ? err.message : err}` }));
      return;
    }

    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'x-ratelimit-limit': '5000',
      'x-ratelimit-remaining': String(state.remaining),
      'x-ratelimit-used': String(state.used),
      'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3600),
      'x-oauth-scopes': 'repo, workflow',
    };

    if (!result) result = fail(404, 'Not Found');
    if (result.status === 204) {
      res.writeHead(204, headers);
      res.end();
      return;
    }
    const payload = JSON.stringify(result.body === undefined ? null : result.body);
    headers['Content-Length'] = String(Buffer.byteLength(payload));
    res.writeHead(result.status, headers);
    res.end(payload);
  });
}

/**
 * 启动模拟 GitHub API。
 * @param {{ login?: string, seed?: boolean }} options
 * @returns {Promise<{ url: string, port: number, state: object, server: import('node:http').Server, stop: () => Promise<void>, seedRepo: (owner: string, name: string, extra?: object) => object }>}
 */
export async function createMockGitHub(options = {}) {
  const state = { repos: new Map(), login: options.login || 'octo', used: 0, remaining: 5000, calls: [] };
  if (options.seed !== false) seedSample(state);
  const server = http.createServer((req, res) => handleRequest(state, req, res));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    state,
    server,
    stop: () => new Promise((resolve) => server.close(() => resolve())),
    seedRepo: (owner, name, extra = {}) => createRepo(state, owner, name, extra),
    addRun: (repo, opts) => addRun(repo, opts),
  };
}

export const __internals = { createRepo, seedCommit, commitOnBranch, diffTrees, route };