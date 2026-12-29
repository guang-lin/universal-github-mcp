<#
  universal-github-mcp 一键接入向导（Windows PowerShell 5.1+）

  做什么：
    1. 让你粘贴 GitHub 令牌（输入时隐藏，不显示在屏幕上）
    2. 调 GitHub API 验证令牌，拿到你的登录名
    3. 自动找出本机已装的 MCP 客户端（Codex / Claude Code / Claude Desktop / Cursor / Cline / Windsurf / WorkBuddy / DeepSeek Harness）
    4. 把 universal-github-mcp 写进你选中的客户端配置（先备份原文件）
    5. 打印下一步：重启客户端、怎么确认接上了

  用法：
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\setup.ps1
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\setup.ps1 -Clients codex
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\setup.ps1 -DryRun      # 只看会改什么，不落盘
#>
[CmdletBinding()]
param(
  [string]$Token,
  [string[]]$Clients,
  [string]$Owner,
  [switch]$SkipVerify,
  [switch]$DryRun,
  [switch]$ReadOnly
)

$ErrorActionPreference = 'Stop'
if ($Clients) {
  $Clients = @($Clients | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
}
if (-not $env:APPDATA) { $env:APPDATA = Join-Path $env:USERPROFILE 'AppData\Roaming' }
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch {}

$Here    = Split-Path -Parent $MyInvocation.MyCommand.Path
$Root    = Split-Path -Parent $Here
$Server  = (Join-Path $Root 'server.mjs') -replace '\\', '/'
if (-not (Test-Path $Server)) { Write-Host "找不到 server.mjs：$Server" -ForegroundColor Red; exit 1 }

$NodeCmd = (Get-Command node -ErrorAction SilentlyContinue)
if (-not $NodeCmd) { Write-Host "找不到 node，请先安装 Node.js 18+：https://nodejs.org" -ForegroundColor Red; exit 1 }
$NodeExe = $NodeCmd.Source -replace '\\', '/'
$NodeVer = (& $NodeCmd.Source -v) -replace '^v', ''
$NodeMajor = [int]($NodeVer.Split('.')[0])
$UseSystemCa = ($NodeMajor -ge 22)

function Line($t = '') { Write-Host $t }
function Title($t) { Write-Host ''; Write-Host ('=' * 60) -ForegroundColor DarkGray; Write-Host ('  ' + $t) -ForegroundColor Cyan; Write-Host ('=' * 60) -ForegroundColor DarkGray }

Title 'universal-github-mcp 一键接入向导'
Line "  server.mjs : $Server"
Line "  node       : $NodeExe (v$NodeVer)"
if ($UseSystemCa) { Line '  证书参数   : 会加 --use-system-ca（Node 22+，兼容公司/校园网 HTTPS 拦截）' }
else { Line '  证书参数   : Node 版本低于 22，不加 --use-system-ca' }

# ---------- 1. 令牌 ----------
if (-not $Token) {
  Title '第 1 步：粘贴你的 GitHub 令牌'
  Line '  还没有令牌？打开 https://github.com/settings/tokens/new'
  Line '  勾上 repo（要动 Actions 再勾 workflow），生成后复制那一串 ghp_ 开头的东西。'
  Line '  注意：粘贴时屏幕上不会显示任何字符，这是正常的，粘完直接回车。'
  Line ''
  $sec = Read-Host '  粘贴令牌' -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
  try { $Token = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}
$Token = ($Token + '').Trim()
if (-not $Token) { Write-Host '  没有拿到令牌，已退出。' -ForegroundColor Yellow; exit 2 }
if ($Token -notmatch '^(ghp_|github_pat_|gho_|ghu_|ghs_)') {
  Write-Host '  ⚠ 这看起来不像 GitHub 令牌（通常以 ghp_ 或 github_pat_ 开头），仍会继续尝试。' -ForegroundColor Yellow
}

# ---------- 2. 验证 ----------
Title '第 2 步：验证令牌'
$login = $Owner
$scopes = ''
if ($SkipVerify) {
  Line '  已按 -SkipVerify 跳过联网验证。'
} else {
  # Windows 自带的 schannel（Invoke-WebRequest / curl）在部分代理、证书拦截环境下会报
  # “安全包中没有可用的凭证”。改用 node 自己的 fetch 去问 GitHub，Node 22+ 自动 --use-system-ca。
  $VerifyScript = Join-Path $Here 'verify-token.mjs'
  $vArgs = @()
  if ($UseSystemCa) { $vArgs += '--use-system-ca' }
  $vArgs += $VerifyScript
  $oldTok = $env:GH_VERIFY_TOKEN
  $env:GH_VERIFY_TOKEN = $Token
  try {
    $rawOut = (& $NodeCmd.Source @vArgs 2>&1 | Out-String)
  } finally {
    if ($null -eq $oldTok) { Remove-Item Env:\GH_VERIFY_TOKEN -ErrorAction SilentlyContinue } else { $env:GH_VERIFY_TOKEN = $oldTok }
  }
  $vr = $null
  foreach ($ln in @(('' + $rawOut) -split "`r?`n")) {
    $t = ($ln + '').Trim()
    if ($t.StartsWith('{')) { try { $vr = $t | ConvertFrom-Json } catch {} }
  }
  if (-not $vr) {
    Write-Host ('  ✗ 验证失败：' + ('' + $rawOut).Trim()) -ForegroundColor Red
    Write-Host '    网络不通可以先加 -SkipVerify 跳过验证（不影响后续写入配置）。' -ForegroundColor Yellow
    exit 1
  }
  if ([int]$vr.status -eq 200) {
    $login = [string]$vr.login
    $scopes = [string]$vr.scopes
    Write-Host "  ✓ 令牌有效，登录名：$login" -ForegroundColor Green
    if ($scopes) {
      Write-Host "    令牌权限：$scopes"
      if ($scopes -notmatch 'repo') { Write-Host '    ⚠ 没看到 repo 权限，写仓库可能会失败。' -ForegroundColor Yellow }
    } else {
      Line '    (这是 fine-grained token，不带 scopes 头，属正常)'
    }
  } elseif ([int]$vr.status -eq 401) {
    Write-Host '  ✗ 令牌无效或已过期（HTTP 401）。请重新生成一个。' -ForegroundColor Red
    exit 1
  } elseif ([int]$vr.status -eq 403) {
    Write-Host '  ✗ 被拒绝（HTTP 403），可能是限速或权限问题。' -ForegroundColor Red
    exit 1
  } else {
    Write-Host ('  ✗ 验证失败：' + [string]$vr.error + ' ' + [string]$vr.code) -ForegroundColor Red
    Write-Host '    网络不通可以先加 -SkipVerify 跳过验证。' -ForegroundColor Yellow
    if ([string]$vr.code -match 'CERT|SELF_SIGNED|UNABLE_TO_VERIFY') {
      Write-Host '    提示：这台电脑的 HTTPS 证书需要系统证书库，请用 Node 22+ 运行向导（会自动加 --use-system-ca）。' -ForegroundColor Yellow
    }
    exit 1
  }
}
if (-not $login) { $login = '' }

# ---------- 3. 找客户端 ----------
Title '第 3 步：检测 MCP 客户端'
$all = @(
  @{ Id = 'codex';          Name = 'Codex 桌面端 / CLI'; Kind = 'toml'; Path = (Join-Path $env:USERPROFILE '.codex\config.toml') },
  @{ Id = 'claude-code';    Name = 'Claude Code';        Kind = 'json'; Path = (Join-Path $env:USERPROFILE '.claude.json'); EntryType = 'stdio' },
  @{ Id = 'claude-desktop'; Name = 'Claude Desktop';     Kind = 'json'; Path = (Join-Path $env:APPDATA 'Claude\claude_desktop_config.json') },
  @{ Id = 'cursor';         Name = 'Cursor';             Kind = 'json'; Path = (Join-Path $env:USERPROFILE '.cursor\mcp.json') },
  @{ Id = 'cline';          Name = 'Cline (VS Code 插件)'; Kind = 'json'; Path = (Join-Path $env:APPDATA 'Code\User\globalStorage\saoudrizwan.claude-dev\settings\cline_mcp_settings.json') },
  @{ Id = 'windsurf';       Name = 'Windsurf';           Kind = 'json'; Path = (Join-Path $env:USERPROFILE '.codeium\windsurf\mcp_config.json') },
  @{ Id = 'workbuddy';      Name = 'WorkBuddy';          Kind = 'json'; Path = (Join-Path $env:USERPROFILE '.workbuddy\mcp.json'); EntryType = 'stdio' },
  @{ Id = 'dsh';            Name = 'DeepSeek Harness';   Kind = 'dsh';  Path = (Join-Path $env:USERPROFILE '.dsh\profiles\desktop\cordis.patch.yml') }
)

$found = @()
foreach ($c in $all) {
  $exists = $false
  try { $exists = Test-Path -LiteralPath $c.Path } catch { $exists = $false }
  $c.Exists = $exists
  if ($exists) { $found += $c }
}

Line ''
if ($found.Count -eq 0) {
  Write-Host '  没自动发现已知客户端。' -ForegroundColor Yellow
  Line '  你可以手动把下面这段配置贴到任意 MCP 客户端里：'
  Line ''
  $manual = [ordered]@{ mcpServers = @{ github = [ordered]@{ command = $NodeExe; args = @(if ($UseSystemCa) { '--use-system-ca' }; $Server); env = [ordered]@{ GITHUB_TOKEN = $Token; GITHUB_DEFAULT_OWNER = $login } } } } | ConvertTo-Json -Depth 8
  Write-Host $manual -ForegroundColor DarkGray
  exit 0
}

$i = 0
foreach ($c in $found) { $i++; Line ("  [$i] " + $c.Name.PadRight(22) + ' ' + $c.Path) }
Line ''

$picked = @()
if ($Clients) {
  if ($Clients -contains 'all' -or $Clients -contains 'a') { $picked = $found }
  else {
    foreach ($id in $Clients) {
      $hit = $found | Where-Object { $_.Id -eq $id }
      if ($hit) { $picked += $hit }
    }
  }
} else {
  Write-Host '  输入要接入的编号（多个用逗号，a=全部，回车=取消）：' -NoNewline
  $sel = (Read-Host).Trim()
  if ($sel -eq '' ) { Write-Host '  已取消。' -ForegroundColor Yellow; exit 0 }
  if ($sel -eq 'a' -or $sel -eq 'A') { $picked = $found }
  else {
    foreach ($p in ($sel -split ',')) {
      $n = 0
      if ([int]::TryParse($p.Trim(), [ref]$n) -and $n -ge 1 -and $n -le $found.Count) { $picked += $found[$n - 1] }
    }
  }
}
if ($picked.Count -eq 0) { Write-Host '  没有选中任何客户端，已退出。' -ForegroundColor Yellow; exit 0 }

# ---------- 4. 写入 ----------
Title '第 4 步：写入配置'

$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'

foreach ($c in $picked) {
  $path = $c.Path
  if ($DryRun) { Line "[DryRun] 将修改 $path"; continue }

  try {
    if ($c.Kind -eq 'json') {
      $json = $null
      if (Test-Path -LiteralPath $path) {
        Copy-Item -LiteralPath $path -Destination "$path.bak-$Stamp" -Force
        $raw = [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)
        if ($raw.Trim()) { $json = $raw | ConvertFrom-Json }
      }
      if (-not $json) { $json = New-Object psobject }
      if (-not ($json.PSObject.Properties.Name -contains 'mcpServers')) {
        $json | Add-Member -NotePropertyName mcpServers -NotePropertyValue (New-Object psobject) -Force
      }
      $entry = [ordered]@{ command = $NodeExe; args = @(if ($UseSystemCa) { '--use-system-ca' }; $Server); env = [ordered]@{ GITHUB_TOKEN = $Token } }
      if ($login) { $entry.env['GITHUB_DEFAULT_OWNER'] = $login }
      if ($ReadOnly) { $entry.args = @($entry.args) + '--read-only' }
      if ($c.EntryType) {
        $withType = [ordered]@{ type = $c.EntryType }
        foreach ($k in $entry.Keys) { $withType[$k] = $entry[$k] }
        $entry = $withType
      }
      $json.mcpServers | Add-Member -NotePropertyName github -NotePropertyValue ([pscustomobject]$entry) -Force
      $out = $json | ConvertTo-Json -Depth 30
      [IO.File]::WriteAllText($path, $out, (New-Object Text.UTF8Encoding($false)))
      Write-Host "  ✓ 已写入 $($c.Name)" -ForegroundColor Green
      if ($c.Id -eq 'workbuddy') {
        # WorkBuddy 的“我的 MCP”只认“已批准”的条目：它把 sha256(信任材料)::名字 存进 mcp-approvals.json。
        # 不写这条记录的话，即使 mcp.json 里有了也不会出现在界面里，只能在界面里手动“+ 添加 MCP”。
        try {
          $apPath = Join-Path (Split-Path -Parent $path) 'mcp-approvals.json'
          $ap = $null
          if (Test-Path -LiteralPath $apPath) {
            $apRaw = [IO.File]::ReadAllText($apPath, [Text.Encoding]::UTF8)
            if ($apRaw.Trim()) { $ap = $apRaw | ConvertFrom-Json }
          }
          if (-not $ap) { $ap = New-Object psobject }
          $argSorted = [string[]]@($entry.args | ForEach-Object { [string]$_ })
          [Array]::Sort($argSorted, [StringComparer]::Ordinal)
          $envKeys = @($entry.env.Keys | Sort-Object)
          $material = (@([string]$entry.command, ($argSorted -join ','), ($envKeys -join ',')) -join '|')
          $sha = [Security.Cryptography.SHA256]::Create()
          try { $hash = (($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($material))) | ForEach-Object { $_.ToString('x2') }) -join '' } finally { $sha.Dispose() }
          $apKey = $hash + '::github'
          $has = $false
          foreach ($pn in $ap.PSObject.Properties.Name) { if ($pn -eq $apKey) { $has = $true } }
          if (-not $has) {
            if (Test-Path -LiteralPath $apPath) { Copy-Item -LiteralPath $apPath -Destination "$apPath.bak-$Stamp" -Force }
            $ap | Add-Member -NotePropertyName $apKey -NotePropertyValue ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) -Force
            [IO.File]::WriteAllText($apPath, ($ap | ConvertTo-Json -Depth 10), (New-Object Text.UTF8Encoding($false)))
            Line '    已写入 WorkBuddy 的 MCP 批准记录（重启后直接出现，不用手动添加）'
          }
        } catch {
          Write-Host "    ! 没能写入 WorkBuddy 批准记录：$($_.Exception.Message)" -ForegroundColor Yellow
          Line '     重启后若“我的 MCP”里仍然没有 github，就在“MCP 服务管理”点“+ 添加 MCP”手动加一次。'
        }
      }
    }
    elseif ($c.Kind -eq 'dsh') {
      # DeepSeek Harness（DSH）：cordis.patch.yml 是 YAML 数组，MCP 服务必须放进 `- insert:` 的列表里
      $raw2 = ''
      if (Test-Path -LiteralPath $path) {
        Copy-Item -LiteralPath $path -Destination "$path.bak-$Stamp" -Force
        $raw2 = [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)
      }
      $lines = New-Object System.Collections.Generic.List[string]
      foreach ($ln in @($raw2 -split "`r?`n")) { $lines.Add($ln) }

      $item = New-Object System.Collections.Generic.List[string]
      $item.Add('    - id: mcp-server-github')
      $item.Add('      name: "@deepseek-ai/dsh-mcp-manager/server"')
      $item.Add('      config:')
      $item.Add('        serverName: github')
      $item.Add('        transport: stdio')
      $item.Add('        command: ' + $NodeExe)
      $item.Add('        args:')
      $dshArgs = @(if ($UseSystemCa) { '--use-system-ca' }; $Server)
      if ($ReadOnly) { $dshArgs += '--read-only' }
      foreach ($a in $dshArgs) { $item.Add('          - ' + $a) }
      $item.Add('        env:')
      $item.Add('          GITHUB_TOKEN: ' + $Token)
      if ($login) { $item.Add('          GITHUB_DEFAULT_OWNER: ' + $login) }

      # 在整个 YAML 文件里查找已有的 mcp-server-github 条目（可能位于任意一个 insert 块）
      $ranges = @()
      for ($k = 0; $k -lt $lines.Count; $k++) {
        if ($lines[$k] -match '^    - id:\s*mcp-server-github\s*$') {
          $s = $k
          $e = $k
          for ($m = $k + 1; $m -lt $lines.Count; $m++) {
            $t = $lines[$m]
            if ($t.Trim() -eq '') { break }
            if ($t -match '^\s{5,}') { $e = $m; continue }
            break
          }
          $ranges += ,@($s, $e)
          $k = $e
        }
      }
      if ($ranges.Count -gt 0) {
        # 保留最后一个条目的位置并原地更新，删掉其余重复条目（从后往前删，避免下标错位）
        $keep = $ranges[$ranges.Count - 1]
        $lines.RemoveRange($keep[0], $keep[1] - $keep[0] + 1)
        $lines.InsertRange($keep[0], $item)
        for ($ri = $ranges.Count - 2; $ri -ge 0; $ri--) {
          $r = $ranges[$ri]
          $lines.RemoveRange($r[0], $r[1] - $r[0] + 1)
        }
      }
      else {
        # 没有找到：追加到最后一个 `- insert:` 列表末尾；文件里没有 insert 块就新建一个
        $insertAt = -1
        for ($k = 0; $k -lt $lines.Count; $k++) { if ($lines[$k] -match '^- insert:\s*$') { $insertAt = $k } }
        if ($insertAt -lt 0) {
          if ($lines.Count -gt 0 -and $lines[$lines.Count - 1].Trim() -ne '') { $lines.Add('') }
          $lines.Add('- insert:')
          foreach ($x in $item) { $lines.Add($x) }
        }
        else {
          $end = $insertAt
          for ($k = $insertAt + 1; $k -lt $lines.Count; $k++) {
            if ($lines[$k].Trim() -eq '') { continue }
            if ($lines[$k] -match '^\s{4,}') { $end = $k } else { break }
          }
          $lines.InsertRange($end + 1, $item)
        }
      }
      $text = (($lines -join "`n").TrimEnd() + "`n")
      [IO.File]::WriteAllText($path, $text, (New-Object Text.UTF8Encoding($false)))
      Write-Host "  ✓ 已写入 $($c.Name)  ->  $path" -ForegroundColor Green
    }
    else {
      # TOML（codex）
      $raw = ''
      if (Test-Path -LiteralPath $path) {
        Copy-Item -LiteralPath $path -Destination "$path.bak-$Stamp" -Force
        $raw = [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)
      }
      # 删掉已有的 [mcp_servers.github] / [mcp_servers.github.*] 段
      $lines = @($raw -split "`r?`n")
      $keep = New-Object System.Collections.Generic.List[string]
      $skip = $false
      foreach ($ln in $lines) {
        if ($ln -match '^\s*\[') { $skip = ($ln -match '^\s*\[mcp_servers\.github(\]|\.)') }
        if (-not $skip) { $keep.Add($ln) }
      }
      $head = ($keep -join "`n").TrimEnd()
      $argsList = @()
      if ($UseSystemCa) { $argsList += '"--use-system-ca"' }
      $argsList += ('"' + $Server + '"')
      if ($ReadOnly) { $argsList += '"--read-only"' }
      $block = @(
        ''
        '[mcp_servers.github]'
        ('command = "' + $NodeExe + '"')
        ('args = [' + ($argsList -join ', ') + ']')
        ''
        '[mcp_servers.github.env]'
        ('GITHUB_TOKEN = "' + $Token + '"')
      )
      if ($login) { $block += ('GITHUB_DEFAULT_OWNER = "' + $login + '"') }
      $block += ''
      $final = if ($head) { $head + "`n" + ($block -join "`n") } else { ($block -join "`n") }
      [IO.File]::WriteAllText($path, $final, (New-Object Text.UTF8Encoding($false)))
      Write-Host "  ✓ 已写入 $($c.Name)  ->  $path" -ForegroundColor Green
    }
    if (Test-Path -LiteralPath "$path.bak-$Stamp") { Line "    备份：$path.bak-$Stamp" }
  } catch {
    Write-Host "  ✗ 写入 $($c.Name) 失败：$($_.Exception.Message)" -ForegroundColor Red
  }
}

