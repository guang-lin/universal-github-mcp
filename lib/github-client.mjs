/**
 * GitHub REST API 客户端（零依赖，基于 Node 18+ 内置 fetch）
 * 只做三件事：拼请求、带认证、把 GitHub 的错误翻译成人能看懂的中文提示。
 */

const API_VERSION = '2022-11-28';
const USER_AGENT = 'universal-github-mcp/1.0.0';

export class GitHubError extends Error {
  constructor(message, opts = {}) {
    super(message);
    this.name = 'GitHubError';
    this.status = opts.status ?? 0;
    this.hint = opts.hint ?? '';
    this.body = opts.body ?? null;
  }
}

export class GitHubClient {
  constructor({ token = '', apiUrl = 'https://api.github.com', log = () => {}, fetchImpl = globalThis.fetch } = {}) {
    this.token = String(token || '').trim();
    this.apiUrl = String(apiUrl || 'https://api.github.com').replace(/\/+$/, '');
    this.log = log;
    this.fetchImpl = fetchImpl;
    this.rateLimit = null;
    this._me = null;
  }

  get authenticated() {
    return this.token.length > 0;
  }

  buildHeaders(extra = {}) {
    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': API_VERSION,
      'User-Agent': USER_AGENT,
      ...extra,
    };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    return headers;
  }

  updateRateLimit(headers) {
    if (!headers || typeof headers.get !== 'function') return;
    const remaining = headers.get('x-ratelimit-remaining');
    if (remaining === null) return;
    this.rateLimit = {
      limit: Number(headers.get('x-ratelimit-limit') || 0),
      remaining: Number(remaining),
      reset: Number(headers.get('x-ratelimit-reset') || 0),
      used: Number(headers.get('x-ratelimit-used') || 0),
    };
  }

  /**
   * 统一的请求入口。
   * 返回值：{ data, headers, status }
   */
  async request(method, path, { query, body, headers = {} } = {}) {
    const url = new URL(this.apiUrl + path);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null || value === '') continue;
        url.searchParams.set(key, Array.isArray(value) ? value.join(',') : String(value));
      }
    }

    const init = { method, headers: this.buildHeaders(headers) };
    if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    let res;
    try {
      res = await this.fetchImpl(url, init);
    } catch (err) {
      // fetch 抛出的错误只有一句 "fetch failed"，真正的原因在 err.cause 里（证书、DNS、超时、代理等）
      const cause = err?.cause;
      const code = cause?.code || cause?.errno || '';
      const causeMsg = cause?.message || '';
      const detail = [err?.message ?? String(err), causeMsg, code].filter(Boolean).join(' / ');
      let hint = '请检查网络或代理设置（HTTPS_PROXY 环境变量）。';
      if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|DEPTH_ZERO/i.test(code + ' ' + causeMsg)) {
        hint = 'GitHub 的 HTTPS 证书无法校验：常见于公司/校园网做 TLS 拦截，或系统根证书不全。用 `node --use-system-ca server.mjs` 启动（Node 22+），或给客户端配置里加 NODE_EXTRA_CA_CERTS=<你的根证书.pem>。';
      } else if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
        hint = '域名解析失败：检查 DNS 或代理。访问 github.com 受限的网络需要配置 HTTPS_PROXY，或使用 GITHUB_API_URL 指向你的 GitHub Enterprise。';
      } else if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') {
        hint = '连接被拒绝或超时：检查代理设置与防火墙，稍后重试。';
      }
      throw new GitHubError(`无法连接 GitHub API（${url.host}）：${detail}`, { hint });
    }

    this.updateRateLimit(res.headers);
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    if (!res.ok) throw this.buildError(method, path, res, data, text);
    return { data, headers: res.headers, status: res.status };
  }

  buildError(method, path, res, data, text) {
    const status = res.status;
    const ghMessage = data && typeof data === 'object' && data.message ? data.message : String(text || '').slice(0, 200);
    let hint = '';
    if (status === 401) {
      hint = 'Token 无效或已过期，请检查 GITHUB_TOKEN。';
    } else if (status === 403) {
      if (/rate limit/i.test(ghMessage)) {
        const reset = res.headers.get('x-ratelimit-reset');
        const when = reset ? new Date(Number(reset) * 1000).toLocaleString('zh-CN') : '';
        hint = `触发 GitHub 速率限制${when ? `，预计 ${when} 重置` : ''}。未认证请求仅 60 次/小时，配置 GITHUB_TOKEN 可提升到 5000 次/小时。`;
      } else {
        hint = '权限不足：检查 token 的 scopes（经典 token 通常需要 repo、workflow，创建仓库还需要 public_repo/repo），fine-grained token 需要包含目标仓库及对应写权限；组织仓库还需完成 SSO 授权。';
      }
    } else if (status === 404) {
      hint = '资源不存在，或当前 token 无权访问（私有仓库需要相应权限）。请检查 owner / repo / 编号是否写错。';
    } else if (status === 409) {
      hint = '仓库状态冲突（例如空仓库尚无提交、合并存在冲突等）。';
    } else if (status === 422) {
      const detail = Array.isArray(data?.errors)
        ? data.errors.map((e) => e.message || e.code || JSON.stringify(e)).join('; ')
        : '';
      hint = `参数校验失败${detail ? `：${detail}` : ''}`;
    } else if (status === 429) {
      hint = '请求过于频繁（secondary rate limit），请稍后重试。';
    } else if (status >= 500) {
      hint = 'GitHub 服务端错误，请稍后重试。';
    }

    const head = `GitHub API ${method} ${path} 失败（HTTP ${status}）${ghMessage ? `：${ghMessage}` : ''}`;
    return new GitHubError(hint ? `${head}\n提示：${hint}` : head, { status, hint, body: data ?? text });
  }

  async getAuthenticatedUser() {
    if (this._me) return this._me;
    const { data } = await this.request('GET', '/user');
    this._me = data;
    return data;
  }
}