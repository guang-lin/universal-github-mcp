/**
 * 工具定义（GitHub MCP）。
 * 每个工具：{ name, toolset, readOnly, description, inputSchema, handler(args, ctx) }
 * handler 返回可 JSON 序列化的对象；抛错会变成 isError 的工具结果。
 */

// ---------- 小工具 ----------

function clip(text, max = 4000) {
  if (typeof text !== 'string') return text;
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n…（已截断，原文 ${text.length} 字符）`;
}

function pageArgs(args = {}, defaultPerPage = 20) {
  const perPage = Math.min(Math.max(Number(args.per_page ?? defaultPerPage) || defaultPerPage, 1), 100);
  const pageNo = Math.max(Number(args.page ?? 1) || 1, 1);
  return { per_page: perPage, page: pageNo };
}

function enc(value) {
  return encodeURIComponent(String(value));
}

/**
 * 引用名（分支 / tag / sha / owner:branch）按段编码：保留斜杠和冒号。
 * 不能整体 encodeURIComponent —— 真实 GitHub 的 compare、commits/{ref} 不认 %2F，
 * 分支名带斜杠（feature/x）会直接 404 / 422（mock 测不出来，真机必踩）。
 */
function encRef(ref) {
  return String(ref)
    .split('/')
    .map((seg) => encodeURIComponent(seg).replace(/%3A/gi, ':'))
    .join('/');
}

/** 分支名按段编码，保留斜杠：feature/x -> feature/x */
function encBranch(branch) {
  return encRef(branch);
}

function encPath(path) {
  return String(path).replace(/^\.?\//, '').split('/').filter(Boolean).map(encodeURIComponent).join('/');
}

function normPath(path) {
  return String(path).replace(/\\/g, '/').replace(/^\.?\//, '').replace(/\/{2,}/g, '/');
}

function repoPath(owner, repo) {
  return `/repos/${enc(owner)}/${enc(repo)}`;
}

function pick(obj, keys) {
  const out = {};
  for (const key of keys) if (obj[key] !== undefined) out[key] = obj[key];
  return out;
}

/** 限流并发地跑异步任务 */
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

function normalizeIdentity(value) {
  if (!value) return undefined;
  if (typeof value === 'string') {
    const m = /^(.*?)\s*<([^>]+)>\s*$/.exec(value.trim());
    if (m) return { name: m[1].trim(), email: m[2].trim() };
    return { name: value.trim() };
  }
  if (typeof value === 'object') return { name: value.name, email: value.email };
  return undefined;
}

// ---------- 返回值裁剪（减少 token 消耗，只留对智能体有用的字段） ----------

function sUser(u) {
  if (!u) return null;
  return { login: u.login, name: u.name ?? null, html_url: u.html_url ?? null, type: u.type ?? null };
}

function sRepo(r) {
  return {
    full_name: r.full_name,
    owner: r.owner?.login ?? null,
    description: r.description ?? null,
    private: r.private ?? null,
    html_url: r.html_url ?? null,
    default_branch: r.default_branch ?? null,
    visibility: r.visibility ?? undefined,
    language: r.language ?? null,
    topics: r.topics ?? undefined,
    stargazers_count: r.stargazers_count ?? undefined,
    forks_count: r.forks_count ?? undefined,
    open_issues_count: r.open_issues_count ?? undefined,
    archived: r.archived ?? undefined,
    size: r.size ?? undefined,
    license: r.license?.spdx_id ?? null,
    homepage: r.homepage || null,
    created_at: r.created_at ?? undefined,
    updated_at: r.updated_at ?? undefined,
    pushed_at: r.pushed_at ?? undefined,
    permissions: r.permissions ?? undefined,
  };
}

function sIssue(i) {
  const out = {
    number: i.number,
    title: i.title,
    state: i.state,
    state_reason: i.state_reason ?? undefined,
    user: i.user?.login ?? null,
    labels: (i.labels || []).map((l) => (typeof l === 'string' ? l : l.name)),
    assignees: (i.assignees || []).map((a) => a.login),
    milestone: i.milestone?.title ?? null,
    comments: i.comments,
    created_at: i.created_at,
    updated_at: i.updated_at,
    closed_at: i.closed_at ?? null,
    html_url: i.html_url,
    body: clip(i.body ?? '', 4000),
  };
  if (i.pull_request) out.is_pull_request = true;
  return out;
}

function sPull(p) {
  return {
    number: p.number,
    title: p.title,
    state: p.state,
    draft: p.draft ?? undefined,
    merged: p.merged ?? undefined,
    mergeable: p.mergeable ?? undefined,
    merged_at: p.merged_at ?? null,
    user: p.user?.login ?? null,
    head: p.head?.ref ?? null,
    head_sha: p.head?.sha ?? null,
    base: p.base?.ref ?? null,
    commits: p.commits ?? undefined,
    additions: p.additions ?? undefined,
    deletions: p.deletions ?? undefined,
    changed_files: p.changed_files ?? undefined,
    created_at: p.created_at,
    updated_at: p.updated_at,
    html_url: p.html_url,
    body: clip(p.body ?? '', 3000),
  };
}

function sRelease(r) {
  return {
    id: r.id,
    tag_name: r.tag_name,
    name: r.name ?? null,
    draft: r.draft,
    prerelease: r.prerelease,
    target_commitish: r.target_commitish ?? undefined,
    author: r.author?.login ?? null,
    created_at: r.created_at,
    published_at: r.published_at,
    html_url: r.html_url,
    body: clip(r.body ?? '', 2000),
    assets: (r.assets || []).map((a) => ({ name: a.name, size: a.size, download_count: a.download_count, url: a.browser_download_url })),
  };
}

function sRun(r) {
  return {
    id: r.id,
    name: r.name ?? null,
    display_title: r.display_title ?? null,
    event: r.event ?? null,
    status: r.status ?? null,
    conclusion: r.conclusion ?? null,
    workflow_id: r.workflow_id ?? null,
    run_number: r.run_number ?? null,
    head_branch: r.head_branch ?? null,
    head_sha: r.head_sha ?? null,
    actor: r.actor?.login ?? null,
    created_at: r.created_at ?? null,
    updated_at: r.updated_at ?? null,
    html_url: r.html_url ?? null,
  };
}

function sCommit(c) {
  return {
    sha: c.sha,
    message: clip(String(c.commit?.message ?? '').split('\n')[0], 300),
    author: c.commit?.author?.name ?? null,
    author_login: c.author?.login ?? null,
    date: c.commit?.author?.date ?? null,
    html_url: c.html_url ?? null,
  };
}

// ---------- 通用 schema 片段 ----------

const P = {
  owner: { type: 'string', description: '仓库所有者（用户名或组织名）。省略时依次取 GITHUB_DEFAULT_OWNER → 当前 token 的登录名。' },
  repo: { type: 'string', description: '仓库名，也可以直接写 "owner/repo"。' },
  branch: { type: 'string', description: '分支名；省略时使用仓库的默认分支。' },
  per_page: { type: 'integer', minimum: 1, maximum: 100, description: '每页条数（1-100），默认 20。' },
  page: { type: 'integer', minimum: 1, description: '页码，从 1 开始。' },
  confirm: { type: 'boolean', description: '危险操作确认标记，必须显式传 true 才会执行。' },
};

// ---------- 上下文 ----------

export function buildContext({ gh, config, log }) {
  const allowed = (config.allowedRepos || []).map((s) => String(s).trim()).filter(Boolean);

  function isAllowed(owner, repo) {
    if (!allowed.length) return true;
    const full = `${owner}/${repo}`.toLowerCase();
    return allowed.some((raw) => {
      const p = raw.toLowerCase();
      if (p === '*') return true;
      if (p.endsWith('/*')) return full.startsWith(p.slice(0, -1));
      return p === full;
    });
  }

  function assertAllowed(owner, repo) {
    if (!isAllowed(owner, repo)) {
      throw new Error(`仓库 ${owner}/${repo} 不在 GITHUB_MCP_ALLOWED_REPOS 白名单内，已拒绝访问。当前白名单：${allowed.join(', ')}`);
    }
  }

  async function resolveOwner(owner) {
    if (owner) return owner;
    if (config.defaultOwner) return config.defaultOwner;
    if (!gh.authenticated) {
      throw new Error('缺少 owner 参数：请显式传 owner，或设置 GITHUB_DEFAULT_OWNER / GITHUB_TOKEN。');
    }
    const me = await gh.getAuthenticatedUser();
    return me.login;
  }

  async function resolveRepo(args) {
    let owner = args.owner;
    let repo = args.repo;
    if (!owner && typeof repo === 'string' && repo.includes('/')) {
      const idx = repo.indexOf('/');
      owner = repo.slice(0, idx);
      repo = repo.slice(idx + 1);
    }
    owner = await resolveOwner(owner);
    if (!repo) throw new Error('缺少 repo 参数（仓库名，也可以直接传 "owner/repo"）。');
    assertAllowed(owner, repo);
    return { owner, repo };
  }

  return { gh, config, log, isAllowed, assertAllowed, resolveOwner, resolveRepo };
}
// ---------- 工具清单 ----------

export const TOOLS = [
  // ===== 账号 / 概览 =====
  {
    name: 'github_get_me',
    toolset: 'account',
    readOnly: true,
    description: '查看当前 GitHub 认证身份（登录名、邮箱、token 的 scopes、速率限制）。用来确认 token 是否配置正确。',
    inputSchema: { type: 'object', properties: {} },
    async handler(_args, ctx) {
      if (!ctx.gh.authenticated) {
        return {
          authenticated: false,
          message: '未配置 GITHUB_TOKEN：当前是匿名访问，只能读公开仓库（60 次/小时），且无法创建或修改任何内容。请设置 GITHUB_TOKEN 环境变量。',
        };
      }
      const { data, headers } = await ctx.gh.request('GET', '/user');
      return {
        authenticated: true,
        login: data.login,
        name: data.name ?? null,
        email: data.email ?? null,
        html_url: data.html_url,
        company: data.company ?? null,
        public_repos: data.public_repos ?? null,
        scopes: headers.get('x-oauth-scopes') ?? null,
        rate_limit: ctx.gh.rateLimit,
      };
    },
  },

  {
    name: 'github_get_rate_limit',
    toolset: 'account',
    readOnly: true,
    description: '查看 GitHub API 速率限制（core / search / graphql 的剩余次数与重置时间）。',
    inputSchema: { type: 'object', properties: {} },
    async handler(_args, ctx) {
      const { data } = await ctx.gh.request('GET', '/rate_limit');
      const pickLimit = (r) => (r ? { limit: r.limit, remaining: r.remaining, used: r.used, reset: r.reset ? new Date(r.reset * 1000).toISOString() : null } : null);
      return {
        authenticated: ctx.gh.authenticated,
        core: pickLimit(data.resources?.core),
        search: pickLimit(data.resources?.search),
        graphql: pickLimit(data.resources?.graphql),
        graphql_note: 'GitHub GraphQL API 未在本服务器中使用，仅作参考。',
      };
    },
  },

  {
    name: 'github_list_repos',
    toolset: 'account',
    readOnly: true,
    description: '列出仓库。不传 owner 时列出当前 token 可见的仓库（自己的、协作的、组织内的）；传 owner 时列出该用户/组织的公开仓库。',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: '用户名或组织名；省略时列出当前 token 可访问的仓库。' },
        visibility: { type: 'string', enum: ['all', 'public', 'private'], description: '按可见性过滤（仅在不传 owner 时有效）。' },
        sort: { type: 'string', enum: ['updated', 'pushed', 'full_name', 'created'], description: '排序字段，默认 updated。' },
        direction: { type: 'string', enum: ['asc', 'desc'], description: '排序方向，默认 desc。' },
        per_page: P.per_page,
        page: P.page,
      },
    },
    async handler(args, ctx) {
      const query = { ...pageArgs(args, 30), sort: args.sort || 'updated', direction: args.direction || 'desc' };
      let path;
      if (args.owner) {
        path = `/users/${enc(args.owner)}/repos`;
      } else {
        path = '/user/repos';
        if (args.visibility) query.visibility = args.visibility;
      }
      const { data } = await ctx.gh.request('GET', path, { query });
      const repos = (Array.isArray(data) ? data : []).filter((r) => ctx.isAllowed(r.owner?.login ?? args.owner, r.name));
      return { count: repos.length, repos: repos.map(sRepo) };
    },
  },

  // ===== 仓库管理 =====
  {
    name: 'github_get_repo',
    toolset: 'repos',
    readOnly: true,
    description: '获取仓库详情（默认分支、可见性、star/fork、语言、权限等）。',
    inputSchema: { type: 'object', properties: { owner: P.owner, repo: P.repo }, required: ['repo'] },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const { data } = await ctx.gh.request('GET', repoPath(owner, repo));
      return sRepo(data);
    },
  },

  {
    name: 'github_create_repo',
    toolset: 'repos',
    readOnly: false,
    description: '创建仓库。默认 auto_init=true 会自动生成初始 README，使仓库立刻有默认分支可以提交内容。传 org 时创建组织仓库，否则创建到当前 token 用户名下。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '仓库名。' },
        org: { type: 'string', description: '组织名；省略则创建在 token 对应账号名下。' },
        description: { type: 'string', description: '仓库描述。' },
        private: { type: 'boolean', description: '是否私有，默认 false（公开）。' },
        auto_init: { type: 'boolean', description: '是否自动提交初始 README，默认 true。' },
        homepage: { type: 'string', description: '项目主页 URL。' },
        gitignore_template: { type: 'string', description: 'gitignore 模板名，例如 "Node"、"Python"、"VisualStudio"（需 auto_init=true）。' },
        license_template: { type: 'string', description: '许可证模板，例如 "mit"、"apache-2.0"（需 auto_init=true）。' },
        default_branch: { type: 'string', description: '默认分支名，默认 main。' },
      },
      required: ['name'],
    },
    async handler(args, ctx) {
      const owner = args.org || (await ctx.resolveOwner(undefined));
      ctx.assertAllowed(owner, args.name);
      const body = {
        name: args.name,
        description: args.description,
        private: args.private ?? false,
        auto_init: args.auto_init ?? true,
        homepage: args.homepage,
        gitignore_template: args.gitignore_template,
        license_template: args.license_template,
      };
      if (args.default_branch) body.default_branch = args.default_branch;
      const path = args.org ? `/orgs/${enc(args.org)}/repos` : '/user/repos';
      const { data } = await ctx.gh.request('POST', path, { body });
      return { ...sRepo(data), created: true };
    },
  },

  {
    name: 'github_update_repo',
    toolset: 'repos',
    readOnly: false,
    description: '修改仓库设置：描述、主页、可见性、是否归档、默认分支、合并方式等。',
    inputSchema: {
      type: 'object',
      properties: {
        owner: P.owner,
        repo: P.repo,
        name: { type: 'string', description: '新仓库名（重命名）。' },
        description: { type: 'string', description: '新描述。' },
        homepage: { type: 'string', description: '新主页 URL。' },
        private: { type: 'boolean', description: '是否私有。' },
        archived: { type: 'boolean', description: '是否归档（归档后只读）。' },
        default_branch: { type: 'string', description: '新的默认分支。' },
        has_issues: { type: 'boolean', description: '是否启用 Issues。' },
        has_wiki: { type: 'boolean', description: '是否启用 Wiki。' },
        allow_squash_merge: { type: 'boolean', description: '是否允许 squash 合并。' },
        allow_merge_commit: { type: 'boolean', description: '是否允许 merge commit。' },
        allow_rebase_merge: { type: 'boolean', description: '是否允许 rebase 合并。' },
        delete_branch_on_merge: { type: 'boolean', description: '合并后是否自动删除源分支。' },
      },
      required: ['repo'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const body = pick(args, ['name', 'description', 'homepage', 'private', 'archived', 'default_branch', 'has_issues', 'has_wiki', 'allow_squash_merge', 'allow_merge_commit', 'allow_rebase_merge', 'delete_branch_on_merge']);
      if (!Object.keys(body).length) throw new Error('没有提供任何要修改的字段。');
      const { data } = await ctx.gh.request('PATCH', repoPath(owner, repo), { body });
      return sRepo(data);
    },
  },

  {
    name: 'github_delete_repo',
    toolset: 'repos',
    readOnly: false,
    destructive: true,
    description: '【危险】永久删除仓库。必须显式传 confirm=true。删除后无法恢复。',
    inputSchema: {
      type: 'object',
      properties: { owner: P.owner, repo: P.repo, confirm: P.confirm },
      required: ['repo', 'confirm'],
    },
    async handler(args, ctx) {
      if (args.confirm !== true) throw new Error('删除仓库属于不可恢复操作，必须显式传 confirm=true 才会执行。');
      const { owner, repo } = await ctx.resolveRepo(args);
      try {
        await ctx.gh.request('DELETE', repoPath(owner, repo));
      } catch (err) {
        if (err && err.status === 403) {
          throw new Error(`${err.message}\n补充：删仓库要比推送代码多一层权限 —— 经典 token 必须勾选 delete_repo scope（只有 repo 不够）；fine-grained token 要在该仓库给 Administration 的 Read and write。都没有时，只能到 https://github.com/${owner}/${repo}/settings 页面底部手动删除。`);
        }
        throw err;
      }
      return { deleted: true, repo: `${owner}/${repo}`, note: '仓库已永久删除。' };
    },
  },

  {
    name: 'github_list_branches',
    toolset: 'repos',
    readOnly: true,
    description: '列出仓库的分支（名称、最新提交 sha、是否受保护）。',
    inputSchema: { type: 'object', properties: { owner: P.owner, repo: P.repo, per_page: P.per_page, page: P.page }, required: ['repo'] },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const { data } = await ctx.gh.request('GET', `${repoPath(owner, repo)}/branches`, { query: pageArgs(args, 30) });
      const branches = (Array.isArray(data) ? data : []).map((b) => ({ name: b.name, sha: b.commit?.sha ?? null, protected: b.protected ?? false }));
      return { count: branches.length, branches };
    },
  },

  {
    name: 'github_create_branch',
    toolset: 'repos',
    readOnly: false,
    description: '创建分支。from 可以是已有的分支名，也可以是 commit sha；省略时从仓库默认分支创建。',
    inputSchema: {
      type: 'object',
      properties: {
        owner: P.owner,
        repo: P.repo,
        branch: { type: 'string', description: '要创建的新分支名。' },
        from: { type: 'string', description: '源分支名或 commit sha，默认仓库默认分支。' },
      },
      required: ['repo', 'branch'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const rp = repoPath(owner, repo);
      let source = args.from;
      if (!source) {
        const info = await ctx.gh.request('GET', rp);
        source = info.data.default_branch;
      }
      let sha = source;
      if (!/^[0-9a-f]{7,40}$/i.test(source)) {
        const ref = await ctx.gh.request('GET', `${rp}/git/ref/heads/${encBranch(source)}`);
        sha = ref.data.object.sha;
      }
      const { data } = await ctx.gh.request('POST', `${rp}/git/refs`, { body: { ref: `refs/heads/${args.branch}`, sha } });
      return { branch: args.branch, sha, ref: data.ref, from: source, url: data.url ?? null };
    },
  },

  {
    name: 'github_delete_branch',
    toolset: 'repos',
    readOnly: false,
    destructive: true,
    description: '【危险】删除远程分支。必须显式传 confirm=true。不能删除默认分支。',
    inputSchema: { type: 'object', properties: { owner: P.owner, repo: P.repo, branch: { type: 'string', description: '要删除的分支名。' }, confirm: P.confirm }, required: ['repo', 'branch', 'confirm'] },
    async handler(args, ctx) {
      if (args.confirm !== true) throw new Error('删除分支必须显式传 confirm=true。');
      const { owner, repo } = await ctx.resolveRepo(args);
      await ctx.gh.request('DELETE', `${repoPath(owner, repo)}/git/refs/heads/${encBranch(args.branch)}`);
      return { deleted: true, branch: args.branch };
    },
  },

  // ===== 文件读写 / 发布 =====
  {
    name: 'github_get_file',
    toolset: 'repos',
    readOnly: true,
    description: '读取仓库中某个文件的内容（文本），或列出目录条目。ref 可以是分支名、tag 或 commit sha。',
    inputSchema: {
      type: 'object',
      properties: {
        owner: P.owner,
        repo: P.repo,
        path: { type: 'string', description: '文件路径，例如 "src/index.js"；留空读取仓库根目录。' },
        ref: { type: 'string', description: '分支 / tag / commit sha，默认默认分支。' },
      },
      required: ['repo'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const path = args.path ? encPath(args.path) : '';
      const { data } = await ctx.gh.request('GET', `${repoPath(owner, repo)}/contents${path ? `/${path}` : ''}`, { query: { ref: args.ref } });
      if (Array.isArray(data)) {
        return {
          type: 'dir',
          path: args.path || '/',
          entries: data.map((e) => ({ name: e.name, path: e.path, type: e.type, size: e.size, sha: e.sha })),
        };
      }
      if (data.type !== 'file') return { type: data.type, path: data.path, sha: data.sha, note: '这不是普通文件（可能是子模块或符号链接）。' };
      let content = null;
      let encoding = 'utf-8';
      if (data.content && data.encoding === 'base64') {
        const buf = Buffer.from(data.content, 'base64');
        if (buf.includes(0)) {
          encoding = 'base64';
        } else {
          content = clip(buf.toString('utf8'), 20000);
        }
      }
      return {
        type: 'file',
        path: data.path,
        size: data.size,
        sha: data.sha,
        encoding,
        content,
        truncated: typeof content === 'string' && content.includes('（已截断'),
        html_url: data.html_url ?? null,
        download_url: data.download_url ?? null,
        note: content === null && encoding === 'utf-8' ? '文件为空或超过 1MB（GitHub contents API 限制），可改用 download_url 获取。' : undefined,
      };
    },
  },

  {
    name: 'github_list_contents',
    toolset: 'repos',
    readOnly: true,
    description: '列出仓库某个目录下的文件和子目录（名称、类型、大小、sha）。',
    inputSchema: { type: 'object', properties: { owner: P.owner, repo: P.repo, path: { type: 'string', description: '目录路径，留空为根目录。' }, ref: { type: 'string', description: '分支 / tag / commit sha。' } }, required: ['repo'] },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const path = args.path ? encPath(args.path) : '';
      const { data } = await ctx.gh.request('GET', `${repoPath(owner, repo)}/contents${path ? `/${path}` : ''}`, { query: { ref: args.ref } });
      if (!Array.isArray(data)) {
        return { path: data.path, type: data.type, note: '这是一个文件，不是目录，请用 github_get_file 读取。' };
      }
      return {
        path: args.path || '/',
        count: data.length,
        entries: data.map((e) => ({ name: e.name, path: e.path, type: e.type, size: e.size, sha: e.sha })),
      };
    },
  },

  {
    name: 'github_put_file',
    toolset: 'repos',
    readOnly: false,
    description: '创建或更新单个文件（一次一个 commit）。文件已存在时会自动读取 sha 以完成更新。适合改一两个文件；批量发布请用 github_push_files。',
    inputSchema: {
      type: 'object',
      properties: {
        owner: P.owner,
        repo: P.repo,
        path: { type: 'string', description: '文件路径，例如 "docs/guide.md"。' },
        content: { type: 'string', description: '文件内容（默认按 utf-8 文本处理）。' },
        message: { type: 'string', description: 'commit message，默认 "Update <path>"。' },
        branch: P.branch,
        sha: { type: 'string', description: '更新已有文件时必填（省略会自动查询）。' },
        encoding: { type: 'string', enum: ['utf-8', 'base64'], description: 'content 的编码方式，默认 utf-8。' },
      },
      required: ['repo', 'path', 'content'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const rp = repoPath(owner, repo);
      const filePath = encPath(args.path);
      let sha = args.sha;
      if (!sha) {
        try {
          const existing = await ctx.gh.request('GET', `${rp}/contents/${filePath}`, { query: { ref: args.branch } });
          if (existing.data && !Array.isArray(existing.data) && existing.data.type === 'file') sha = existing.data.sha;
        } catch (err) {
          if (err.status !== 404) throw err;
        }
      }
      const body = {
        message: args.message || `Update ${args.path}`,
        content: args.encoding === 'base64' ? args.content : Buffer.from(args.content, 'utf8').toString('base64'),
      };
      if (sha) body.sha = sha;
      if (args.branch) body.branch = args.branch;
      const { data } = await ctx.gh.request('PUT', `${rp}/contents/${filePath}`, { body });
      return {
        path: args.path,
        branch: args.branch || null,
        created: !sha,
        commit_sha: data.commit?.sha ?? null,
        commit_url: data.commit?.html_url ?? null,
        content_sha: data.content?.sha ?? null,
        html_url: data.content?.html_url ?? null,
      };
    },
  },

  {
    name: 'github_delete_file',
    toolset: 'repos',
    readOnly: false,
    destructive: true,
    description: '【危险】删除仓库中的单个文件（生成一个 commit）。必须显式传 confirm=true。',
    inputSchema: {
      type: 'object',
      properties: {
        owner: P.owner,
        repo: P.repo,
        path: { type: 'string', description: '要删除的文件路径。' },
        message: { type: 'string', description: 'commit message。' },
        branch: P.branch,
        sha: { type: 'string', description: '文件 sha（省略会自动查询）。' },
        confirm: P.confirm,
      },
      required: ['repo', 'path', 'confirm'],
    },
    async handler(args, ctx) {
      if (args.confirm !== true) throw new Error('删除文件必须显式传 confirm=true。');
      const { owner, repo } = await ctx.resolveRepo(args);
      const rp = repoPath(owner, repo);
      let sha = args.sha;
      if (!sha) {
        const existing = await ctx.gh.request('GET', `${rp}/contents/${encPath(args.path)}`, { query: { ref: args.branch } });
        if (Array.isArray(existing.data) || existing.data.type !== 'file') throw new Error(`${args.path} 不是文件，无法删除。`);
        sha = existing.data.sha;
      }
      const body = { message: args.message || `Delete ${args.path}`, sha };
      if (args.branch) body.branch = args.branch;
      const { data } = await ctx.gh.request('DELETE', `${rp}/contents/${encPath(args.path)}`, { body });
      return { deleted: args.path, commit_sha: data?.commit?.sha ?? null, commit_url: data?.commit?.html_url ?? null };
    },
  },

  {
    name: 'github_push_files',
    toolset: 'repos',
    readOnly: false,
    description: '【发布核心】一次提交多个文件（原子提交，只产生一个 commit）。基于 Git Data API：创建 blob → 生成 tree（可同时删除文件）→ 创建 commit → 更新分支指针。空仓库也能直接用（会自动建分支）。支持新建分支：分支不存在时自动从 from（默认默认分支）创建。',
    inputSchema: {
      type: 'object',
      properties: {
        owner: P.owner,
        repo: P.repo,
        branch: { type: 'string', description: '目标分支，默认仓库默认分支。' },
        message: { type: 'string', description: 'commit message。' },
        files: {
          type: 'array',
          description: '要写入的文件列表。',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: '仓库内路径，例如 "src/app.js"。' },
              content: { type: 'string', description: '文件内容。' },
              encoding: { type: 'string', enum: ['utf-8', 'base64'], description: '内容编码，默认 utf-8。' },
              mode: { type: 'string', enum: ['100644', '100755'], description: '文件权限，默认 100644；可执行脚本用 100755。' },
            },
            required: ['path', 'content'],
          },
        },
        deletions: { type: 'array', items: { type: 'string' }, description: '要删除的文件路径列表（可选）。' },
        create_branch: { type: 'boolean', description: '目标分支不存在时是否自动创建，默认 true。' },
        from: { type: 'string', description: '新建分支时的起点分支，默认仓库默认分支。' },
        author: { type: 'object', description: '提交作者：{ "name": "...", "email": "..." }（可选）。' },
        committer: { type: 'object', description: '提交者：{ "name": "...", "email": "..." }（可选）。' },
      },
      required: ['repo', 'message'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const rp = repoPath(owner, repo);
      const files = Array.isArray(args.files) ? args.files : [];
      const deletions = Array.isArray(args.deletions) ? args.deletions : [];
      if (!files.length && !deletions.length) throw new Error('files 和 deletions 不能同时为空。');
      for (const f of files) {
        if (!f || !f.path) throw new Error('files 中的每一项都必须有 path。');
        if (typeof f.content !== 'string') throw new Error(`文件 ${f.path} 缺少 content 字符串。`);
      }

      const repoInfo = (await ctx.gh.request('GET', rp)).data;
      const branch = args.branch || repoInfo.default_branch || 'main';

      let parentSha = null;
      let emptyRepo = false;
      try {
        const ref = await ctx.gh.request('GET', `${rp}/git/ref/heads/${encBranch(branch)}`);
        parentSha = ref.data.object.sha;
      } catch (err) {
        const msg = String(err?.body?.message ?? '');
        if (err.status === 409 || /empty/i.test(msg)) {
          emptyRepo = true;
        } else if (err.status === 404) {
          if (args.create_branch === false) {
            throw new Error(`分支 ${branch} 不存在。可以设置 create_branch: true（默认）自动从 ${args.from || repoInfo.default_branch} 创建。`);
          }
          const fromBranch = args.from || repoInfo.default_branch;
          const fromRef = await ctx.gh.request('GET', `${rp}/git/ref/heads/${encBranch(fromBranch)}`);
          parentSha = fromRef.data.object.sha;
          await ctx.gh.request('POST', `${rp}/git/refs`, { body: { ref: `refs/heads/${branch}`, sha: parentSha } });
        } else {
          throw err;
        }
      }

      let baseTree;
      if (parentSha) {
        const parentCommit = (await ctx.gh.request('GET', `${rp}/git/commits/${parentSha}`)).data;
        baseTree = parentCommit.tree?.sha;
      }

      const blobs = await mapLimit(files, 6, async (f) => {
        const { data } = await ctx.gh.request('POST', `${rp}/git/blobs`, {
          body: { content: f.content, encoding: f.encoding === 'base64' ? 'base64' : 'utf-8' },
        });
        return { path: normPath(f.path), mode: f.mode === '100755' ? '100755' : '100644', type: 'blob', sha: data.sha };
      });

      const treeEntries = [...blobs, ...deletions.map((p) => ({ path: normPath(p), mode: '100644', type: 'blob', sha: null }))];
      const treeBody = { tree: treeEntries };
      if (baseTree) treeBody.base_tree = baseTree;
      const { data: tree } = await ctx.gh.request('POST', `${rp}/git/trees`, { body: treeBody });

      const commitBody = { message: args.message, tree: tree.sha, parents: parentSha ? [parentSha] : [] };
      const author = normalizeIdentity(args.author);
      const committer = normalizeIdentity(args.committer);
      if (author) commitBody.author = author;
      if (committer) commitBody.committer = committer;
      const { data: commit } = await ctx.gh.request('POST', `${rp}/git/commits`, { body: commitBody });

      if (parentSha) {
        await ctx.gh.request('PATCH', `${rp}/git/refs/heads/${encBranch(branch)}`, { body: { sha: commit.sha, force: false } });
      } else {
        await ctx.gh.request('POST', `${rp}/git/refs`, { body: { ref: `refs/heads/${branch}`, sha: commit.sha } });
      }

      return {
        repo: `${owner}/${repo}`,
        branch,
        commit_sha: commit.sha,
        commit_url: commit.html_url ?? null,
        parent_sha: parentSha,
        empty_repo: emptyRepo || undefined,
        files: blobs.map((b) => b.path),
        deleted: deletions.map(normPath),
        files_count: blobs.length,
        deleted_count: deletions.length,
      };
    },
  },

  {
    name: 'github_list_commits',
    toolset: 'repos',
    readOnly: true,
    description: '列出提交记录，可按分支/路径/作者/时间过滤。',
    inputSchema: {
      type: 'object',
      properties: {
        owner: P.owner,
        repo: P.repo,
        sha: { type: 'string', description: '分支名或 commit sha，默认默认分支。' },
        path: { type: 'string', description: '只看影响该路径的提交。' },
        author: { type: 'string', description: '按作者过滤（GitHub 用户名或邮箱）。' },
        since: { type: 'string', description: '起始时间，ISO 8601，例如 2025-01-01T00:00:00Z。' },
        until: { type: 'string', description: '结束时间，ISO 8601。' },
        per_page: P.per_page,
        page: P.page,
      },
      required: ['repo'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const query = { ...pageArgs(args, 20), sha: args.sha, path: args.path, author: args.author, since: args.since, until: args.until };
      const { data } = await ctx.gh.request('GET', `${repoPath(owner, repo)}/commits`, { query });
      const commits = (Array.isArray(data) ? data : []).map(sCommit);
      return { count: commits.length, commits };
    },
  },

  {
    name: 'github_get_commit',
    toolset: 'repos',
    readOnly: true,
    description: '获取某个 commit 的详情（完整信息、改动统计、涉及文件列表）。',
    inputSchema: {
      type: 'object',
      properties: {
        owner: P.owner,
        repo: P.repo,
        ref: { type: 'string', description: 'commit sha 或分支名。' },
        include_patch: { type: 'boolean', description: '是否包含每个文件的 diff patch，默认 false。' },
      },
      required: ['repo', 'ref'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const { data } = await ctx.gh.request('GET', `${repoPath(owner, repo)}/commits/${encRef(args.ref)}`);
      return {
        sha: data.sha,
        message: clip(data.commit?.message ?? '', 3000),
        author: data.commit?.author ?? null,
        committer: data.commit?.committer ?? null,
        author_login: data.author?.login ?? null,
        stats: data.stats ?? null,
        html_url: data.html_url ?? null,
        files: (data.files || []).map((f) => ({
          filename: f.filename,
          status: f.status,
          additions: f.additions,
          deletions: f.deletions,
          changes: f.changes,
          patch: args.include_patch ? clip(f.patch ?? '', 1500) : undefined,
        })),
      };
    },
  },

  {
    name: 'github_compare',
    toolset: 'repos',
    readOnly: true,
    description: '比较两个分支/tag/commit 的差异（base...head），返回领先/落后数量、提交列表和变更文件。',
    inputSchema: { type: 'object', properties: { owner: P.owner, repo: P.repo, base: { type: 'string', description: '基准点数（分支/tag/sha）。' }, head: { type: 'string', description: '对比点（分支/tag/sha）。' } }, required: ['repo', 'base', 'head'] },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const { data } = await ctx.gh.request('GET', `${repoPath(owner, repo)}/compare/${encRef(args.base)}...${encRef(args.head)}`);
      return {
        status: data.status,
        ahead_by: data.ahead_by,
        behind_by: data.behind_by,
        total_commits: data.total_commits,
        commits: (data.commits || []).map(sCommit),
        files: (data.files || []).map((f) => ({ filename: f.filename, status: f.status, additions: f.additions, deletions: f.deletions, changes: f.changes })),
      };
    },
  },
  // ===== Issues（维护） =====
  {
    name: 'github_list_issues',
    toolset: 'issues',
    readOnly: true,
    description: '列出仓库的 Issue（默认只列 Issue，不含 PR；可用 include_pull_requests 一并返回 PR）。',
    inputSchema: {
      type: 'object',
      properties: {
        owner: P.owner,
        repo: P.repo,
        state: { type: 'string', enum: ['open', 'closed', 'all'], description: '状态，默认 open。' },
        labels: { type: 'array', items: { type: 'string' }, description: '按标签过滤（需同时满足所有标签）。' },
        assignee: { type: 'string', description: '按负责人过滤（用户名，或 "none" / "*"）。' },
        creator: { type: 'string', description: '按创建者过滤。' },
        milestone: { type: 'string', description: '里程碑编号或 "none" / "*"。' },
        since: { type: 'string', description: '只返回该时间之后更新的，ISO 8601。' },
        sort: { type: 'string', enum: ['created', 'updated', 'comments'], description: '排序字段，默认 created。' },
        direction: { type: 'string', enum: ['asc', 'desc'], description: '排序方向，默认 desc。' },
        include_pull_requests: { type: 'boolean', description: '是否把 PR 也包含在结果里，默认 false。' },
        per_page: P.per_page,
        page: P.page,
      },
      required: ['repo'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const paging = pageArgs(args, 20);
      const query = {
        ...paging,
        state: args.state || 'open',
        labels: args.labels,
        assignee: args.assignee,
        creator: args.creator,
        milestone: args.milestone,
        since: args.since,
        sort: args.sort,
        direction: args.direction,
      };
      const { data } = await ctx.gh.request('GET', `${repoPath(owner, repo)}/issues`, { query });
      let items = Array.isArray(data) ? data : [];
      if (!args.include_pull_requests) items = items.filter((i) => !i.pull_request);
      return { count: items.length, has_more: items.length === paging.per_page, issues: items.map(sIssue) };
    },
  },

  {
    name: 'github_get_issue',
    toolset: 'issues',
    readOnly: true,
    description: '获取单个 Issue 的详情，默认附带最近的评论。issue_number 也可以传 PR 编号。',
    inputSchema: {
      type: 'object',
      properties: {
        owner: P.owner,
        repo: P.repo,
        issue_number: { type: 'integer', description: 'Issue 编号。' },
        include_comments: { type: 'boolean', description: '是否附带评论，默认 true。' },
        comment_limit: { type: 'integer', minimum: 1, maximum: 100, description: '最多返回多少条评论，默认 30。' },
      },
      required: ['repo', 'issue_number'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const rp = repoPath(owner, repo);
      const { data: issue } = await ctx.gh.request('GET', `${rp}/issues/${args.issue_number}`);
      const out = { ...sIssue(issue), body: clip(issue.body ?? '', 6000) };
      if (args.include_comments !== false) {
        const { data: comments } = await ctx.gh.request('GET', `${rp}/issues/${args.issue_number}/comments`, {
          query: { per_page: Math.min(Math.max(Number(args.comment_limit ?? 30) || 30, 1), 100) },
        });
        out.comments_detail = (Array.isArray(comments) ? comments : []).map((c) => ({
          id: c.id,
          user: c.user?.login ?? null,
          created_at: c.created_at,
          body: clip(c.body ?? '', 2000),
        }));
      }
      return out;
    },
  },

  {
    name: 'github_create_issue',
    toolset: 'issues',
    readOnly: false,
    description: '创建 Issue。',
    inputSchema: {
      type: 'object',
      properties: {
        owner: P.owner,
        repo: P.repo,
        title: { type: 'string', description: '标题。' },
        body: { type: 'string', description: '正文（Markdown）。' },
        labels: { type: 'array', items: { type: 'string' }, description: '标签名列表。' },
        assignees: { type: 'array', items: { type: 'string' }, description: '负责人用户名列表。' },
        milestone: { type: 'integer', description: '里程碑编号。' },
      },
      required: ['repo', 'title'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const body = pick(args, ['title', 'body', 'labels', 'assignees', 'milestone']);
      const { data } = await ctx.gh.request('POST', `${repoPath(owner, repo)}/issues`, { body });
      return sIssue(data);
    },
  },

  {
    name: 'github_update_issue',
    toolset: 'issues',
    readOnly: false,
    description: '修改 Issue：标题、正文、状态（open/closed）、标签、负责人、里程碑。',
    inputSchema: {
      type: 'object',
      properties: {
        owner: P.owner,
        repo: P.repo,
        issue_number: { type: 'integer', description: 'Issue 编号。' },
        title: { type: 'string' },
        body: { type: 'string' },
        state: { type: 'string', enum: ['open', 'closed'], description: '目标状态。' },
        state_reason: { type: 'string', enum: ['completed', 'not_planned', 'reopened'], description: '关闭原因。' },
        labels: { type: 'array', items: { type: 'string' }, description: '标签名列表（全量覆盖）。' },
        assignees: { type: 'array', items: { type: 'string' }, description: '负责人用户名列表（全量覆盖）。' },
        milestone: { type: ['integer', 'string'], description: '里程碑编号，或 null 取消。' },
      },
      required: ['repo', 'issue_number'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const body = pick(args, ['title', 'body', 'state', 'state_reason', 'labels', 'assignees', 'milestone']);
      if (!Object.keys(body).length) throw new Error('没有提供任何要修改的字段。');
      const { data } = await ctx.gh.request('PATCH', `${repoPath(owner, repo)}/issues/${args.issue_number}`, { body });
      return sIssue(data);
    },
  },

  {
    name: 'github_add_issue_comment',
    toolset: 'issues',
    readOnly: false,
    description: '给 Issue（或 PR 的对话区）添加评论。',
    inputSchema: {
      type: 'object',
      properties: {
        owner: P.owner,
        repo: P.repo,
        issue_number: { type: 'integer', description: 'Issue 或 PR 的编号。' },
        body: { type: 'string', description: '评论内容（Markdown）。' },
      },
      required: ['repo', 'issue_number', 'body'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const { data } = await ctx.gh.request('POST', `${repoPath(owner, repo)}/issues/${args.issue_number}/comments`, { body: { body: args.body } });
      return { id: data.id, html_url: data.html_url ?? null, created_at: data.created_at ?? null, user: data.user?.login ?? null, body: clip(data.body ?? '', 1000) };
    },
  },

  {
    name: 'github_list_issue_comments',
    toolset: 'issues',
    readOnly: true,
    description: '列出某个 Issue / PR 的评论。',
    inputSchema: {
      type: 'object',
      properties: { owner: P.owner, repo: P.repo, issue_number: { type: 'integer' }, per_page: P.per_page, page: P.page },
      required: ['repo', 'issue_number'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const { data } = await ctx.gh.request('GET', `${repoPath(owner, repo)}/issues/${args.issue_number}/comments`, { query: pageArgs(args, 30) });
      const comments = (Array.isArray(data) ? data : []).map((c) => ({ id: c.id, user: c.user?.login ?? null, created_at: c.created_at, updated_at: c.updated_at, body: clip(c.body ?? '', 2000), html_url: c.html_url ?? null }));
      return { count: comments.length, comments };
    },
  },

  {
    name: 'github_update_comment',
    toolset: 'issues',
    readOnly: false,
    description: '修改某条 Issue / PR 评论的内容。',
    inputSchema: {
      type: 'object',
      properties: { owner: P.owner, repo: P.repo, comment_id: { type: 'integer', description: '评论 id（不是编号）。' }, body: { type: 'string', description: '新的评论内容。' } },
      required: ['repo', 'comment_id', 'body'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const { data } = await ctx.gh.request('PATCH', `${repoPath(owner, repo)}/issues/comments/${args.comment_id}`, { body: { body: args.body } });
      return { id: data.id, html_url: data.html_url ?? null, updated_at: data.updated_at ?? null };
    },
  },

  {
    name: 'github_delete_comment',
    toolset: 'issues',
    readOnly: false,
    destructive: true,
    description: '【危险】删除某条 Issue / PR 评论。必须显式传 confirm=true。',
    inputSchema: {
      type: 'object',
      properties: { owner: P.owner, repo: P.repo, comment_id: { type: 'integer' }, confirm: P.confirm },
      required: ['repo', 'comment_id', 'confirm'],
    },
    async handler(args, ctx) {
      if (args.confirm !== true) throw new Error('删除评论必须显式传 confirm=true。');
      const { owner, repo } = await ctx.resolveRepo(args);
      await ctx.gh.request('DELETE', `${repoPath(owner, repo)}/issues/comments/${args.comment_id}`);
      return { deleted: true, comment_id: args.comment_id };
    },
  },

  {
    name: 'github_list_labels',
    toolset: 'issues',
    readOnly: true,
    description: '列出仓库的标签（labels）。',
    inputSchema: { type: 'object', properties: { owner: P.owner, repo: P.repo, per_page: P.per_page, page: P.page }, required: ['repo'] },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const { data } = await ctx.gh.request('GET', `${repoPath(owner, repo)}/labels`, { query: pageArgs(args, 50) });
      const labels = (Array.isArray(data) ? data : []).map((l) => ({ name: l.name, color: l.color, description: l.description ?? null }));
      return { count: labels.length, labels };
    },
  },

  {
    name: 'github_create_label',
    toolset: 'issues',
    readOnly: false,
    description: '创建仓库标签。color 为 6 位十六进制（不带 #）。',
    inputSchema: {
      type: 'object',
      properties: {
        owner: P.owner,
        repo: P.repo,
        name: { type: 'string', description: '标签名。' },
        color: { type: 'string', description: '6 位十六进制颜色，例如 "d73a4a"。' },
        description: { type: 'string', description: '标签说明。' },
      },
      required: ['repo', 'name', 'color'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const { data } = await ctx.gh.request('POST', `${repoPath(owner, repo)}/labels`, { body: { name: args.name, color: args.color.replace(/^#/, ''), description: args.description } });
      return { name: data.name, color: data.color, description: data.description ?? null };
    },
  },

  {
    name: 'github_list_milestones',
    toolset: 'issues',
    readOnly: true,
    description: '列出仓库的里程碑（milestones）。',
    inputSchema: {
      type: 'object',
      properties: { owner: P.owner, repo: P.repo, state: { type: 'string', enum: ['open', 'closed', 'all'], description: '默认 open。' }, per_page: P.per_page, page: P.page },
      required: ['repo'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const { data } = await ctx.gh.request('GET', `${repoPath(owner, repo)}/milestones`, { query: { ...pageArgs(args, 30), state: args.state || 'open' } });
      const milestones = (Array.isArray(data) ? data : []).map((m) => ({ number: m.number, title: m.title, state: m.state, description: m.description ?? null, due_on: m.due_on ?? null, open_issues: m.open_issues, closed_issues: m.closed_issues }));
      return { count: milestones.length, milestones };
    },
  },

  // ===== Pull Request（维护） =====
  {
    name: 'github_list_pull_requests',
    toolset: 'prs',
    readOnly: true,
    description: '列出仓库的 Pull Request，可按状态、源分支（head）、目标分支（base）过滤。',
    inputSchema: {
      type: 'object',
      properties: {
        owner: P.owner,
        repo: P.repo,
        state: { type: 'string', enum: ['open', 'closed', 'all'], description: '默认 open。' },
        head: { type: 'string', description: '源分支过滤，格式 "用户名:分支名"（或 "组织名:分支名"）。' },
        base: { type: 'string', description: '目标分支过滤。' },
        sort: { type: 'string', enum: ['created', 'updated', 'popularity', 'long-running'], description: '默认 created。' },
        direction: { type: 'string', enum: ['asc', 'desc'], description: '默认 desc。' },
        per_page: P.per_page,
        page: P.page,
      },
      required: ['repo'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const query = { ...pageArgs(args, 20), state: args.state || 'open', head: args.head, base: args.base, sort: args.sort, direction: args.direction };
      const { data } = await ctx.gh.request('GET', `${repoPath(owner, repo)}/pulls`, { query });
      const pulls = (Array.isArray(data) ? data : []).map(sPull);
      return { count: pulls.length, pulls };
    },
  },

  {
    name: 'github_get_pull_request',
    toolset: 'prs',
    readOnly: true,
    description: '获取 PR 详情，默认附带变更文件（含 diff）和评审记录。',
    inputSchema: {
      type: 'object',
      properties: {
        owner: P.owner,
        repo: P.repo,
        pull_number: { type: 'integer', description: 'PR 编号。' },
        include_files: { type: 'boolean', description: '是否返回变更文件，默认 true。' },
        include_reviews: { type: 'boolean', description: '是否返回评审记录，默认 true。' },
        include_patch: { type: 'boolean', description: '文件列表里是否带 diff patch，默认 true。' },
      },
      required: ['repo', 'pull_number'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const rp = repoPath(owner, repo);
      const { data: pr } = await ctx.gh.request('GET', `${rp}/pulls/${args.pull_number}`);
      const out = sPull(pr);
      if (args.include_files !== false) {
        const { data: files } = await ctx.gh.request('GET', `${rp}/pulls/${args.pull_number}/files`, { query: { per_page: 100 } });
        out.files = (Array.isArray(files) ? files : []).map((f) => ({
          filename: f.filename,
          status: f.status,
          additions: f.additions,
          deletions: f.deletions,
          changes: f.changes,
          patch: args.include_patch === false ? undefined : clip(f.patch ?? '', 1500),
        }));
      }
      if (args.include_reviews !== false) {
        const { data: reviews } = await ctx.gh.request('GET', `${rp}/pulls/${args.pull_number}/reviews`, { query: { per_page: 50 } });
        out.reviews = (Array.isArray(reviews) ? reviews : []).map((r) => ({ id: r.id, user: r.user?.login ?? null, state: r.state, body: clip(r.body ?? '', 1000), submitted_at: r.submitted_at ?? null }));
      }
      return out;
    },
  },

  {
    name: 'github_create_pull_request',
    toolset: 'prs',
    readOnly: false,
    description: '创建 Pull Request。head 是源分支（跨仓库时写 "用户名:分支名"），base 是目标分支。',
    inputSchema: {
      type: 'object',
      properties: {
        owner: P.owner,
        repo: P.repo,
        title: { type: 'string', description: 'PR 标题。' },
        head: { type: 'string', description: '源分支名（跨 fork 时用 "用户名:分支名"）。' },
        base: { type: 'string', description: '目标分支名。' },
        body: { type: 'string', description: 'PR 描述。' },
        draft: { type: 'boolean', description: '是否草稿 PR，默认 false。' },
      },
      required: ['repo', 'title', 'head', 'base'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const body = pick(args, ['title', 'head', 'base', 'body', 'draft']);
      const { data } = await ctx.gh.request('POST', `${repoPath(owner, repo)}/pulls`, { body });
      return sPull(data);
    },
  },

  {
    name: 'github_update_pull_request',
    toolset: 'prs',
    readOnly: false,
    description: '修改 PR：标题、描述、状态（open/closed）、目标分支。',
    inputSchema: {
      type: 'object',
      properties: {
        owner: P.owner,
        repo: P.repo,
        pull_number: { type: 'integer' },
        title: { type: 'string' },
        body: { type: 'string' },
        state: { type: 'string', enum: ['open', 'closed'], description: '关闭 PR 用 closed。' },
        base: { type: 'string', description: '新的目标分支。' },
      },
      required: ['repo', 'pull_number'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const body = pick(args, ['title', 'body', 'state', 'base']);
      if (!Object.keys(body).length) throw new Error('没有提供任何要修改的字段。');
      const { data } = await ctx.gh.request('PATCH', `${repoPath(owner, repo)}/pulls/${args.pull_number}`, { body });
      return sPull(data);
    },
  },

  {
    name: 'github_merge_pull_request',
    toolset: 'prs',
    readOnly: false,
    description: '合并 PR。可指定合并方式（merge / squash / rebase）。',
    inputSchema: {
      type: 'object',
      properties: {
        owner: P.owner,
        repo: P.repo,
        pull_number: { type: 'integer' },
        merge_method: { type: 'string', enum: ['merge', 'squash', 'rebase'], description: '合并方式，默认 merge。' },
        commit_title: { type: 'string', description: '合并提交标题（可选）。' },
        commit_message: { type: 'string', description: '合并提交说明（可选）。' },
        sha: { type: 'string', description: '只有 PR 当前 head 等于该 sha 时才允许合并（可选，用于防并发）。' },
      },
      required: ['repo', 'pull_number'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const body = { merge_method: args.merge_method || 'merge' };
      if (args.commit_title) body.commit_title = args.commit_title;
      if (args.commit_message) body.commit_message = args.commit_message;
      if (args.sha) body.sha = args.sha;
      const { data } = await ctx.gh.request('PUT', `${repoPath(owner, repo)}/pulls/${args.pull_number}/merge`, { body });
      return { merged: data.merged ?? null, sha: data.sha ?? null, message: data.message ?? null, method: body.merge_method };
    },
  },

  {
    name: 'github_list_pr_files',
    toolset: 'prs',
    readOnly: true,
    description: '列出 PR 变更的文件（可带 diff patch）。',
    inputSchema: {
      type: 'object',
      properties: { owner: P.owner, repo: P.repo, pull_number: { type: 'integer' }, include_patch: { type: 'boolean', description: '是否附带 diff，默认 true。' }, per_page: P.per_page, page: P.page },
      required: ['repo', 'pull_number'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const { data } = await ctx.gh.request('GET', `${repoPath(owner, repo)}/pulls/${args.pull_number}/files`, { query: pageArgs(args, 30) });
      const files = (Array.isArray(data) ? data : []).map((f) => ({
        filename: f.filename,
        status: f.status,
        additions: f.additions,
        deletions: f.deletions,
        changes: f.changes,
        patch: args.include_patch === false ? undefined : clip(f.patch ?? '', 1500),
      }));
      return { count: files.length, files };
    },
  },

  {
    name: 'github_create_pr_review',
    toolset: 'prs',
    readOnly: false,
    description: '提交 PR 评审：APPROVE（通过）/ REQUEST_CHANGES（要求修改）/ COMMENT（仅评论）。可附带针对具体文件行的评论。',
    inputSchema: {
      type: 'object',
      properties: {
        owner: P.owner,
        repo: P.repo,
        pull_number: { type: 'integer' },
        event: { type: 'string', enum: ['APPROVE', 'REQUEST_CHANGES', 'COMMENT'], description: '评审结论。' },
        body: { type: 'string', description: '评审总评（Markdown）。' },
        comments: {
          type: 'array',
          description: '行级评论列表（可选）。',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: '文件路径。' },
              body: { type: 'string', description: '评论内容。' },
              line: { type: 'integer', description: '新文件中的行号。' },
              start_line: { type: 'integer', description: '多行评论的起始行号（可选）。' },
              side: { type: 'string', enum: ['LEFT', 'RIGHT'], description: 'LEFT=旧文件，RIGHT=新文件，默认 RIGHT。' },
            },
            required: ['path', 'body'],
          },
        },
      },
      required: ['repo', 'pull_number', 'event'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const body = { event: args.event };
      if (args.body) body.body = args.body;
      if (Array.isArray(args.comments) && args.comments.length) body.comments = args.comments;
      const { data } = await ctx.gh.request('POST', `${repoPath(owner, repo)}/pulls/${args.pull_number}/reviews`, { body });
      return { id: data.id ?? null, state: data.state ?? null, html_url: data.html_url ?? null };
    },
  },

  {
    name: 'github_request_reviewers',
    toolset: 'prs',
    readOnly: false,
    description: '为 PR 请求评审人。',
    inputSchema: {
      type: 'object',
      properties: { owner: P.owner, repo: P.repo, pull_number: { type: 'integer' }, reviewers: { type: 'array', items: { type: 'string' }, description: '评审人用户名列表。' } },
      required: ['repo', 'pull_number', 'reviewers'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const { data } = await ctx.gh.request('POST', `${repoPath(owner, repo)}/pulls/${args.pull_number}/requested_reviewers`, { body: { reviewers: args.reviewers } });
      return { number: data.number ?? args.pull_number, requested_reviewers: (data.requested_reviewers || []).map((u) => u.login) };
    },
  },
  // ===== Releases（发布） =====
  {
    name: 'github_list_releases',
    toolset: 'releases',
    readOnly: true,
    description: '列出仓库的 Release（按创建时间倒序）。',
    inputSchema: { type: 'object', properties: { owner: P.owner, repo: P.repo, per_page: P.per_page, page: P.page }, required: ['repo'] },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const { data } = await ctx.gh.request('GET', `${repoPath(owner, repo)}/releases`, { query: pageArgs(args, 20) });
      const releases = (Array.isArray(data) ? data : []).map(sRelease);
      return { count: releases.length, releases };
    },
  },

  {
    name: 'github_get_latest_release',
    toolset: 'releases',
    readOnly: true,
    description: '获取仓库最新的正式 Release。',
    inputSchema: { type: 'object', properties: { owner: P.owner, repo: P.repo }, required: ['repo'] },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const { data } = await ctx.gh.request('GET', `${repoPath(owner, repo)}/releases/latest`);
      return sRelease(data);
    },
  },

  {
    name: 'github_create_release',
    toolset: 'releases',
    readOnly: false,
    description: '创建 Release 并打 tag。若 tag 不存在，GitHub 会以 target_commitish 指向的提交创建该 tag。',
    inputSchema: {
      type: 'object',
      properties: {
        owner: P.owner,
        repo: P.repo,
        tag_name: { type: 'string', description: 'tag 名，例如 "v1.0.0"。' },
        name: { type: 'string', description: 'Release 标题，默认与 tag 相同。' },
        body: { type: 'string', description: 'Release 说明（Markdown）。' },
        target_commitish: { type: 'string', description: 'tag 指向的分支名或 commit sha，默认默认分支。' },
        draft: { type: 'boolean', description: '是否草稿，默认 false。' },
        prerelease: { type: 'boolean', description: '是否预发布，默认 false。' },
        generate_release_notes: { type: 'boolean', description: '是否让 GitHub 自动生成发布说明。' },
      },
      required: ['repo', 'tag_name'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const body = pick(args, ['tag_name', 'name', 'body', 'target_commitish', 'draft', 'prerelease', 'generate_release_notes']);
      const { data } = await ctx.gh.request('POST', `${repoPath(owner, repo)}/releases`, { body });
      return sRelease(data);
    },
  },

  {
    name: 'github_update_release',
    toolset: 'releases',
    readOnly: false,
    description: '修改 Release：标题、说明、是否草稿/预发布、tag。',
    inputSchema: {
      type: 'object',
      properties: {
        owner: P.owner,
        repo: P.repo,
        release_id: { type: 'integer', description: 'Release id（不是 tag）。' },
        tag_name: { type: 'string' },
        name: { type: 'string' },
        body: { type: 'string' },
        draft: { type: 'boolean' },
        prerelease: { type: 'boolean' },
        target_commitish: { type: 'string' },
      },
      required: ['repo', 'release_id'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const body = pick(args, ['tag_name', 'name', 'body', 'draft', 'prerelease', 'target_commitish']);
      if (!Object.keys(body).length) throw new Error('没有提供任何要修改的字段。');
      const { data } = await ctx.gh.request('PATCH', `${repoPath(owner, repo)}/releases/${args.release_id}`, { body });
      return sRelease(data);
    },
  },

  {
    name: 'github_list_tags',
    toolset: 'releases',
    readOnly: true,
    description: '列出仓库的 tag。',
    inputSchema: { type: 'object', properties: { owner: P.owner, repo: P.repo, per_page: P.per_page, page: P.page }, required: ['repo'] },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const { data } = await ctx.gh.request('GET', `${repoPath(owner, repo)}/tags`, { query: pageArgs(args, 30) });
      const tags = (Array.isArray(data) ? data : []).map((t) => ({ name: t.name, sha: t.commit?.sha ?? null, zipball_url: t.zipball_url ?? null, tarball_url: t.tarball_url ?? null }));
      return { count: tags.length, tags };
    },
  },

  // ===== Actions / CI（维护） =====
  {
    name: 'github_list_workflows',
    toolset: 'actions',
    readOnly: true,
    description: '列出仓库的 GitHub Actions 工作流。',
    inputSchema: { type: 'object', properties: { owner: P.owner, repo: P.repo }, required: ['repo'] },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const { data } = await ctx.gh.request('GET', `${repoPath(owner, repo)}/actions/workflows`);
      const workflows = (data.workflows || []).map((w) => ({ id: w.id, name: w.name, path: w.path, state: w.state }));
      return { total_count: data.total_count ?? workflows.length, workflows };
    },
  },

  {
    name: 'github_list_workflow_runs',
    toolset: 'actions',
    readOnly: true,
    description: '列出工作流运行记录（可按工作流、分支、状态、事件过滤），用于查看 CI 是否通过。',
    inputSchema: {
      type: 'object',
      properties: {
        owner: P.owner,
        repo: P.repo,
        workflow_id: { type: ['integer', 'string'], description: '工作流 id 或文件名（如 "ci.yml"）；省略则列出全部。' },
        branch: { type: 'string', description: '按分支过滤。' },
        status: { type: 'string', description: '按状态过滤：completed / success / failure / in_progress / queued / cancelled 等。' },
        event: { type: 'string', description: '按触发事件过滤：push / pull_request / workflow_dispatch 等。' },
        per_page: P.per_page,
        page: P.page,
      },
      required: ['repo'],
    },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const rp = repoPath(owner, repo);
      const query = { ...pageArgs(args, 20), branch: args.branch, status: args.status, event: args.event };
      const path = args.workflow_id ? `${rp}/actions/workflows/${enc(args.workflow_id)}/runs` : `${rp}/actions/runs`;
      const { data } = await ctx.gh.request('GET', path, { query });
      const runs = (data.workflow_runs || []).map(sRun);
      return { total_count: data.total_count ?? runs.length, count: runs.length, runs };
    },
  },

  {
    name: 'github_get_workflow_run',
    toolset: 'actions',
    readOnly: true,
    description: '获取某次工作流运行的详情，并附带 job 列表（含每一步的结果）。',
    inputSchema: { type: 'object', properties: { owner: P.owner, repo: P.repo, run_id: { type: 'integer', description: '工作流运行 id。' } }, required: ['repo', 'run_id'] },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      const rp = repoPath(owner, repo);
      const { data: run } = await ctx.gh.request('GET', `${rp}/actions/runs/${args.run_id}`);
      let jobs = [];
      try {
        const { data: jobData } = await ctx.gh.request('GET', `${rp}/actions/runs/${args.run_id}/jobs`, { query: { per_page: 50 } });
        jobs = (jobData.jobs || []).map((j) => ({
          id: j.id,
          name: j.name,
          status: j.status,
          conclusion: j.conclusion,
          started_at: j.started_at,
          completed_at: j.completed_at,
          runner_name: j.runner_name ?? null,
          html_url: j.html_url ?? null,
          steps: (j.steps || []).map((s) => ({ number: s.number, name: s.name, status: s.status, conclusion: s.conclusion })),
        }));
      } catch (err) {
        jobs = [{ error: err.message }];
      }
      return { ...sRun(run), jobs };
    },
  },

  {
    name: 'github_rerun_workflow_run',
    toolset: 'actions',
    readOnly: false,
    description: '重新运行某次工作流（需要 workflow / actions 写权限）。',
    inputSchema: { type: 'object', properties: { owner: P.owner, repo: P.repo, run_id: { type: 'integer' } }, required: ['repo', 'run_id'] },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      await ctx.gh.request('POST', `${repoPath(owner, repo)}/actions/runs/${args.run_id}/rerun`);
      return { ok: true, run_id: args.run_id, message: '已请求重新运行该工作流。' };
    },
  },

  {
    name: 'github_cancel_workflow_run',
    toolset: 'actions',
    readOnly: false,
    description: '取消正在运行的工作流。',
    inputSchema: { type: 'object', properties: { owner: P.owner, repo: P.repo, run_id: { type: 'integer' } }, required: ['repo', 'run_id'] },
    async handler(args, ctx) {
      const { owner, repo } = await ctx.resolveRepo(args);
      await ctx.gh.request('POST', `${repoPath(owner, repo)}/actions/runs/${args.run_id}/cancel`);
      return { ok: true, run_id: args.run_id, message: '已请求取消该工作流。' };
    },
  },

  // ===== 搜索 =====
  {
    name: 'github_search_repositories',
    toolset: 'search',
    readOnly: true,
    description: '搜索 GitHub 仓库。q 支持 GitHub 搜索语法，例如 "mcp server language:python stars:>100"。',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: '搜索关键词（GitHub 搜索语法）。' },
        sort: { type: 'string', enum: ['stars', 'forks', 'help-wanted-issues', 'updated'], description: '排序字段。' },
        order: { type: 'string', enum: ['asc', 'desc'], description: '排序方向。' },
        per_page: P.per_page,
        page: P.page,
      },
      required: ['q'],
    },
    async handler(args, ctx) {
      const { data } = await ctx.gh.request('GET', '/search/repositories', { query: { ...pageArgs(args, 10), q: args.q, sort: args.sort, order: args.order } });
      const items = (data.items || []).map(sRepo);
      return { total_count: data.total_count ?? 0, incomplete_results: data.incomplete_results ?? false, count: items.length, items };
    },
  },

  {
    name: 'github_search_code',
    toolset: 'search',
    readOnly: true,
    description: '在 GitHub 上搜索代码（需要 GITHUB_TOKEN；建议用 "repo:owner/name" 限定仓库）。',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: '搜索语法，例如 "fetch repo:owner/name"。' },
        per_page: P.per_page,
        page: P.page,
      },
      required: ['q'],
    },
    async handler(args, ctx) {
      if (!ctx.gh.authenticated) throw new Error('代码搜索必须认证：请设置 GITHUB_TOKEN。');
      const { data } = await ctx.gh.request('GET', '/search/code', { query: { ...pageArgs(args, 10), q: args.q } });
      const items = (data.items || []).map((i) => ({ name: i.name, path: i.path, sha: i.sha, html_url: i.html_url, repository: i.repository?.full_name ?? null }));
      return { total_count: data.total_count ?? 0, incomplete_results: data.incomplete_results ?? false, count: items.length, items };
    },
  },

  {
    name: 'github_search_issues',
    toolset: 'search',
    readOnly: true,
    description: '搜索 Issue / PR。q 支持 GitHub 搜索语法，例如 "repo:owner/name is:issue is:open label:bug"。',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: '搜索语法。' },
        sort: { type: 'string', enum: ['comments', 'reactions', 'created', 'updated'], description: '排序字段。' },
        order: { type: 'string', enum: ['asc', 'desc'], description: '排序方向。' },
        per_page: P.per_page,
        page: P.page,
      },
      required: ['q'],
    },
    async handler(args, ctx) {
      const { data } = await ctx.gh.request('GET', '/search/issues', { query: { ...pageArgs(args, 10), q: args.q, sort: args.sort, order: args.order } });
      const items = (data.items || []).map(sIssue);
      return { total_count: data.total_count ?? 0, incomplete_results: data.incomplete_results ?? false, count: items.length, items };
    },
  },
];

// ---------- 引导式提示词（MCP Prompts） ----------

export const PROMPTS = [
  {
    name: 'publish_project',
    title: '把项目发布到 GitHub',
    description: '按步骤把本地项目发布成一个新的 GitHub 仓库（含 README、.gitignore、LICENSE）。',
    arguments: [
      { name: 'project_name', description: '项目名（同时也是仓库名）', required: true },
      { name: 'description', description: '一句话项目描述', required: false },
      { name: 'visibility', description: 'public 或 private', required: false },
    ],
    build(args) {
      return [
        `请帮我把项目「${args.project_name || '<项目名>'}」发布到 GitHub。${args.description ? `项目描述：${args.description}。` : ''}${args.visibility ? `可见性：${args.visibility}。` : ''}`,
        '',
        '按下面的顺序执行：',
        '1. 用 github_get_me 确认当前登录账号和 token 权限（需要 repo 权限）。',
        '2. 用 github_create_repo 创建仓库（auto_init=true，可按需带 gitignore_template / license_template）。',
        '3. 整理要发布的文件清单（跳过 .git、node_modules、构建产物、密钥文件）。',
        '4. 用 github_push_files 一次性提交所有文件（只产生一个 commit），commit message 写清用途。',
        '5. 用 github_get_repo 和 github_list_contents 验证内容已经上库。',
        '6. 如果需要发版，再用 github_create_release 创建 v0.1.0 之类的 Release。',
        '',
        '注意：不要把任何 token、口令、私钥写进仓库；提交前先确认文件内容。',
      ].join('\n');
    },
  },
  {
    name: 'triage_issues',
    title: 'Issue 分诊与维护',
    description: '检查仓库里待处理的 Issue，分类打标签、回复并决定是否关闭。',
    arguments: [
      { name: 'repo', description: '目标仓库，格式 owner/repo', required: true },
      { name: 'label_focus', description: '要重点关注的标签（可选）', required: false },
    ],
    build(args) {
      return [
        `请帮我分诊仓库 ${args.repo || '<owner/repo>'} 里待处理的 Issue。${args.label_focus ? `重点关注标签：${args.label_focus}。` : ''}`,
        '',
        '步骤：',
        '1. github_list_labels 看一下仓库现有标签；必要时用 github_create_label 补建缺失的标签。',
        '2. github_list_issues 拉取 open 状态的 Issue，挑出需要处理的。',
        '3. 逐个 github_get_issue（含评论）阅读上下文，判断：重复 / 需要信息 / 确认的 bug / 待实现的 feature。',
        '4. 用 github_add_issue_comment 给出回应；用 github_update_issue 补上标签与负责人。',
        '5. 已解决的 Issue 用 github_update_issue 关闭（state=closed，state_reason 选 completed 或 not_planned）。',
        '',
        '原则：只做有把握的改动，不确定的先在评论里说明理由并询问。',
      ].join('\n');
    },
  },
  {
    name: 'review_pull_request',
    title: '评审 Pull Request',
    description: '阅读 PR 的改动，给出评审意见并提交评审结论。',
    arguments: [
      { name: 'repo', description: '目标仓库，格式 owner/repo', required: true },
      { name: 'pull_number', description: 'PR 编号', required: true },
    ],
    build(args) {
      return [
        `请评审 ${args.repo || '<owner/repo>'} 的 PR #${args.pull_number || '<编号>'}。`,
        '',
        '步骤：',
        '1. github_get_pull_request 读取 PR 描述、变更文件和已有评审。',
        '2. 结合 github_get_file / github_search_code / github_list_commits 查看相关上下文代码。',
        '3. 列出：正确的部分、潜在缺陷（含具体文件与行号）、缺失的测试、风格问题。',
        '4. 用 github_create_pr_review 提交评审：严重问题用 REQUEST_CHANGES，小问题用 COMMENT，没问题用 APPROVE。',
        '5. 需要 CI 结果时用 github_list_workflow_runs 查看该 PR 的运行状态。',
      ].join('\n');
    },
  },
  {
    name: 'release_new_version',
    title: '发布新版本',
    description: '提升版本号、创建 tag 并发布 Release。',
    arguments: [
      { name: 'repo', description: '目标仓库，格式 owner/repo', required: true },
      { name: 'version', description: '版本号，例如 v1.2.0', required: true },
    ],
    build(args) {
      return [
        `请为 ${args.repo || '<owner/repo>'} 发布版本 ${args.version || '<vX.Y.Z>'}。`,
        '',
        '步骤：',
        '1. github_list_commits 查看上一个版本之后的提交，整理变更要点。',
        '2. github_get_latest_release / github_list_tags 确认不会是重复 tag。',
        '3. 如有需要，用 github_put_file 更新版本号文件并写清 commit message。',
        '4. github_create_release 创建 Release（tag_name=版本号，body 写发布说明，按需设置 prerelease / generate_release_notes）。',
        '5. github_list_workflow_runs 确认发版相关的 CI 是否通过。',
      ].join('\n');
    },
  },
];