# ---------- 4.5 回读确认 ----------
$okList = @()
$failList = @()
if (-not $DryRun) {
  foreach ($c in $picked) {
    $good = $false
    try {
      if (Test-Path -LiteralPath $c.Path) {
        $t = [IO.File]::ReadAllText($c.Path, [Text.Encoding]::UTF8)
        if ($t.Contains($Token) -and ($t -match '(?i)github')) { $good = $true }
      }
    } catch { $good = $false }
    if ($good) { $okList += $c.Name } else { $failList += $c.Name }
  }
}

Title '导入结果'
if ($DryRun) {
  Line '  试运行（-DryRun）：没有真正写入任何文件。'
} else {
  foreach ($n in $okList)   { Write-Host "  [成功] $n —— 已写入，回读确认到 github 条目" -ForegroundColor Green }
  foreach ($n in $failList) { Write-Host "  [失败] $n —— 没写进去，或回读找不到 github 条目" -ForegroundColor Red }
  Line ''
  if ($failList.Count -eq 0) {
    Write-Host "  >>> 全部成功：$($okList.Count) 个客户端都已经接上 GitHub。" -ForegroundColor Green
  } elseif ($okList.Count -eq 0) {
    Write-Host "  >>> 全部失败：$($failList.Count) 个客户端都没写进去。" -ForegroundColor Red
  } else {
    Write-Host "  >>> 部分成功：成功 $($okList.Count) 个，失败 $($failList.Count) 个。" -ForegroundColor Yellow
  }
}
# ---------- 5. 下一步 ----------
Title '第 5 步：接下来做什么'
Line '  1) 完全退出并重新打开你的客户端（MCP 配置只在启动时读一次）'
Line '  2) 新建一个对话，对智能体说：'
Line '       调用 github_get_me 看看我的 GitHub 身份'
Line '  3) 能返回你的登录名和 scopes 就说明接好了'
Line ''
Line '  想立刻验证写操作（会自动建一个私有测试仓库并删除）：'
Line "     `$env:GITHUB_TOKEN = `"<你的令牌>`"; node --use-system-ca `"$Server`" --check"
Line ''
Line '  提示：令牌以明文写进了客户端配置文件（和常见的 MCP 配置方式一致）。'
Line '        如果不希望明文保存，可以删掉配置里的 GITHUB_TOKEN，改成系统环境变量。'
Line ''

if (-not $DryRun -and $failList.Count -gt 0) { exit 1 }
