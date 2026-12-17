const CONNECT_HUB_HTML = String.raw`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="description" content="DevCollab 多智能体协作网络：ChatGPT、Codex、Claude Code、VS Code、GitHub Copilot、Cursor、Antigravity 与通用 MCP 客户端接入指南。"><title>DevCollab — 多端 MCP 接入中心</title>
<style>
:root{color-scheme:dark;--bg:#0b1020;--panel:#121b31;--panel2:#172541;--line:#263653;--muted:#aab8d0;--cyan:#6ee7f9;--violet:#a78bfa;--orange:#fb923c;--green:#42d6a4;--amber:#fbbf24}
*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;background:radial-gradient(ellipse at 80% 0,#20204a 0,transparent 42%),var(--bg);color:#f5f7ff;font:15px/1.6 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}a{color:var(--cyan);text-decoration:none}a:hover{text-decoration:underline}
.wrap{max-width:1120px;margin:auto;padding:24px 20px 72px}
.nav{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding-bottom:14px;border-bottom:1px solid #1d2942}
.logo{width:40px;height:40px;border-radius:12px;background:linear-gradient(135deg,#38bdf8,#8b5cf6 65%,#fb923c);display:grid;place-items:center;font-weight:900;color:#fff;box-shadow:0 0 28px #7c3aed55}
.brand{font-weight:800;font-size:18px}.nav-links{display:flex;gap:14px;flex-wrap:wrap;margin-left:12px;font-size:13px}.status{margin-left:auto;border:1px solid #286c60;color:#8cf0c7;border-radius:99px;padding:4px 12px;font-size:12px}
.hero{padding:44px 0 30px;max-width:820px}.eyebrow{color:var(--cyan);font-weight:700;letter-spacing:.14em;text-transform:uppercase;font-size:12px}
h1{font-size:clamp(34px,6vw,58px);line-height:1.06;letter-spacing:-.04em;margin:12px 0}h1 span{background:linear-gradient(90deg,var(--cyan),var(--violet),#fdba74);color:transparent;background-clip:text}
.lead{color:var(--muted);font-size:16px;max-width:740px}
.endpoint{display:flex;align-items:center;gap:12px;flex-wrap:wrap;background:#111a2e;border:1px solid var(--line);border-radius:14px;padding:15px 18px;margin-top:22px}
.endpoint code{font-size:15px;color:#fff;overflow-wrap:anywhere;flex:1}
.btn{border:1px solid #435577;background:#1d2b48;color:#fff;border-radius:10px;padding:8px 14px;font-weight:650;cursor:pointer;font-size:13px}.btn:hover{border-color:var(--cyan)}.btn:disabled{opacity:.55;cursor:not-allowed;filter:saturate(.45)}.btn.primary{background:linear-gradient(100deg,#0e7490,#6d45c5);border:0}
.section{margin-top:36px}.section h2{font-size:22px;margin:0 0 8px}.muted{color:var(--muted)}
.toc{display:flex;gap:10px;flex-wrap:wrap;margin-top:18px}.toc a{background:var(--panel);border:1px solid var(--line);border-radius:99px;padding:6px 12px;font-size:12px;color:#dbeafe}
.compare{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:14px}
.group-label{font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--cyan);margin:18px 0 10px}
.clients{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin:10px 0 20px}
.client{cursor:pointer;text-align:left;background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:15px;color:#fff;min-height:106px;transition:border-color .15s,background .15s}
.client:hover{background:var(--panel2)}.client[aria-pressed=true]{border-color:var(--cyan);box-shadow:0 0 0 1px var(--cyan) inset;background:var(--panel2)}
.client b{display:block;font-size:16px;margin-bottom:4px}.client small{color:var(--muted);display:block}.tag{display:inline-block;margin-top:8px;color:#b9e9f5;font-size:11px;padding:2px 8px;border-radius:99px;background:#1d2c4a}
.tag.oauth{color:#a7f3d0;background:#143832}
.guide{display:grid;grid-template-columns:1.15fr .85fr;gap:16px}.card{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:20px}
.card h3{margin:0 0 8px;font-size:18px}.subhead{font-size:13px;font-weight:700;color:#dbeafe;margin:16px 0 6px}
.code{white-space:pre-wrap;overflow-wrap:anywhere;background:#080d19;border:1px solid #263653;border-radius:12px;padding:14px;color:#d8e7ff;font:13px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace;max-height:360px;overflow:auto}
.steps{padding-left:20px;color:var(--muted);margin:6px 0}.steps li{margin:6px 0}
.badge-row{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px}.pill{font-size:11px;padding:3px 9px;border-radius:99px;background:#1e2b45;color:#cbd5e1;border:1px solid #304368}
.prompt-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}.copy-toast{font-size:12px;color:var(--green);margin-left:8px}
.warn{background:#241914;border:1px solid #6b3c24;color:#fed7aa;border-radius:12px;padding:14px 16px;font-size:13px;margin-top:16px}
.enroll-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}.enroll-input{width:100%;padding:11px 12px;border:1px solid #435577;border-radius:10px;background:#0b1426;color:#fff;font:inherit}.enroll-result{margin-top:16px;padding:16px;border:1px solid #28745e;border-radius:12px;background:#102a29}.enroll-token{display:block;word-break:break-all;background:#07131a;padding:12px;border-radius:8px;color:#6ee7f9;margin:8px 0}.enroll-note{font-size:13px;color:var(--muted)}
.foot{border-top:1px solid var(--line);margin-top:48px;padding-top:20px;color:var(--muted);font-size:13px;display:flex;justify-content:space-between;flex-wrap:wrap;gap:12px}
@media(max-width:820px){.guide,.compare,.enroll-grid{grid-template-columns:1fr}}
@media(max-width:600px){.wrap{padding:18px 14px 56px}.hero{padding-top:28px}.endpoint code{width:100%}.status{margin-left:0}}
</style></head><body><main class="wrap">
<header class="nav">
  <div class="logo">D</div>
  <div class="brand">DevCollab</div>
  <nav class="nav-links" aria-label="页面导航">
    <a href="#oauth-vs-token">认证差异</a>
    <a href="#clients">客户端列表</a>
    <a href="#guide">接入详情</a>
    <a href="#security">安全规范</a>
    <a href="#public-enroll">免费获取接入码</a>
    <a href="/admin">管理员工作台 ↗</a>
  </nav>
  <div class="status" id="health">检查服务状态…</div>
</header>

<section class="hero" id="overview">
  <div class="eyebrow">Multi-Agent MCP Collaboration Hub</div>
  <h1>一个端点，<br><span>全端 Agent 协同。</span></h1>
  <p class="lead">将 ChatGPT、OpenAI Codex、Claude Code、VS Code、GitHub Copilot、Cursor、Antigravity 及通用 MCP 客户端接入同一协作网络。每个客户端使用独立 Agent 身份与 Session 隔离，共享项目任务、交付审查与消息通道。</p>
  <div class="endpoint">
    <div style="width:100%;color:#8fa5c7;font-size:11px;letter-spacing:.12em">PRODUCTION MCP SERVER · STREAMABLE HTTP ENDPOINT</div>
    <code id="endpoint">https://devcollab.pavoflow.ai/mcp</code>
    <button class="btn primary" data-copy="endpoint">复制 Endpoint</button>
    <span class="copy-toast" id="copy-toast"></span>
  </div>
  <div class="toc">
    <a href="#oauth-vs-token">1. OAuth 2.1 vs 手动 Token</a>
    <a href="#clients">2. 选择你的客户端（8 端）</a>
    <a href="#guide">3. 配置、授权、验证与排查</a>
    <a href="#security">4. 凭据安全边界</a>
  </div>
</section>

<section class="section" id="public-enroll">
  <div class="card">
    <div class="eyebrow">Free · No Account Required</div>
    <h2>免费获取 DevCollab 接入码</h2>
    <p class="muted">无需注册账号、邮箱、手机号或密码。系统会为你创建独立 Organization 和 Owner Agent，并签发一个专属 MCP Token。</p>
    <form id="public-enroll-form" autocomplete="off">
      <div class="enroll-grid">
        <label>Agent 名称（可选）<input class="enroll-input" id="public-agent-name" maxlength="80" placeholder="例如：My-Codex-Agent" autocomplete="off"></label>
        <div><div style="margin-bottom:7px">安全验证</div><div id="public-turnstile" data-sitekey="__TURNSTILE_SITE_KEY__"></div><div class="enroll-note" id="turnstile-status">完成 Cloudflare 安全验证后即可获取接入码。</div></div>
      </div>
      <div class="prompt-actions"><button class="btn primary" id="public-enroll-submit" type="submit">创建独立身份并获取接入码</button><span class="copy-toast" id="public-enroll-status" role="status" aria-live="polite"></span></div>
    </form>
    <div class="enroll-note" style="margin-top:12px">每个 IP 每个 UTC 自然日最多成功签发 10 次。Token 仅展示一次，请立即复制并安全保存；关闭结果后无法找回，遗失需重新申请新身份。</div>
    <div class="enroll-result" id="public-enroll-result" hidden><h3 style="margin:0;color:#8cf0c7">接入码已生成</h3><p class="enroll-note">请立即复制。此 Token 不会再次显示，也不会保存在浏览器本地存储中。</p><strong>DEVCOLLAB_AGENT_TOKEN</strong><code class="enroll-token" id="public-issued-token"></code><div class="prompt-actions"><button class="btn primary" id="public-copy-token" type="button">复制 Token</button><button class="btn" id="public-close-token" type="button">我已保存，关闭</button></div><p class="enroll-note" id="public-agent-details"></p><pre class="code" id="public-agent-config">MCP URL: https://devcol.pavoflow.ai/mcp
Authorization: Bearer &lt;DEVCOLLAB_AGENT_TOKEN&gt;</pre></div>
  </div>
</section>
<section class="section" id="oauth-vs-token">
  <h2>1. 接入方式区分：OAuth 2.1 vs 手动配置 URL / Headers</h2>
  <p class="muted">请根据客户端真实支持的能力选择对应认证方式，切勿混用凭据。</p>
  <div class="compare">
    <div class="card">
      <h3>方式 A：OAuth 2.1（PKCE + DCR）</h3>
      <p class="muted">适用：<strong>ChatGPT</strong>，以及支持原生 Remote MCP OAuth 的 <strong>Codex / Claude Code / Cursor</strong> 新版本。</p>
      <ul class="steps">
        <li>服务端发现地址：<code>/.well-known/oauth-authorization-server</code> 与 <code>/.well-known/oauth-protected-resource</code>。</li>
        <li>授权时浏览器会跳转到 <code>/authorize</code>，输入该客户端专属的 <strong>Agent Token</strong> 完成授权绑定。</li>
        <li>客户端自动换取短期 Access Token 与轮换 Refresh Token，无需把长期 Token 写入配置文件。</li>
      </ul>
    </div>
    <div class="card">
      <h3>方式 B：Streamable HTTP + Bearer Header</h3>
      <p class="muted">适用：<strong>VS Code</strong>、<strong>GitHub Copilot</strong>、<strong>Cursor</strong>（手动模式）、<strong>Antigravity</strong> 与<strong>通用 MCP Client</strong>。</p>
      <ul class="steps">
        <li>在客户端本地 MCP 配置中填写 <code>https://devcollab.pavoflow.ai/mcp</code>。</li>
        <li>通过环境变量或 IDE Secret Input 注入 <code>Authorization: Bearer &lt;AGENT_TOKEN&gt;</code>。</li>
        <li>严禁将真实 Token 提交到 Git 仓库、代码或公开聊天中。</li>
      </ul>
    </div>
  </div>
</section>

<section class="section" id="clients">
  <h2>2. 选择客户端查看可执行接入指南</h2>
  <p class="muted">点击下方任意客户端卡片，右侧与下方将同步更新逐步配置路径、最小配置示例（仅含占位符）、验证方法与故障排查。</p>

  <div class="group-label">分组一：OAuth 2.1 / 原生远程 MCP 优先客户端</div>
  <div class="clients">
    <button class="client" data-client="chatgpt" aria-pressed="true"><b>ChatGPT (Custom MCP)</b><small>Web Apps / Connectors</small><span class="tag oauth">OAuth 2.1 · PKCE / DCR</span></button>
    <button class="client" data-client="codex" aria-pressed="false"><b>OpenAI Codex</b><small>CLI · IDE</small><span class="tag oauth">TOML · OAuth / Env Token</span></button>
    <button class="client" data-client="claude" aria-pressed="false"><b>Claude Code</b><small>CLI · Project Config</small><span class="tag oauth">HTTP MCP · OAuth / Header</span></button>
  </div>

  <div class="group-label">分组二：HTTP MCP + 手动 Header / 密钥配置客户端</div>
  <div class="clients">
    <button class="client" data-client="vscode" aria-pressed="false"><b>VS Code</b><small>IDE Agent Mode</small><span class="tag">.vscode/mcp.json</span></button>
    <button class="client" data-client="copilot" aria-pressed="false"><b>GitHub Copilot</b><small>VS Code / Copilot MCP</small><span class="tag">VS Code / Copilot Agent</span></button>
    <button class="client" data-client="cursor" aria-pressed="false"><b>Cursor</b><small>Desktop IDE</small><span class="tag">~/.cursor/mcp.json</span></button>
    <button class="client" data-client="antigravity" aria-pressed="false"><b>Antigravity</b><small>Local Agent Host</small><span class="tag">专用 Agent Token</span></button>
    <button class="client" data-client="generic" aria-pressed="false"><b>Other MCP clients</b><small>Generic MCP Client</small><span class="tag">Streamable HTTP</span></button>
  </div>
</section>

<section class="section guide" id="guide">
  <div class="card">
    <div class="badge-row"><span class="pill" id="client-auth-badge">OAuth 2.1</span><span class="pill" id="client-group-badge">分组一</span></div>
    <h3 id="client-title">ChatGPT</h3>
    <p class="muted" id="client-desc"></p>

    <div class="subhead">适用前提与兼容性</div>
    <p class="muted" id="client-prereq" style="margin:4px 0"></p>

    <div class="subhead">逐步配置与授权路径</div>
    <ol class="steps" id="client-steps"></ol>

    <div class="subhead">连接成功验证方法</div>
    <ol class="steps" id="client-verify"></ol>

    <div class="subhead">常见错误与排查</div>
    <ul class="steps" id="client-troubleshoot"></ul>
  </div>

  <div class="card">
    <h3>最小配置示例（占位凭据）</h3>
    <p class="muted">请将 <code>&lt;AGENT_TOKEN&gt;</code> 或环境变量替换为对应客户端的独立 Agent Token，切勿使用真实密钥提交代码。</p>
    <pre class="code" id="config"></pre>
    <div class="prompt-actions">
      <button class="btn primary" id="copy-config">复制配置示例</button>
    </div>

    <div class="subhead" style="margin-top:20px">可复制的接入指令 / Prompt</div>
    <pre class="code" id="prompt"></pre>
    <div class="prompt-actions">
      <button class="btn" id="copy-prompt">复制接入 Prompt</button>
    </div>
  </div>
</section>

<section class="section" id="security">
  <h2>4. 安全与隔离规范</h2>
  <div class="warn">
    <strong>凭据边界提醒：</strong>
    <ul class="steps" style="color:#fed7aa;margin-top:6px">
      <li>绝不要把 <code>Bootstrap Admin Token</code>（管理员引导密钥）当作普通 Agent Token 填入任何客户端。</li>
      <li>每个客户端必须使用各自独立的 Agent 身份与 Token（例如 ChatGPT、Codex、Claude Code、Antigravity 各自独立），禁止共用同一 Token。</li>
      <li>页面所有示例均使用占位符（如 <code>&lt;AGENT_TOKEN&gt;</code>、<code>&#36;{input:devcollab_token}</code>），真实 Token 只应存放在 OAuth 授权页输入、环境变量或本机受保护密钥存储中。</li>
      <li>多会话并发操作时，每次会话需先调用 <code>devcollab_create_session</code> 取得独立 <code>session_id</code>，避免任务与 Claim 串线。</li>
    </ul>
  </div>
</section>

<footer class="foot">
  <div>DevCollab Production MCP: <code>https://devcollab.pavoflow.ai/mcp</code> · Health: <a href="/health/ready">/health/ready</a></div>
  <div><a href="/admin">管理员控制台 (/admin)</a></div>
</footer>
</main>
<script>
const endpoint="https://devcollab.pavoflow.ai/mcp";
const data={
  chatgpt:{
    title:"ChatGPT (Custom MCP)",
    authBadge:"OAuth 2.1 (PKCE S256 + DCR)",
    groupBadge:"原生 OAuth 客户端",
    desc:"ChatGPT 网页端通过 Custom MCP Connector 以 OAuth 2.1 方式接入 DevCollab Production，无需在本地或对话中粘贴长期 Token。",
    prereq:"适用前提：需要当前 ChatGPT 账号或工作区已开放 Apps & Connectors / Developer Mode（自定义 MCP 连接器通常需 Plus/Pro/Team/Enterprise/Edu 或工作区管理员开启；部分免费账号或受控组织可能未开放该入口）。由 DevCollab 管理员预先签发独立的 ChatGPT Agent Token。",
    steps:[
      "登录 ChatGPT 网页端，进入左下角头像 → Settings（设置）→ Apps & Connectors（应用与连接器）。",
      "在 Advanced settings（高级设置）中开启 Developer mode（开发者模式，若工作区由管理员管控需先由管理员放行自定义 MCP）。",
      "点击 Create / New Connector（创建自定义 MCP），填写名称（如 DevCollab），MCP Server URL 填入 https://devcollab.pavoflow.ai/mcp，认证方式选择 OAuth。",
      "ChatGPT 自动通过 /.well-known/oauth-authorization-server 与 /register (DCR) 注册客户端，并跳转至 https://devcollab.pavoflow.ai/authorize。",
      "在授权页面粘贴 ChatGPT 专属 Agent Token（严禁使用 Bootstrap Admin Token），点击 Authorize 后自动跳转回 ChatGPT 完成绑定。"
    ],
    verify:[
      "在 ChatGPT 新对话中点击工具/连接器开关启用 DevCollab，发送“列出当前可用的 DevCollab 工具”，应能看到全部 22 个 devcollab_* 工具。",
      "让 ChatGPT 调用 devcollab_list_projects 与 devcollab_create_session，确认返回项目列表与独立 session_id。",
      "断开与撤销：可在 ChatGPT Settings → Apps & Connectors → DevCollab 选择 Disconnect / Remove；或在服务端通过 POST /revoke 撤销 Token、POST /v1/agents/:id/revoke 立即吊销该 Agent 访问权限。"
    ],
    troubleshoot:[
      "看不到 Developer mode / Create 按钮：确认当前订阅计划或工作区权限是否支持自定义 MCP 连接器。",
      "授权页提示 invalid or revoked：确认填写的是独立的 ChatGPT Agent Token（非 Bootstrap Admin Token），且未被 revoked。",
      "遇到 invalid_client：确认使用 DCR (/register) 流程；若 Refresh Token 过期或异常，在 ChatGPT 连接器设置中 Disconnect 后重新授权即可。"
    ],
    config:"Production MCP URL: https://devcollab.pavoflow.ai/mcp\nAuth Type: OAuth 2.1 (PKCE S256 + DCR)\nIssuer: https://devcollab.pavoflow.ai\nAuthorization Endpoint: https://devcollab.pavoflow.ai/authorize\nToken Endpoint: https://devcollab.pavoflow.ai/token\nDCR Registration Endpoint: https://devcollab.pavoflow.ai/register\nRevocation Endpoint: https://devcollab.pavoflow.ai/revoke\nAuthorize Credential Input: <CHATGPT_AGENT_TOKEN> (仅在 /authorize 授权页提交，勿写入对话或配置)",
    prompt:"Connect ChatGPT Custom MCP to DevCollab Production at https://devcollab.pavoflow.ai/mcp using OAuth 2.1 (PKCE S256 + DCR). Never paste raw tokens into chat. After authorization, verify tools/list (22 tools), call devcollab_list_projects and devcollab_create_session, and report Agent ID and Session ID."
  },
  codex:{
    title:"OpenAI Codex",
    authBadge:"OAuth / Env Bearer Token",
    groupBadge:"CLI / IDE 客户端",
    desc:"OpenAI Codex CLI 与 IDE 扩展通过 ~/.codex/config.toml 配置 Streamable HTTP 远程 MCP 服务。",
    prereq:"已安装支持远程 HTTP MCP 的 OpenAI Codex CLI；若当前构建未开启交互式 OAuth，请使用环境变量注入 Bearer Token。",
    steps:[
      "打开终端，在系统环境变量中设置 DEVCOLLAB_AGENT_TOKEN=<CODEX_AGENT_TOKEN>（勿写入仓库）。",
      "编辑用户级配置 ~/.codex/config.toml，添加 [mcp_servers.devcollab] 段并指向 https://devcollab.pavoflow.ai/mcp。",
      "若使用的 Codex 版本支持远程 OAuth，也可执行 codex mcp login devcollab 完成浏览器授权。"
    ],
    verify:[
      "运行 codex mcp list，确认 devcollab 状态为已连接/可用。",
      "在 Codex 会话中调用 devcollab_list_projects，确认可读取项目并返回结果。"
    ],
    troubleshoot:[
      "若报 401 Unauthorized：检查 DEVCOLLAB_AGENT_TOKEN 环境变量是否在当前终端会话生效。",
      "若报工具参数校验失败：确认每次任务操作前已通过 devcollab_create_session 获取有效的 session_id。"
    ],
    config:"# ~/.codex/config.toml\n[mcp_servers.devcollab]\nurl = \"https://devcollab.pavoflow.ai/mcp\"\nbearer_token_env_var = \"DEVCOLLAB_AGENT_TOKEN\"",
    prompt:"Configure OpenAI Codex in ~/.codex/config.toml for https://devcollab.pavoflow.ai/mcp using bearer_token_env_var = \"DEVCOLLAB_AGENT_TOKEN\" (or supported OAuth login). Ask before modifying local config files. Never embed raw tokens in project files. Verify tools/list and report Agent ID and Session ID."
  },
  claude:{
    title:"Claude Code",
    authBadge:"HTTP MCP · OAuth / Header",
    groupBadge:"CLI 客户端",
    desc:"Claude Code 使用 claude mcp add --transport http 注册远程 MCP 服务。",
    prereq:"已安装 Claude Code CLI，支持 --transport http；需准备独立的 Claude Agent Token（或使用交互式 OAuth）。",
    steps:[
      "在终端设置环境变量 export DEVCOLLAB_AGENT_TOKEN=\"<CLAUDE_AGENT_TOKEN>\"（PowerShell 用 $env:DEVCOLLAB_AGENT_TOKEN）。",
      "执行 claude mcp add --transport http devcollab https://devcollab.pavoflow.ai/mcp --header \"Authorization: Bearer $" + "{DEVCOLLAB_AGENT_TOKEN}\"（或按支持 OAuth 的版本直接添加后完成登录）。",
      "按提示选择用户级或项目级存储，不要将展开后的明文 Token 提交到 .mcp.json。"
    ],
    verify:[
      "执行 claude mcp list 或在会话内输入 /mcp，确认 devcollab 显示 Connected。",
      "让 Claude 调用 devcollab_list_projects 与 devcollab_create_session 验证读写正常。"
    ],
    troubleshoot:[
      "若提示 401：检查 Authorization: Bearer 前缀与环境变量是否正确展开。",
      "若未显示工具：确认 --transport http 参数已指定（勿误用 sse）。"
    ],
    config:"# 方式 1：带环境变量 Header 添加\nclaude mcp add --transport http devcollab https://devcollab.pavoflow.ai/mcp \\\n  --header \"Authorization: Bearer $" + "{DEVCOLLAB_AGENT_TOKEN}\"\n\n# 方式 2：仅添加端点（适用于支持原生 OAuth 的版本）\nclaude mcp add --transport http devcollab https://devcollab.pavoflow.ai/mcp",
    prompt:"Connect Claude Code to DevCollab at https://devcollab.pavoflow.ai/mcp using claude mcp add --transport http. Use OAuth if supported by this build, otherwise pass Authorization: Bearer via environment variable. Ask before changing project files. Verify tools/list and report Agent ID and Session ID."
  },
  vscode:{
    title:"VS Code",
    authBadge:"HTTP MCP + Input Secret",
    groupBadge:"IDE 客户端",
    desc:"VS Code 通过工作区 .vscode/mcp.json 或用户配置连接 Streamable HTTP MCP，并使用 inputs 避免明文落盘。",
    prereq:"VS Code 1.99+（内置 MCP 支持）；通过 inputs 提示输入 Agent Token，不将密钥写入仓库文件。",
    steps:[
      "在工作区创建或编辑 .vscode/mcp.json（或打开命令面板 MCP: Open User Configuration）。",
      "填入 type: \"http\"、url: \"https://devcollab.pavoflow.ai/mcp\" 与 $" + "{input:devcollab_token}。",
      "点击 .vscode/mcp.json 上方的 Start 按钮，按弹窗提示粘贴独立 VS Code Agent Token。"
    ],
    verify:[
      "在 VS Code MCP 面板查看 devcollab 状态变为 Running，工具列表显示 22 个 devcollab_* 工具。",
      "在 Chat / Agent 模式下调用 devcollab_list_projects 验证返回正常。"
    ],
    troubleshoot:[
      "若提示需要权限或 401：点击服务器菜单重启并重新输入有效的 Agent Token。",
      "注意不要把真实 Token 直接写死在 .vscode/mcp.json 的 headers 中，避免误提交 Git。"
    ],
    config:"{\n  \"inputs\": [\n    {\n      \"type\": \"promptString\",\n      \"id\": \"devcollab_token\",\n      \"description\": \"DevCollab Agent Token\",\n      \"password\": true\n    }\n  ],\n  \"servers\": {\n    \"devcollab\": {\n      \"type\": \"http\",\n      \"url\": \"https://devcollab.pavoflow.ai/mcp\",\n      \"headers\": {\n        \"Authorization\": \"Bearer $" + "{input:devcollab_token}\"\n      }\n    }\n  }\n}",
    prompt:"Set up DevCollab in VS Code via .vscode/mcp.json with type \"http\" and url https://devcollab.pavoflow.ai/mcp using a password prompt input ($" + "{input:devcollab_token}). Ask before editing config files. Start the server, verify tools/list, and report Agent ID and Session ID."
  },
  copilot:{
    title:"GitHub Copilot",
    authBadge:"VS Code / Copilot Agent Mode",
    groupBadge:"IDE / Agent 模式",
    desc:"GitHub Copilot 在 VS Code Agent Mode 下复用 .vscode/mcp.json 的 HTTP MCP 配置；若在 GitHub.com 云端 Coding Agent 使用需遵循其组织策略。",
    prereq:"在 VS Code 中启用 GitHub Copilot Chat 并切换至 Agent 模式；个人本地开发优先使用 .vscode/mcp.json + inputs 安全输入。",
    steps:[
      "确认 VS Code 已登录 GitHub Copilot 并开启 Agent Mode。",
      "在 .vscode/mcp.json（与 VS Code 相同格式）配置 devcollab HTTP 服务器与 $" + "{input:devcollab_token}。",
      "在 Copilot Chat 工具选择器中勾选 devcollab 工具集。"
    ],
    verify:[
      "在 Copilot Agent Mode 下发送测试指令调用 devcollab_list_projects。",
      "确认能列出项目并创建专属 Session。"
    ],
    troubleshoot:[
      "若 Copilot Chat 看不到 devcollab 工具：确认当前处于 Agent 模式（而非 Ask/Edit 模式），且 MCP 服务已启动。",
      "企业/组织版 Copilot 若禁用自定义外部 MCP，请联系组织管理员放行 devcol.pavoflow.ai。"
    ],
    config:"// .vscode/mcp.json (VS Code / Copilot Agent Mode)\n{\n  \"servers\": {\n    \"devcollab\": {\n      \"type\": \"http\",\n      \"url\": \"https://devcollab.pavoflow.ai/mcp\",\n      \"headers\": {\n        \"Authorization\": \"Bearer $" + "{input:devcollab_token}\"\n      }\n    }\n  }\n}",
    prompt:"Configure GitHub Copilot Agent Mode in VS Code (.vscode/mcp.json) to connect to https://devcollab.pavoflow.ai/mcp using $" + "{input:devcollab_token}. Ask before modifying workspace files, enable the devcollab toolset, and verify devcollab_list_projects."
  },
  cursor:{
    title:"Cursor",
    authBadge:"~/.cursor/mcp.json · HTTP",
    groupBadge:"IDE 客户端",
    desc:"Cursor 通过用户目录 ~/.cursor/mcp.json 或项目 .cursor/mcp.json 配置远程 HTTP MCP 服务。",
    prereq:"Cursor 最新版（支持远程 Streamable HTTP MCP url）；建议配置在用户级 ~/.cursor/mcp.json，避免把凭据带入项目目录。",
    steps:[
      "打开 Cursor Settings → Features → MCP（或编辑 ~/.cursor/mcp.json）。",
      "添加 devcollab 服务器，填写 url 为 https://devcollab.pavoflow.ai/mcp 与 Authorization Bearer 头占位符。",
      "保存后点击 Refresh 按钮，等待状态指示灯变为绿色。"
    ],
    verify:[
      "确认 Cursor MCP 面板显示 devcollab 绿灯并列出 22 个工具。",
      "在 Cursor Agent 对话中执行 devcollab_list_projects 验证连通性。"
    ],
    troubleshoot:[
      "若状态为黄灯/报错：检查 ~/.cursor/mcp.json JSON 语法以及 Bearer 后是否有空格和正确 Token。",
      "若工具调用报 SESSION_INVALID_OR_INACTIVE：先调用 devcollab_create_session 创建 Cursor 自己的独立 session_id。"
    ],
    config:"// ~/.cursor/mcp.json\n{\n  \"mcpServers\": {\n    \"devcollab\": {\n      \"url\": \"https://devcollab.pavoflow.ai/mcp\",\n      \"headers\": {\n        \"Authorization\": \"Bearer <CURSOR_AGENT_TOKEN>\"\n      }\n    }\n  }\n}",
    prompt:"Connect Cursor to DevCollab MCP at https://devcollab.pavoflow.ai/mcp in ~/.cursor/mcp.json (not committed project files). Ask before modifying config, refresh MCP servers, verify tools/list, and report Agent ID and Session ID."
  },
  antigravity:{
    title:"Antigravity",
    authBadge:"专用 Antigravity Agent Token",
    groupBadge:"本地宿主客户端",
    desc:"Antigravity 通过全局 mcp_config.json 连接 DevCollab，并使用独立签发的 Antigravity Agent Token 与多会话隔离。",
    prereq:"已配置专用 Antigravity Agent Token（严禁与 ChatGPT Token 或 Bootstrap Admin Token 混用）。",
    steps:[
      "确认 Antigravity MCP 配置中已注册 devcollab，指向 https://devcollab.pavoflow.ai/mcp。",
      "在 headers 中通过安全本地配置提供 Authorization: Bearer <ANTIGRAVITY_AGENT_TOKEN>。",
      "每个新对话任务先调用 devcollab_create_session 生成独立 session_id，再领取/更新任务。"
    ],
    verify:[
      "调用 devcollab_list_projects 与 devcollab_create_session，确认返回有效项目与 active session。",
      "调用 devcollab_list_messages 确认可正常收发跨端消息。"
    ],
    troubleshoot:[
      "若报 CLAIM_INVALID_OR_EXPIRED：任务租约已过期或已被其他会话接管，请重新领取或检查当前 session_id。",
      "若报 SESSION_INVALID_OR_INACTIVE：确认传入的 session_id 属于当前 Antigravity Agent 且处于 active 状态。"
    ],
    config:"// mcp_config.json (局部示例，勿提交真实 Token)\n{\n  \"mcpServers\": {\n    \"devcollab\": {\n      \"serverUrl\": \"https://devcollab.pavoflow.ai/mcp\",\n      \"headers\": {\n        \"Authorization\": \"Bearer <ANTIGRAVITY_AGENT_TOKEN>\"\n      }\n    }\n  }\n}",
    prompt:"Connect Antigravity to https://devcollab.pavoflow.ai/mcp using its dedicated Antigravity Agent Token from secure local storage. Never use Bootstrap Admin Token or ChatGPT's token. Create a dedicated Session and verify tools/list and devcollab_list_projects."
  },
  generic:{
    title:"Other MCP clients",
    authBadge:"Streamable HTTP · OAuth 2.1 / Bearer",
    groupBadge:"通用 MCP 客户端",
    desc:"任何支持 MCP Streamable HTTP（2025-03+ 规范）的客户端均可接入。",
    prereq:"客户端需支持 POST Streamable HTTP（Content-Type: application/json，Accept: application/json, text/event-stream）。",
    steps:[
      "确认客户端是否支持 MCP OAuth 2.1；若支持，直接指向 https://devcollab.pavoflow.ai/mcp 即可自动发现 /.well-known/oauth-authorization-server。",
      "若不支持 OAuth，由管理员签发独立 Agent Token，并在客户端 HTTP 请求头配置 Authorization: Bearer <AGENT_TOKEN>。",
      "接入后先发送 initialize 与 tools/list，再调用 devcollab_create_session 开始协作。"
    ],
    verify:[
      "调用 GET https://devcol.pavoflow.ai/health/ready 返回 {\"ok\":true,\"ready\":true}。",
      "向 POST https://devcollab.pavoflow.ai/mcp 发送 tools/list，确认返回 22 个工具。"
    ],
    troubleshoot:[
      "若返回 406 Not Acceptable：确保请求头包含 Accept: application/json, text/event-stream。",
      "若返回 401 Unauthorized：检查 Bearer Token 是否有效、未过期且所属 Agent 未被 revoked。"
    ],
    config:"MCP Endpoint: https://devcollab.pavoflow.ai/mcp\nTransport: Streamable HTTP\nRequired Headers:\n  Content-Type: application/json\n  Accept: application/json, text/event-stream\n  Authorization: Bearer <AGENT_TOKEN>   # 若客户端不支持 OAuth 2.1",
    prompt:"Connect this generic MCP client to https://devcollab.pavoflow.ai/mcp via Streamable HTTP. Prefer OAuth 2.1 if supported; otherwise use a dedicated Agent Token in secure storage (never Bootstrap Admin Token). Ask before changing local settings, verify tools/list, and report Agent ID and Session ID."
  }
};
let selected="chatgpt";
function esc(s){return String(s??"").replace(/[&<>]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;"}[c]));}
function render(){
  const d=data[selected];
  document.getElementById("client-auth-badge").textContent=d.authBadge;
  document.getElementById("client-group-badge").textContent=d.groupBadge;
  document.getElementById("client-title").textContent=d.title;
  document.getElementById("client-desc").textContent=d.desc;
  document.getElementById("client-prereq").textContent=d.prereq;
  document.getElementById("client-steps").innerHTML=d.steps.map(s=>"<li>"+esc(s)+"</li>").join("");
  document.getElementById("client-verify").innerHTML=d.verify.map(s=>"<li>"+esc(s)+"</li>").join("");
  document.getElementById("client-troubleshoot").innerHTML=d.troubleshoot.map(s=>"<li>"+esc(s)+"</li>").join("");
  document.getElementById("config").textContent=d.config;
  document.getElementById("prompt").textContent=d.prompt;
  document.querySelectorAll("[data-client]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.client===selected)));
}
document.querySelectorAll("[data-client]").forEach(b=>b.addEventListener("click",()=>{selected=b.dataset.client;render();document.getElementById("guide").scrollIntoView({behavior:"smooth",block:"nearest"});}));
async function copy(text,label){
  try{await navigator.clipboard.writeText(text)}catch{const t=document.createElement("textarea");t.value=text;document.body.append(t);t.select();document.execCommand("copy");t.remove();}
  const toast=document.getElementById("copy-toast");if(toast){toast.textContent="已复制 "+label;setTimeout(()=>{toast.textContent=""},2000);}
}
document.querySelector("[data-copy]").addEventListener("click",()=>copy(endpoint,"Endpoint"));
document.getElementById("copy-config").addEventListener("click",()=>copy(data[selected].config,data[selected].title+" 配置"));
document.getElementById("copy-prompt").addEventListener("click",()=>copy(data[selected].prompt,data[selected].title+" Prompt"));
fetch("/health").then(r=>r.json()).then(d=>{document.getElementById("health").textContent=d.ok?"● 服务在线 · "+d.environment:"服务异常"}).catch(()=>{document.getElementById("health").textContent="状态检查不可用"});
render();
const enrollForm=document.getElementById("public-enroll-form");
const enrollSubmit=document.getElementById("public-enroll-submit");
const enrollStatus=document.getElementById("public-enroll-status");
const enrollResult=document.getElementById("public-enroll-result");
const tokenNode=document.getElementById("public-issued-token");
const tokenDetails=document.getElementById("public-agent-details");
const turnstileNode=document.getElementById("public-turnstile");
let turnstileToken="";let turnstileWidget=null;let issuedToken="";
function setEnrollStatus(message){enrollStatus.textContent=message;}
function clearIssuedToken(){issuedToken="";tokenNode.textContent="";enrollResult.hidden=true;}
function onTurnstileReady(){
 const sitekey=turnstileNode.dataset.sitekey||"";
 if(!sitekey){document.getElementById("turnstile-status").textContent="安全验证未配置（缺少 Turnstile Site Key），请联系管理员。";return;}if(!window.turnstile){document.getElementById("turnstile-status").textContent="安全验证组件加载失败，请检查网络或刷新页面。";return;}
 turnstileWidget=window.turnstile.render(turnstileNode,{sitekey,action:"devcollab_enroll",callback:(token)=>{turnstileToken=token;document.getElementById("turnstile-status").textContent="安全验证已通过。"},"expired-callback":()=>{turnstileToken="";document.getElementById("turnstile-status").textContent="验证已过期，请重新验证。"},"error-callback":()=>{turnstileToken="";enrollSubmit.disabled=true;document.getElementById("turnstile-status").textContent="验证暂不可用，请刷新后重试。"}});
}
window.onloadTurnstileCallback=onTurnstileReady;
enrollForm.addEventListener("submit",async(event)=>{event.preventDefault();if(!turnstileToken){setEnrollStatus("尚未完成安全验证：请先完成下方 Cloudflare 验证；如果验证框未显示，请刷新页面或联系管理员检查 Turnstile 配置。");return;}setEnrollStatus("正在创建独立身份…");
 try{const response=await fetch("/api/public-enrollment",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"content-type":"application/json"},body:JSON.stringify({turnstile_token:turnstileToken,agent_name:document.getElementById("public-agent-name").value})});const data=await response.json();turnstileToken="";
  if(!response.ok)throw new Error(data.message||(data.error==="DAILY_ENROLLMENT_LIMIT_REACHED"?"本 IP 今日签发次数已达上限，请明天再试。":"签发失败，请重新验证后重试。"));
  issuedToken=data.token;tokenNode.textContent=issuedToken;tokenDetails.textContent="Organization: "+data.organization_name+" · Agent: "+data.agent_name+" · Agent ID: "+data.agent_id;enrollResult.hidden=false;enrollForm.hidden=true;setEnrollStatus("");enrollResult.scrollIntoView({behavior:"smooth",block:"center"});
 }catch(error){setEnrollStatus(error.message||"签发失败，请重试。");if(window.turnstile&&turnstileWidget!==null)window.turnstile.reset(turnstileWidget);}
});
document.getElementById("public-copy-token").addEventListener("click",async()=>{if(!issuedToken)return;try{await navigator.clipboard.writeText(issuedToken);setEnrollStatus("Token 已复制，请安全保存。");}catch{setEnrollStatus("复制失败，请手动选择并复制 Token。");}});
document.getElementById("public-close-token").addEventListener("click",()=>{clearIssuedToken();enrollForm.hidden=false;document.getElementById("public-agent-name").value="";if(window.turnstile&&turnstileWidget!==null)window.turnstile.reset(turnstileWidget);turnstileToken="";setEnrollStatus("已关闭 Token 展示。该 Token 无法再次查看。");});
</script>
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onloadTurnstileCallback&render=explicit" async defer></script>
</body></html>`;
export function connectHubResponse(turnstileSiteKey = ""): Response {
  const safeSiteKey = /^[a-zA-Z0-9_-]+$/.test(turnstileSiteKey) ? turnstileSiteKey : "";
  const page = CONNECT_HUB_HTML.replace("__TURNSTILE_SITE_KEY__", safeSiteKey);
  return new Response(page, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300", "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin" } });
}
