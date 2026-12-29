// 用 node 自己的 fetch 验证 GitHub 令牌。
// 为什么不用 Invoke-WebRequest / curl：Windows 的 schannel 在部分代理、证书拦截环境下会报
// “安全包中没有可用的凭证”（SEC_E_NO_CREDENTIALS），而 node --use-system-ca 可以正常走通。
//
// 用法（PowerShell）：
//   $env:GH_VERIFY_TOKEN = "ghp_xxx"; node --use-system-ca scripts\verify-token.mjs
// 输出：一行 JSON  { status, scopes, login, body }；网络异常时 { status: 0, error, code }
// 退出码始终为 0，由调用方根据 status 判断。
const token = process.env.GH_VERIFY_TOKEN || process.env.GITHUB_TOKEN || '';
const url = process.env.GH_VERIFY_URL || 'https://api.github.com/user';
if (!token) {
  console.log(JSON.stringify({ status: 0, error: '缺少 GH_VERIFY_TOKEN 环境变量' }));
  process.exit(0);
}
try {
  const r = await fetch(url, {
    headers: {
      Authorization: 'Bearer ' + token,
      'User-Agent': 'universal-github-mcp-setup',
      Accept: 'application/vnd.github+json'
    }
  });
  const text = await r.text();
  let login = '';
  try { login = JSON.parse(text).login || ''; } catch {}
  console.log(JSON.stringify({
    status: r.status,
    scopes: r.headers.get('x-oauth-scopes') || '',
    login,
    body: text
  }));
} catch (e) {
  console.log(JSON.stringify({
    status: 0,
    error: String((e && e.message) || e),
    code: String((e && e.cause && e.cause.code) || '')
  }));
}