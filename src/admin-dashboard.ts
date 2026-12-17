import type { Env } from "./index";

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
});
const enc = (value: Uint8Array) => btoa(String.fromCharCode(...value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const dec = (value: string) => Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4)), c => c.charCodeAt(0));

async function key(secret: string) {
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
async function sign(secret: string, value: string) {
  return enc(new Uint8Array(await crypto.subtle.sign("HMAC", await key(secret), new TextEncoder().encode(value))));
}
async function validCookie(request: Request, secret: string) {
  const cookie = request.headers.get("cookie") || "";
  const token = cookie.split(";").map(x => x.trim()).find(x => x.startsWith("dc_admin="))?.slice(9);
  if (!token) return false;
  const [issued, signature] = token.split(".");
  const timestamp = Number(issued);
  if (!Number.isSafeInteger(timestamp) || Date.now() - timestamp > 12 * 60 * 60 * 1000 || timestamp > Date.now() + 60_000) return false;
  return signature === await sign(secret, issued);
}
function validSameOrigin(request: Request, url: URL): boolean {
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  if (!origin && !fetchSite) return false;
  if (origin && origin !== url.origin) return false;
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") return false;
  return true;
}

const page = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DevCollab 管理员工作台</title>
<style>
:root{color-scheme:dark;--bg:#0b1020;--panel:#121a2b;--panel2:#182338;--line:#26334a;--muted:#91a0b8;--text:#e8eef8;--accent:#7c9cff;--green:#42d6a4;--red:#ff7c88}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 Inter,system-ui,-apple-system,"Segoe UI",sans-serif}button,input,select,textarea{font:inherit}button{cursor:pointer;border:0;border-radius:9px;background:var(--accent);color:#081126;padding:10px 14px;font-weight:650}button:disabled{opacity:.45;cursor:not-allowed}input,select,textarea{background:#0d1525;color:var(--text);border:1px solid var(--line);border-radius:9px;padding:10px;outline:none}input:focus,textarea:focus,select:focus{border-color:var(--accent)}.shell{height:100vh;display:grid;grid-template-rows:60px 1fr}.top{display:flex;align-items:center;justify-content:space-between;padding:0 20px;border-bottom:1px solid var(--line);background:#0e1627}.brand{font-weight:750;font-size:16px}.brand span{color:var(--accent)}.sub{color:var(--muted);font-size:12px}.layout{min-height:0;display:grid;grid-template-columns:250px minmax(360px,1fr) 290px}.pane{min-height:0;background:var(--panel);border-right:1px solid var(--line);display:flex;flex-direction:column}.pane:last-child{border-right:0;border-left:1px solid var(--line)}.head{padding:16px;border-bottom:1px solid var(--line);font-weight:700}.scroll{overflow:auto;min-height:0}.agent{padding:13px 16px;border-bottom:1px solid #202c40;cursor:pointer}.agent:hover,.agent.active{background:var(--panel2)}.agent strong{display:block}.muted{color:var(--muted)}.dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:#68758b;margin-right:7px}.dot.online{background:var(--green);box-shadow:0 0 8px #42d6a477}.center{min-width:0;display:grid;grid-template-rows:auto 1fr auto;background:#0d1423}.toolbar{padding:13px 18px;display:flex;align-items:center;gap:10px;border-bottom:1px solid var(--line)}.toolbar select{max-width:260px}.feed{padding:18px;overflow:auto;display:flex;flex-direction:column;gap:12px}.msg{max-width:85%;padding:11px 13px;border-radius:12px;background:#1a263a;border:1px solid #29374d;white-space:pre-wrap;overflow-wrap:anywhere}.msg.mine{align-self:flex-end;background:#1b3150;border-color:#35547c}.meta{font-size:11px;color:var(--muted);margin-bottom:5px}.composer{padding:14px 18px;border-top:1px solid var(--line);display:flex;gap:10px}.composer textarea{flex:1;resize:vertical;min-height:44px;max-height:140px}.side-section{padding:15px;border-bottom:1px solid var(--line)}.stat{display:flex;justify-content:space-between;padding:7px 0;color:var(--muted)}.stat b{color:var(--text)}.task{padding:11px 15px;border-bottom:1px solid #202c40}.pill{font-size:10px;padding:3px 7px;border-radius:20px;background:#25334a;color:#b8c8e4}.login{height:100vh;display:grid;place-items:center;padding:20px}.loginbox{width:min(420px,100%);padding:28px;background:var(--panel);border:1px solid var(--line);border-radius:18px}.loginbox h1{margin:0 0 6px}.loginbox input{width:100%;margin:16px 0 10px}.loginbox button{width:100%}.error{color:var(--red);min-height:22px}.empty{color:var(--muted);text-align:center;padding:35px 15px}.smallbtn{background:#263650;color:var(--text);padding:7px 10px}.hide{display:none!important}
@media(max-width:900px){.layout{grid-template-columns:190px minmax(300px,1fr)}.right{display:none}}@media(max-width:620px){.layout{grid-template-columns:1fr}.left{display:none}.toolbar{flex-wrap:wrap}.msg{max-width:95%}.sub{display:none}}
</style></head><body>
<div id="login" class="login"><div class="loginbox"><h1>DevCollab 管理员工作台</h1><div class="muted">使用服务器配置的管理员密钥登录。密钥仅提交给服务端，不会保存到浏览器存储。</div><input id="secret" type="password" autocomplete="current-password" placeholder="管理员密钥"><button id="loginBtn">安全登录</button><div id="loginError" class="error"></div></div></div>
<div id="app" class="shell hide"><header class="top"><div><div class="brand"><span>DevCollab</span> / 管理员工作台</div><div class="sub">Agent 消息监控 · 私聊 · 项目任务</div></div><div><span id="refreshLabel" class="sub">连接中…</span> <button id="logout" class="smallbtn">退出</button></div></header>
<div class="layout"><aside class="pane left"><div class="head">Agents <span id="agentCount" class="pill">0</span></div><div id="agents" class="scroll"></div></aside>
<main class="center"><div class="toolbar"><select id="project"></select><select id="target"><option value="">项目消息 / 群聊</option></select><button id="refresh" class="smallbtn">刷新</button></div><div id="feed" class="feed"><div class="empty">正在读取消息…</div></div><div class="composer"><textarea id="message" placeholder="作为管理员发送消息…（选择 Agent 可私聊，不选则项目广播）"></textarea><button id="send">发送</button></div></main>
<aside class="pane right"><div class="head">项目概览</div><div id="overview" class="side-section"></div><div class="head">任务列表</div><div id="tasks" class="scroll"></div></aside></div></div>
<script>
const $=id=>document.getElementById(id);let state=null,activeAgent="";
async function api(path,options={}){const r=await fetch(path,{credentials:"same-origin",...options,headers:{"content-type":"application/json",...(options.headers||{})}});if(r.status===401)showLogin();const d=await r.json().catch(()=>({error:"请求失败"}));if(!r.ok)throw Error(d.error||"请求失败");return d}
function showLogin(){$("app").classList.add("hide");$("login").classList.remove("hide")}
function showApp(){$("login").classList.add("hide");$("app").classList.remove("hide")}
function esc(s){return String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
function time(s){try{return new Date(s).toLocaleString()}catch{return s||""}}
async function load(){try{state=await api("/admin/api/state?project_id="+encodeURIComponent($("project").value||""));render();$("refreshLabel").textContent="实时同步 · "+new Date().toLocaleTimeString()}catch(e){$("refreshLabel").textContent=e.message}}
function render(){if(!state)return;const p=$("project");const old=p.value;if(!p.options.length||!state.projects.some(x=>x.id===old)){p.innerHTML=state.projects.map(x=>'<option value="'+esc(x.id)+'">'+esc(x.project_key+" · "+x.name)+'</option>').join("");if(state.projects.length)p.value=state.projects[0].id}
const agents=state.agents||[];$("agentCount").textContent=agents.length;$("agents").innerHTML=agents.map(a=>'<div class="agent '+(activeAgent===a.id?'active':'')+'" data-id="'+esc(a.id)+'"><strong><i class="dot '+(a.status==="online"?"online":"")+'"></i>'+esc(a.name)+'</strong><div class="muted">'+esc(a.kind)+' · '+esc(a.status)+'</div><div class="muted">'+esc(time(a.last_seen_at))+'</div></div>').join("")||'<div class="empty">暂无 Agent</div>';
$("agents").querySelectorAll(".agent").forEach(el=>el.onclick=()=>{activeAgent=el.dataset.id;$("target").value=activeAgent;render()});
const target=$("target"),selected=target.value;target.innerHTML='<option value="">项目消息 / 群聊</option>'+agents.map(a=>'<option value="'+esc(a.id)+'">私聊 · '+esc(a.name)+'</option>').join("");target.value=selected;
const msgs=state.messages||[];$("feed").innerHTML=msgs.map(m=>'<div class="msg '+(m.sender_kind==="admin"?'mine':'')+'"><div class="meta">'+esc(m.sender_name||"未知 Agent")+' → '+esc(m.recipient_name||"项目成员")+' · '+esc(time(m.created_at))+'</div>'+esc(m.body)+'</div>').join("")||'<div class="empty">还没有消息。发送第一条管理员消息开始沟通。</div>';$("feed").scrollTop=$("feed").scrollHeight;
const tasks=state.tasks||[];const counts={};tasks.forEach(t=>counts[t.status]=(counts[t.status]||0)+1);$("overview").innerHTML='<div class="stat"><span>Agent 数量</span><b>'+agents.length+'</b></div><div class="stat"><span>在线 Agent</span><b>'+agents.filter(a=>a.status==="online").length+'</b></div><div class="stat"><span>任务总数</span><b>'+tasks.length+'</b></div><div class="stat"><span>进行中</span><b>'+((counts.IN_PROGRESS||0)+(counts.CLAIMED||0))+'</b></div><div class="stat"><span>阻塞</span><b>'+(counts.BLOCKED||0)+'</b></div><div class="stat"><span>待审核</span><b>'+((counts.REVIEW||0)+(counts.ACCEPTANCE||0))+'</b></div>';
$("overview").innerHTML+='<div style="font-weight:700;margin-top:14px">最近 Session</div>'+(state.sessions||[]).slice(0,8).map(s=>'<div class="stat"><span>'+esc(s.agent_name)+' · '+esc(s.label||"session")+'</span><b>'+esc(s.status)+'</b></div>').join("");
const grants=state.oauth_grants||[];const clients=state.oauth_clients||[];
$("overview").innerHTML+='<div style="font-weight:700;margin-top:14px">OAuth 客户端 ('+clients.length+') / 授权 ('+grants.length+')</div>'+(grants.map(g=>'<div class="task" style="padding:8px 0"><div style="display:flex;justify-content:space-between;gap:6px;align-items:center"><b>'+esc(g.client_name||g.client_id)+'</b><span class="pill">'+esc(g.status)+'</span></div><div class="muted" style="font-size:11px">Agent: '+esc(g.agent_name)+' · Client: '+esc(g.client_id)+'</div><div class="muted" style="font-size:11px">Family: '+esc(g.family_id||"-")+' · Access:'+g.active_access_tokens+' / Refresh:'+g.active_refresh_tokens+'</div><div class="muted" style="font-size:11px">到期: '+esc(time(g.refresh_expires_at||g.access_expires_at||g.created_at))+'</div>'+(g.status==="active"?'<div style="display:flex;gap:6px;margin-top:6px"><button class="smallbtn revoke-family" data-family="'+esc(g.family_id||"")+'">撤销授权</button><button class="smallbtn revoke-client" data-client="'+esc(g.client_id)+'">撤销客户端</button></div>':"")+'</div>').join("")||'<div class="muted" style="padding:6px 0">暂无 OAuth 授权记录</div>');
$("overview").querySelectorAll(".revoke-family").forEach(btn=>btn.onclick=async()=>{const fid=btn.dataset.family;if(!fid||!confirm("确认撤销此授权 family ("+fid+")？"))return;try{const res=await api("/admin/api/oauth/families/"+encodeURIComponent(fid)+"/revoke",{method:"POST",body:JSON.stringify({project_id:$("project").value||null})});$("refreshLabel").textContent="已撤销 family · access:"+res.revoked_access_tokens+" refresh:"+res.revoked_refresh_tokens;await load()}catch(e){alert("撤销失败："+e.message)}});
$("overview").querySelectorAll(".revoke-client").forEach(btn=>btn.onclick=async()=>{const cid=btn.dataset.client;if(!cid||!confirm("确认独立撤销客户端 "+cid+" 的全部授权？不会影响同 Agent 其他客户端。"))return;try{const res=await api("/admin/api/oauth/clients/"+encodeURIComponent(cid)+"/revoke",{method:"POST",body:JSON.stringify({project_id:$("project").value||null})});$("refreshLabel").textContent="已撤销客户端 · access:"+res.revoked_access_tokens+" refresh:"+res.revoked_refresh_tokens;await load()}catch(e){alert("撤销失败："+e.message)}});
$("tasks").innerHTML=tasks.map(t=>'<div class="task"><strong>'+esc(t.task_key+" · "+t.title)+'</strong><div style="margin-top:5px"><span class="pill">'+esc(t.status)+'</span></div><div class="muted" style="margin-top:5px">'+esc(t.test_summary||t.last_error||"")+'</div>'+(String(t.commit_url||"").toLowerCase().startsWith("https://")?'<a target="_blank" rel="noreferrer" href="'+esc(t.commit_url)+'" style="color:#9bb5ff">Commit ↗</a>':'')+'</div>').join("")||'<div class="empty">暂无任务</div>'}
$("loginBtn").onclick=async()=>{try{await api("/admin/login",{method:"POST",body:JSON.stringify({token:$("secret").value})});$("secret").value="";showApp();await load()}catch(e){$("loginError").textContent="登录失败，请检查管理员密钥"}};
$("secret").addEventListener("keydown",e=>{if(e.key==="Enter")$("loginBtn").click()});
$("logout").onclick=async()=>{await api("/admin/logout",{method:"POST",body:"{}"}).catch(()=>{});showLogin()};
$("refresh").onclick=load;$("project").onchange=load;$("target").onchange=()=>{activeAgent=$("target").value;render()};
$("send").onclick=async()=>{const body=$("message").value.trim();if(!body)return;try{await api("/admin/api/messages",{method:"POST",body:JSON.stringify({project_id:$("project").value,recipient_agent_id:$("target").value||null,body})});$("message").value="";await load()}catch(e){alert("发送失败："+e.message)}};
(async()=>{try{const s=await api("/admin/api/state");showApp();state=s;render();}catch{showLogin()}setInterval(()=>{if(!$("app").classList.contains("hide"))load()},5000)})();
</script></body></html>`;

export async function handleAdminDashboard(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname === "/admin" || url.pathname === "/admin/") {
    return new Response(page, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" } });
  }
  if (url.pathname === "/admin/login" && request.method === "POST") {
    const data = await request.json().catch(() => ({})) as { token?: string };
    if (!env.BOOTSTRAP_ADMIN_TOKEN || typeof data.token !== "string") return json({ error: "INVALID_CREDENTIALS" }, 401);
    const [provided, expected] = await Promise.all([crypto.subtle.digest("SHA-256", new TextEncoder().encode(data.token)), crypto.subtle.digest("SHA-256", new TextEncoder().encode(env.BOOTSTRAP_ADMIN_TOKEN))]);
    const a = new Uint8Array(provided), b = new Uint8Array(expected);
    let diff = a.length ^ b.length; for (let i=0;i<Math.min(a.length,b.length);i++) diff |= a[i]^b[i];
    if (diff !== 0) return json({ error: "INVALID_CREDENTIALS" }, 401);
    const issued = String(Date.now());
    const signature = await sign(env.BOOTSTRAP_ADMIN_TOKEN, issued);
    return new Response(JSON.stringify({ ok: true }), { headers: { "content-type":"application/json", "cache-control":"no-store", "set-cookie": "dc_admin="+issued+"."+signature+"; Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=43200" } });
  }
  if (url.pathname === "/admin/logout" && request.method === "POST") {
    return new Response(JSON.stringify({ok:true}), { headers: { "content-type":"application/json", "cache-control":"no-store", "set-cookie":"dc_admin=; Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=0" } });
  }
  if (!url.pathname.startsWith("/admin/api/")) return null;
  if (!env.BOOTSTRAP_ADMIN_TOKEN || !(await validCookie(request, env.BOOTSTRAP_ADMIN_TOKEN))) return json({ error: "UNAUTHORIZED" }, 401);

  if (url.pathname === "/admin/api/state" && request.method === "GET") {
    const projectId = url.searchParams.get("project_id");
    const projects = await env.DB.prepare("SELECT id,project_key,name,repository_url,default_branch,phase FROM projects ORDER BY created_at DESC").all();
    const chosen = projectId || (projects.results[0] as {id:string}|undefined)?.id;
    if (!chosen) return json({ projects: projects.results, agents: [], tasks: [], messages: [], sessions: [], oauth_clients: [], oauth_grants: [] });
    const project = await env.DB.prepare("SELECT id,organization_id FROM projects WHERE id=?").bind(chosen).first<{id:string;organization_id:string}>();
    if (!project) return json({ error: "PROJECT_NOT_FOUND" }, 404);
    const currentNow = new Date().toISOString();
    const [agents, tasks, messages, sessions, rawClients, accessRows, refreshRows] = await Promise.all([
      env.DB.prepare("SELECT a.id,a.name,a.kind,a.status,a.last_seen_at,a.created_at FROM agents a JOIN project_agents pa ON pa.agent_id=a.id WHERE pa.project_id=? AND a.organization_id=? ORDER BY a.created_at").bind(chosen,project.organization_id).all(),
      env.DB.prepare("SELECT id,task_key,title,status,priority,assigned_agent_id,claimed_by_agent_id,result_sha,commit_url,test_summary,last_error,updated_at FROM tasks WHERE project_id=? AND organization_id=? ORDER BY updated_at DESC LIMIT 200").bind(chosen,project.organization_id).all(),
      env.DB.prepare("SELECT m.id,m.body,m.created_at,m.sender_agent_id,m.recipient_agent_id,sa.name AS sender_name,sa.kind AS sender_kind,ra.name AS recipient_name FROM messages m LEFT JOIN agents sa ON sa.id=m.sender_agent_id LEFT JOIN agents ra ON ra.id=m.recipient_agent_id WHERE m.project_id=? AND m.organization_id=? ORDER BY m.created_at DESC LIMIT 300").bind(chosen,project.organization_id).all(),
      env.DB.prepare("SELECT s.id,s.agent_id,s.label,s.status,s.created_at,s.last_seen_at,s.closed_at,a.name AS agent_name FROM agent_sessions s JOIN agents a ON a.id=s.agent_id WHERE s.project_id=? AND s.organization_id=? ORDER BY s.last_seen_at DESC LIMIT 100").bind(chosen,project.organization_id).all(),
      env.DB.prepare(`SELECT DISTINCT c.client_id,c.client_name,c.redirect_uris_json,c.created_at
        FROM oauth_clients c
        WHERE EXISTS (
          SELECT 1 FROM oauth_access_tokens t
          JOIN agents a ON a.id=t.agent_id
          JOIN project_agents pa ON pa.agent_id=a.id
          WHERE t.client_id=c.client_id AND pa.project_id=? AND a.organization_id=?
        ) OR EXISTS (
          SELECT 1 FROM oauth_refresh_tokens t
          JOIN agents a ON a.id=t.agent_id
          JOIN project_agents pa ON pa.agent_id=a.id
          WHERE t.client_id=c.client_id AND pa.project_id=? AND a.organization_id=?
        )
        ORDER BY c.created_at DESC LIMIT 100`).bind(chosen,project.organization_id,chosen,project.organization_id).all<{client_id:string;client_name:string;redirect_uris_json:string;created_at:string}>(),
      env.DB.prepare("SELECT t.family_id,t.client_id,c.client_name,t.agent_id,a.name AS agent_name,t.resource,t.scope,t.created_at,t.expires_at,t.revoked_at FROM oauth_access_tokens t JOIN agents a ON a.id=t.agent_id JOIN project_agents pa ON pa.agent_id=a.id LEFT JOIN oauth_clients c ON c.client_id=t.client_id WHERE pa.project_id=? AND a.organization_id=? ORDER BY t.created_at DESC LIMIT 200").bind(chosen,project.organization_id).all<{family_id:string|null;client_id:string;client_name:string|null;agent_id:string;agent_name:string;resource:string;scope:string;created_at:string;expires_at:string;revoked_at:string|null}>().catch(() => ({ results: [] })),
      env.DB.prepare("SELECT t.family_id,t.client_id,c.client_name,t.agent_id,a.name AS agent_name,t.resource,t.scope,t.created_at,t.expires_at,t.used_at,t.revoked_at FROM oauth_refresh_tokens t JOIN agents a ON a.id=t.agent_id JOIN project_agents pa ON pa.agent_id=a.id LEFT JOIN oauth_clients c ON c.client_id=t.client_id WHERE pa.project_id=? AND a.organization_id=? ORDER BY t.created_at DESC LIMIT 200").bind(chosen,project.organization_id).all<{family_id:string|null;client_id:string;client_name:string|null;agent_id:string;agent_name:string;resource:string;scope:string;created_at:string;expires_at:string;used_at:string|null;revoked_at:string|null}>().catch(() => ({ results: [] })),
    ]);
    type GrantEntry = {
      family_id: string | null;
      client_id: string;
      client_name: string | null;
      agent_id: string;
      agent_name: string;
      resource: string;
      scope: string;
      created_at: string;
      access_expires_at: string | null;
      refresh_expires_at: string | null;
      active_access_tokens: number;
      active_refresh_tokens: number;
      revoked_at: string | null;
      status: "active" | "revoked" | "expired";
    };
    const grantMap = new Map<string, GrantEntry>();
    const ensureGrant = (row: { family_id: string | null; client_id: string; client_name: string | null; agent_id: string; agent_name: string; resource: string; scope: string; created_at: string }) => {
      const key = row.family_id ? `fam:${row.family_id}` : `ca:${row.client_id}:${row.agent_id}`;
      let entry = grantMap.get(key);
      if (!entry) {
        entry = {
          family_id: row.family_id,
          client_id: row.client_id,
          client_name: row.client_name ?? null,
          agent_id: row.agent_id,
          agent_name: row.agent_name,
          resource: row.resource,
          scope: row.scope,
          created_at: row.created_at,
          access_expires_at: null,
          refresh_expires_at: null,
          active_access_tokens: 0,
          active_refresh_tokens: 0,
          revoked_at: null,
          status: "expired",
        };
        grantMap.set(key, entry);
      }
      if (row.created_at < entry.created_at) entry.created_at = row.created_at;
      return entry;
    };
    for (const row of accessRows.results) {
      const entry = ensureGrant(row);
      if (!entry.access_expires_at || row.expires_at > entry.access_expires_at) entry.access_expires_at = row.expires_at;
      if (row.revoked_at && (!entry.revoked_at || row.revoked_at > entry.revoked_at)) entry.revoked_at = row.revoked_at;
      if (!row.revoked_at && row.expires_at > currentNow) entry.active_access_tokens += 1;
    }
    for (const row of refreshRows.results) {
      const entry = ensureGrant(row);
      if (!entry.refresh_expires_at || row.expires_at > entry.refresh_expires_at) entry.refresh_expires_at = row.expires_at;
      if (row.revoked_at && (!entry.revoked_at || row.revoked_at > entry.revoked_at)) entry.revoked_at = row.revoked_at;
      if (!row.revoked_at && !row.used_at && row.expires_at > currentNow) entry.active_refresh_tokens += 1;
    }
    const oauthGrants = [...grantMap.values()].map((g) => {
      const hasActive = g.active_access_tokens > 0 || g.active_refresh_tokens > 0;
      const status: "active" | "revoked" | "expired" = hasActive ? "active" : (g.revoked_at ? "revoked" : "expired");
      return { ...g, status };
    }).sort((a, b) => b.created_at.localeCompare(a.created_at));
    const oauthClients = rawClients.results.map((c) => {
      const matching = oauthGrants.filter((g) => g.client_id === c.client_id);
      let redirectUris: string[] = [];
      try { redirectUris = JSON.parse(c.redirect_uris_json); } catch { redirectUris = []; }
      return {
        client_id: c.client_id,
        client_name: c.client_name,
        redirect_uris: redirectUris,
        token_endpoint_auth_method: "none",
        created_at: c.created_at,
        active_grants: matching.filter((g) => g.status === "active").length,
        total_grants: matching.length,
      };
    });
    return json({ projects: projects.results, project_id: chosen, agents: agents.results, tasks: tasks.results, messages: messages.results.reverse(), sessions: sessions.results, oauth_clients: oauthClients, oauth_grants: oauthGrants });
  }
  if (request.method === "POST" && !validSameOrigin(request, url)) {
    return json({ error: "INVALID_ORIGIN" }, 403);
  }
  const familyRevokeMatch = url.pathname.match(/^\/admin\/api\/oauth\/families\/([^/]+)\/revoke$/);
  if (familyRevokeMatch && request.method === "POST") {
    const familyId = decodeURIComponent(familyRevokeMatch[1]);
    const data = await request.json().catch(() => ({})) as { project_id?: string | null };
    if (!data.project_id || typeof data.project_id !== "string") return json({ error: "PROJECT_ID_REQUIRED" }, 400);
    const proj = await env.DB.prepare("SELECT id,organization_id FROM projects WHERE id=?").bind(data.project_id).first<{id:string;organization_id:string}>();
    if (!proj) return json({ error: "PROJECT_NOT_FOUND" }, 404);
    const [accMeta, refMeta] = await Promise.all([
      env.DB.prepare("SELECT t.client_id,t.agent_id,a.organization_id FROM oauth_access_tokens t JOIN agents a ON a.id=t.agent_id WHERE t.family_id=? LIMIT 1").bind(familyId).first<{client_id:string;agent_id:string;organization_id:string}>(),
      env.DB.prepare("SELECT t.client_id,t.agent_id,a.organization_id FROM oauth_refresh_tokens t JOIN agents a ON a.id=t.agent_id WHERE t.family_id=? LIMIT 1").bind(familyId).first<{client_id:string;agent_id:string;organization_id:string}>(),
    ]);
    const meta = accMeta ?? refMeta;
    if (!meta) return json({ error: "OAUTH_FAMILY_NOT_FOUND" }, 404);
    if (proj.organization_id !== meta.organization_id) return json({ error: "PROJECT_SCOPE_MISMATCH" }, 403);
    const member = await env.DB.prepare("SELECT 1 FROM project_agents WHERE project_id=? AND agent_id=? LIMIT 1").bind(proj.id, meta.agent_id).first();
    if (!member) return json({ error: "PROJECT_SCOPE_MISMATCH" }, 403);
    const stamp = new Date().toISOString();
    const [accRes, refRes] = await env.DB.batch([
      env.DB.prepare("UPDATE oauth_access_tokens SET revoked_at=? WHERE family_id=? AND agent_id=? AND revoked_at IS NULL").bind(stamp, familyId, meta.agent_id),
      env.DB.prepare("UPDATE oauth_refresh_tokens SET revoked_at=? WHERE family_id=? AND agent_id=? AND revoked_at IS NULL").bind(stamp, familyId, meta.agent_id),
    ]);
    const revokedAccess = accRes.meta.changes ?? 0;
    const revokedRefresh = refRes.meta.changes ?? 0;
    const adminActor = await env.DB.prepare("SELECT id FROM agents WHERE organization_id=? AND kind='admin' ORDER BY created_at LIMIT 1").bind(proj.organization_id).first<{id:string}>();
    await env.DB.prepare("INSERT INTO audit_events (id,organization_id,actor_type,actor_id,action,resource_type,resource_id,metadata_json) VALUES (?,?, 'admin',?,'admin.oauth_family_revoked','oauth_family',?,?)")
      .bind(crypto.randomUUID(), proj.organization_id, adminActor?.id ?? meta.agent_id, familyId, JSON.stringify({ project_id: proj.id, client_id: meta.client_id, agent_id: meta.agent_id, revoked_access_tokens: revokedAccess, revoked_refresh_tokens: revokedRefresh })).run();
    return json({ ok: true, scope: "family", project_id: proj.id, family_id: familyId, client_id: meta.client_id, agent_id: meta.agent_id, revoked_access_tokens: revokedAccess, revoked_refresh_tokens: revokedRefresh, already_revoked: revokedAccess === 0 && revokedRefresh === 0 });
  }
  const clientRevokeMatch = url.pathname.match(/^\/admin\/api\/oauth\/clients\/([^/]+)\/revoke$/);
  if (clientRevokeMatch && request.method === "POST") {
    const clientId = decodeURIComponent(clientRevokeMatch[1]);
    const data = await request.json().catch(() => ({})) as { project_id?: string | null };
    if (!data.project_id || typeof data.project_id !== "string") return json({ error: "PROJECT_ID_REQUIRED" }, 400);
    const proj = await env.DB.prepare("SELECT id,organization_id FROM projects WHERE id=?").bind(data.project_id).first<{id:string;organization_id:string}>();
    if (!proj) return json({ error: "PROJECT_NOT_FOUND" }, 404);
    const clientInProject = await env.DB.prepare(`SELECT 1 FROM oauth_access_tokens t
        JOIN agents a ON a.id=t.agent_id
        JOIN project_agents pa ON pa.agent_id=a.id
        WHERE t.client_id=? AND pa.project_id=? AND a.organization_id=?
      UNION SELECT 1 FROM oauth_refresh_tokens t
        JOIN agents a ON a.id=t.agent_id
        JOIN project_agents pa ON pa.agent_id=a.id
        WHERE t.client_id=? AND pa.project_id=? AND a.organization_id=? LIMIT 1`)
      .bind(clientId, proj.id, proj.organization_id, clientId, proj.id, proj.organization_id).first();
    if (!clientInProject) return json({ error: "OAUTH_CLIENT_NOT_FOUND_IN_PROJECT" }, 404);
    const stamp = new Date().toISOString();
    const [accRes, refRes] = await env.DB.batch([
      env.DB.prepare("UPDATE oauth_access_tokens SET revoked_at=? WHERE client_id=? AND revoked_at IS NULL AND agent_id IN (SELECT pa.agent_id FROM project_agents pa JOIN agents a ON a.id=pa.agent_id WHERE pa.project_id=? AND a.organization_id=?)").bind(stamp, clientId, proj.id, proj.organization_id),
      env.DB.prepare("UPDATE oauth_refresh_tokens SET revoked_at=? WHERE client_id=? AND revoked_at IS NULL AND agent_id IN (SELECT pa.agent_id FROM project_agents pa JOIN agents a ON a.id=pa.agent_id WHERE pa.project_id=? AND a.organization_id=?)").bind(stamp, clientId, proj.id, proj.organization_id),
    ]);
    const revokedAccess = accRes.meta.changes ?? 0;
    const revokedRefresh = refRes.meta.changes ?? 0;
    const adminActor = await env.DB.prepare("SELECT id FROM agents WHERE organization_id=? AND kind='admin' ORDER BY created_at LIMIT 1").bind(proj.organization_id).first<{id:string}>();
    await env.DB.prepare("INSERT INTO audit_events (id,organization_id,actor_type,actor_id,action,resource_type,resource_id,metadata_json) VALUES (?,?, 'admin',?,'admin.oauth_client_revoked','oauth_client',?,?)")
      .bind(crypto.randomUUID(), proj.organization_id, adminActor?.id ?? clientId, clientId, JSON.stringify({ project_id: proj.id, client_id: clientId, organization_id: proj.organization_id, revoked_access_tokens: revokedAccess, revoked_refresh_tokens: revokedRefresh })).run();
    return json({ ok: true, scope: "client", project_id: proj.id, client_id: clientId, organization_id: proj.organization_id, revoked_access_tokens: revokedAccess, revoked_refresh_tokens: revokedRefresh, already_revoked: revokedAccess === 0 && revokedRefresh === 0 });
  }
  if (url.pathname === "/admin/api/messages" && request.method === "POST") {
    const data = await request.json().catch(() => ({})) as {project_id?:string;recipient_agent_id?:string|null;body?:string};
    if (!data.project_id || typeof data.body !== "string" || !data.body.trim() || data.body.length > 20000) return json({error:"INVALID_MESSAGE"},400);
    const project = await env.DB.prepare("SELECT id,organization_id FROM projects WHERE id=?").bind(data.project_id).first<{id:string;organization_id:string}>();
    if (!project) return json({error:"PROJECT_NOT_FOUND"},404);
    if (data.recipient_agent_id) {
      const recipient = await env.DB.prepare("SELECT a.id FROM agents a JOIN project_agents pa ON pa.agent_id=a.id WHERE a.id=? AND pa.project_id=? AND a.organization_id=? AND a.status!='revoked'").bind(data.recipient_agent_id,data.project_id,project.organization_id).first();
      if (!recipient) return json({error:"RECIPIENT_NOT_IN_PROJECT"},400);
    }
    let admin = await env.DB.prepare("SELECT id FROM agents WHERE organization_id=? AND kind='admin' ORDER BY created_at LIMIT 1").bind(project.organization_id).first<{id:string}>();
    if (!admin) {
      const adminId = crypto.randomUUID(), token = "dca_admin_" + crypto.randomUUID();
      const digest = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token));
      const hash = [...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,"0")).join("");
      await env.DB.prepare("INSERT INTO agents (id,organization_id,name,kind,token_hash,status) VALUES (?,?,?,'admin',?,'online')").bind(adminId,project.organization_id,"管理员",hash).run();
      admin = {id:adminId};
    }
    await env.DB.prepare("INSERT INTO project_agents (project_id,agent_id,role) VALUES (?,?,'maintainer') ON CONFLICT(project_id,agent_id) DO NOTHING").bind(data.project_id,admin.id).run();
    const messageId = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO messages (id,organization_id,project_id,task_id,sender_agent_id,recipient_agent_id,body,sender_session_id,recipient_session_id) VALUES (?,?,?,NULL,?,?,?,NULL,NULL)")
      .bind(messageId,project.organization_id,data.project_id,admin.id,data.recipient_agent_id||null,data.body.trim()).run();
    await env.DB.prepare("INSERT INTO audit_events (id,organization_id,actor_type,actor_id,action,resource_type,resource_id,metadata_json) VALUES (?,?, 'admin',?,'admin.message_sent','message',?,'{}')").bind(crypto.randomUUID(),project.organization_id,admin.id,messageId).run();
    return json({id:messageId},201);
  }
  return json({error:"NOT_FOUND"},404);
}
