import type { Env } from "./index";

const json = (data: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...Object.fromEntries(new Headers(headers)) } });
const html = (body: string) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" } });
const enc = (s: string) => new TextEncoder().encode(s);
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
async function hash(s: string) { const d = await crypto.subtle.digest("SHA-256", enc(s)); return [...new Uint8Array(d)].map(x=>x.toString(16).padStart(2,"0")).join(""); }
const random = (n=32) => { const b=new Uint8Array(n); crypto.getRandomValues(b); return b64url(b); };
const esc = (s:string) => s.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
const base = (request:Request) => new URL(request.url).origin;
const allowedRedirect = (u: string) => {
 try {
  const x = new URL(u);
  if (x.username || x.password || x.hash) return false;
  const host = x.hostname.toLowerCase();
  if (x.protocol === "https:") return host === "chatgpt.com" || host.endsWith(".chatgpt.com");
  if (x.protocol === "http:") return host === "127.0.0.1" || host === "localhost" || host === "[::1]";
  return false;
 } catch { return false; }
};

export async function handleOAuth(request:Request, env:Env):Promise<Response|null> {
 const url=new URL(request.url), origin=base(request), path=url.pathname;
 if(request.method==="GET" && path==="/.well-known/oauth-protected-resource") return json({resource:origin+"/mcp",authorization_servers:[origin],scopes_supported:["devcollab"],bearer_methods_supported:["header"]});
 if(request.method==="GET" && path==="/.well-known/oauth-authorization-server") return json({issuer:origin,authorization_endpoint:origin+"/authorize",token_endpoint:origin+"/token",registration_endpoint:origin+"/register",response_types_supported:["code"],grant_types_supported:["authorization_code","refresh_token"],code_challenge_methods_supported:["S256"],token_endpoint_auth_methods_supported:["none"],scopes_supported:["devcollab","offline_access"],client_id_metadata_document_supported:true,revocation_endpoint:origin+"/revoke"});
 if(request.method==="POST" && path==="/register") {
  const raw = await request.json().catch(() => null);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return json({error:"invalid_client_metadata",error_description:"Request body must be a JSON object."},400);
  const data = raw as {client_name?:unknown;redirect_uris?:unknown;token_endpoint_auth_method?:unknown;grant_types?:unknown;response_types?:unknown;scope?:unknown};
  if(data.token_endpoint_auth_method !== undefined && data.token_endpoint_auth_method!=="none") return json({error:"invalid_client_metadata",error_description:"Only token_endpoint_auth_method=none is supported."},400);
  if(data.grant_types !== undefined && (!Array.isArray(data.grant_types) || !data.grant_types.length || data.grant_types.some(g=>g!=="authorization_code"&&g!=="refresh_token"))) return json({error:"invalid_client_metadata",error_description:"Unsupported grant_types; allowed: authorization_code, refresh_token."},400);
  if(data.response_types !== undefined && (!Array.isArray(data.response_types) || !data.response_types.length || data.response_types.some(r=>r!=="code"))) return json({error:"invalid_client_metadata",error_description:"Unsupported response_types; allowed: code."},400);
  if(data.scope !== undefined && typeof data.scope !== "string") return json({error:"invalid_client_metadata",error_description:"scope must be a string."},400);
  const redirects=Array.isArray(data.redirect_uris)?data.redirect_uris.filter((x):x is string=>typeof x==="string"&&allowedRedirect(x)):[];
  if(!redirects.length || !Array.isArray(data.redirect_uris) || redirects.length!==data.redirect_uris.length) return json({error:"invalid_client_metadata",error_description:"redirect_uris must be a non-empty array of https://*.chatgpt.com or http://127.0.0.1|localhost|[::1] loopback URIs."},400);
  const clientName=typeof data.client_name==="string"&&data.client_name.trim()?data.client_name.trim().slice(0,120):"MCP client";
  const clientId="dca_client_"+random(18);
  await env.DB.prepare("INSERT INTO oauth_clients(client_id,client_name,redirect_uris_json) VALUES(?,?,?)").bind(clientId,clientName,JSON.stringify(redirects)).run();
  return json({client_id:clientId,client_name:clientName,redirect_uris:redirects,token_endpoint_auth_method:"none",grant_types:Array.isArray(data.grant_types)?data.grant_types:["authorization_code","refresh_token"],response_types:Array.isArray(data.response_types)?data.response_types:["code"]}, 201);
 }
 if(path==="/authorize" && request.method==="GET") {
  const p=url.searchParams, clientId=p.get("client_id")||"", redirect=p.get("redirect_uri")||"", state=p.get("state")||"", challenge=p.get("code_challenge")||"", scope=p.get("scope")||"devcollab", method=p.get("code_challenge_method")||"", resource=p.get("resource")||origin+"/mcp";
  let client=await env.DB.prepare("SELECT client_name,redirect_uris_json FROM oauth_clients WHERE client_id=?").bind(clientId).first<{client_name:string;redirect_uris_json:string}>();
  if(!client && /^https:\/\//i.test(clientId)) {
   try {
    const metaUrl=new URL(clientId),host=metaUrl.hostname.toLowerCase();
    if(metaUrl.protocol!=="https:" || metaUrl.port || metaUrl.username || metaUrl.password || !(host==="openai.com" || host.endsWith(".openai.com") || host==="chatgpt.com" || host.endsWith(".chatgpt.com"))) return json({error:"invalid_client"},400);
    const response=await fetch(metaUrl.toString(),{redirect:"manual",headers:{accept:"application/json"}});
    if(!response.ok || response.status>=300) return json({error:"invalid_client"},400);
    const raw=await response.text(); if(raw.length>16384) return json({error:"invalid_client_metadata"},400);
    const meta=JSON.parse(raw) as {client_name?:string;redirect_uris?:string[];token_endpoint_auth_method?:string;token_endpoint_auth_methods_supported?:string[]};
    const uris=Array.isArray(meta.redirect_uris)?meta.redirect_uris.filter(x=>typeof x==="string"&&allowedRedirect(x)):[];
    const supportsNone = meta.token_endpoint_auth_method === "none" || !meta.token_endpoint_auth_method || (Array.isArray(meta.token_endpoint_auth_methods_supported) && meta.token_endpoint_auth_methods_supported.includes("none"));
    if(!uris.length || uris.length!==meta.redirect_uris?.length || !supportsNone) return json({error:"invalid_client_metadata"},400);
    const name=typeof meta.client_name==="string"?meta.client_name.slice(0,120):"ChatGPT CIMD client";
    await env.DB.prepare("INSERT OR IGNORE INTO oauth_clients(client_id,client_name,redirect_uris_json) VALUES(?,?,?)").bind(clientId,name,JSON.stringify(uris)).run();
    client={client_name:name,redirect_uris_json:JSON.stringify(uris)};
   } catch { return json({error:"invalid_client_metadata"},400); }
  }
  if(!client || !JSON.parse(client.redirect_uris_json).includes(redirect) || !allowedRedirect(redirect) || !state || !scope.split(" ").includes("devcollab") || scope.split(" ").some(s=>!["devcollab","offline_access"].includes(s)) || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge) || method!=="S256" || resource!==origin+"/mcp") return json({error:"invalid_request"},400);
  const hidden=(k:string,v:string)=>`<input type="hidden" name="${k}" value="${esc(v)}">`;
  return html(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Authorize DevCollab</title><main style="font:16px system-ui;max-width:480px;margin:10vh auto;padding:24px"><h2>Connect ${esc(client.client_name)}</h2><p>Enter the dedicated DevCollab Agent Token for your agent. It is used only to authorize this connection and is never returned to the OAuth client.</p><form method="post" action="/authorize">${hidden("client_id",clientId)}${hidden("redirect_uri",redirect)}${hidden("state",state)}${hidden("code_challenge",challenge)}${hidden("resource",resource)}${hidden("scope",scope)}<label>DevCollab Agent Token<br><input name="agent_token" type="password" autocomplete="off" required style="box-sizing:border-box;width:100%;padding:12px;margin:8px 0"></label><button style="padding:12px 20px">Authorize</button></form></main>`);
 }
 if(path==="/authorize" && request.method==="POST") {
  const f=await request.formData(), get=(k:string)=>String(f.get(k)||"");
  const clientId=get("client_id"),redirect=get("redirect_uri"),state=get("state"),challenge=get("code_challenge"),resource=get("resource"),scope=get("scope")||"devcollab",token=get("agent_token").trim();
  const client=await env.DB.prepare("SELECT redirect_uris_json FROM oauth_clients WHERE client_id=?").bind(clientId).first<{redirect_uris_json:string}>();
  if(!client || !JSON.parse(client.redirect_uris_json).includes(redirect) || !allowedRedirect(redirect) || resource!==origin+"/mcp") return json({error:"invalid_request"},400);
  const agent=await env.DB.prepare("SELECT id FROM agents WHERE token_hash=? AND status!='revoked'").bind(await hash(token)).first<{id:string}>();
  const hidden=(k:string,v:string)=>`<input type="hidden" name="${k}" value="${esc(v)}">`;
  const retryForm=(message:string)=>html(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>DevCollab authorization</title><main style="font:16px system-ui;max-width:520px;margin:10vh auto;padding:28px;color:#172033"><h1 style="color:#b42318">Authorization not completed</h1><p>${esc(message)}</p><p>Check that you entered the dedicated DevCollab Agent Token and that it has not been revoked.</p><form method="post" action="/authorize">${hidden("client_id",clientId)}${hidden("redirect_uri",redirect)}${hidden("state",state)}${hidden("code_challenge",challenge)}${hidden("resource",resource)}${hidden("scope",scope)}<label>DevCollab Agent Token<br><input name="agent_token" type="password" autocomplete="off" required style="box-sizing:border-box;width:100%;padding:12px;margin:8px 0"></label><button style="padding:12px 20px">Try again</button></form></main></html>`);
  if(!agent) return retryForm("The token is invalid or revoked. No authorization was granted.");
  const code=random(32),expires=new Date(Date.now()+300000).toISOString();
  await env.DB.prepare("INSERT INTO oauth_authorization_codes(code_hash,client_id,agent_id,redirect_uri,code_challenge,resource,expires_at,scope) VALUES(?,?,?,?,?,?,?,?)").bind(await hash(code),clientId,agent.id,redirect,challenge,resource,expires,scope).run();
  const callback=redirect+(redirect.includes("?")?"&":"?")+"code="+encodeURIComponent(code)+"&state="+encodeURIComponent(state);
  return html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="refresh" content="2;url=${esc(callback)}"><title>DevCollab connected</title></head><body><main style="font:16px system-ui;max-width:520px;margin:12vh auto;padding:28px;text-align:center;color:#172033"><div style="font-size:52px;color:#16803c">✓</div><h1 style="color:#16803c">Authorization successful</h1><p>Your DevCollab Agent Token was verified. DevCollab has approved this connection.</p><p>You will be returned to your client automatically in a moment.</p><p><a href="${esc(callback)}" style="display:inline-block;background:#1677ff;color:white;text-decoration:none;padding:12px 22px;border-radius:8px">Return to ChatGPT now</a></p><p style="font-size:13px;color:#667085">If you are not redirected, use the button above. You may close this page after returning to your client.</p></main></body></html>`);
 }
 if(path==="/token" && request.method==="POST") {
  let getParam: (k: string) => string;
  const ct = request.headers.get("content-type") || "";
  if (ct.includes("application/json")) {
   const j = await request.json().catch(() => ({})) as Record<string, unknown>;
   getParam = (k) => (typeof j[k] === "string" ? j[k] as string : "");
  } else {
   const f = await request.formData();
   getParam = (k) => String(f.get(k) || "");
  }
  const grant = getParam("grant_type");
  if(grant==="refresh_token") {
   const refresh=getParam("refresh_token"),clientId=getParam("client_id"),resourceParam=getParam("resource");
   const row=await env.DB.prepare("SELECT family_id,agent_id,resource,scope,expires_at,used_at,revoked_at FROM oauth_refresh_tokens WHERE token_hash=? AND client_id=?").bind(await hash(refresh),clientId).first<{family_id:string;agent_id:string;resource:string;scope:string;expires_at:string;used_at:string|null;revoked_at:string|null}>();
   if(!row || row.revoked_at || row.expires_at<=new Date().toISOString() || (resourceParam && resourceParam!==row.resource)) return json({error:"invalid_grant"},400);
   if(row.used_at) { await env.DB.batch([env.DB.prepare("UPDATE oauth_refresh_tokens SET revoked_at=? WHERE family_id=? AND revoked_at IS NULL").bind(new Date().toISOString(),row.family_id),env.DB.prepare("UPDATE oauth_access_tokens SET revoked_at=? WHERE family_id=? AND revoked_at IS NULL").bind(new Date().toISOString(),row.family_id)]); return json({error:"invalid_grant",error_description:"Refresh token reuse detected; reauthorization required."},400); }
   const next=random(48),nextHash=await hash(next),access=random(40),accessExpiry=new Date(Date.now()+3600000).toISOString(),refreshExpiry=new Date(Date.now()+30*86400000).toISOString(),stamp=new Date().toISOString();
   const consumed=await env.DB.prepare("UPDATE oauth_refresh_tokens SET used_at=?,replaced_by_hash=? WHERE token_hash=? AND used_at IS NULL AND revoked_at IS NULL").bind(stamp,nextHash,await hash(refresh)).run();
   if(!consumed.meta.changes) return json({error:"invalid_grant"},400);
   await env.DB.batch([env.DB.prepare("INSERT INTO oauth_refresh_tokens(token_hash,family_id,client_id,agent_id,resource,scope,expires_at) VALUES(?,?,?,?,?,?,?)").bind(nextHash,row.family_id,clientId,row.agent_id,row.resource,row.scope,refreshExpiry),env.DB.prepare("INSERT INTO oauth_access_tokens(token_hash,client_id,agent_id,resource,scope,expires_at,family_id) VALUES(?,?,?,?,?,?,?)").bind(await hash(access),clientId,row.agent_id,row.resource,row.scope,accessExpiry,row.family_id)]);
   return json({access_token:access,token_type:"Bearer",expires_in:3600,refresh_token:next,refresh_token_expires_in:2592000,scope:row.scope});
  }
  if(grant!=="authorization_code") return json({error:"unsupported_grant_type"},400);
  const code=getParam("code"),clientId=getParam("client_id"),redirect=getParam("redirect_uri"),verifier=getParam("code_verifier"),explicitResource=getParam("resource");
  if(!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return json({error:"invalid_grant"},400);
  const digest=await crypto.subtle.digest("SHA-256",enc(verifier)),challenge=b64url(new Uint8Array(digest));
  const row=await env.DB.prepare("SELECT agent_id,redirect_uri,code_challenge,resource,expires_at,used_at,scope FROM oauth_authorization_codes WHERE code_hash=? AND client_id=?").bind(await hash(code),clientId).first<{agent_id:string;redirect_uri:string;code_challenge:string;resource:string;expires_at:string;used_at:string|null;scope:string}>();
  const resource = explicitResource || row?.resource || "";
  if(!row||row.used_at||row.expires_at<=new Date().toISOString()||row.redirect_uri!==redirect||row.code_challenge!==challenge||row.resource!==resource||resource!==origin+"/mcp") return json({error:"invalid_grant"},400);
  const consumed=await env.DB.prepare("UPDATE oauth_authorization_codes SET used_at=? WHERE code_hash=? AND used_at IS NULL").bind(new Date().toISOString(),await hash(code)).run();
  if(!consumed.meta.changes) return json({error:"invalid_grant"},400);
  const access=random(40),refresh=random(48),family=random(24),expiresAt=new Date(Date.now()+3600000).toISOString(),refreshExpires=new Date(Date.now()+30*86400000).toISOString();
  await env.DB.batch([env.DB.prepare("INSERT INTO oauth_access_tokens(token_hash,client_id,agent_id,resource,scope,expires_at,family_id) VALUES(?,?,?,?,?,?,?)").bind(await hash(access),clientId,row.agent_id,resource,row.scope,expiresAt,family),env.DB.prepare("INSERT INTO oauth_refresh_tokens(token_hash,family_id,client_id,agent_id,resource,scope,expires_at) VALUES(?,?,?,?,?,?,?)").bind(await hash(refresh),family,clientId,row.agent_id,resource,row.scope,refreshExpires)]);
  return json({access_token:access,token_type:"Bearer",expires_in:3600,refresh_token:refresh,refresh_token_expires_in:2592000,scope:row.scope});
 }
 if(request.method==="POST" && path==="/revoke") {
  const ct=request.headers.get("content-type")||"", form=ct.includes("application/json")?await request.json().catch(()=>({})):await request.formData();
  const get=(k:string)=>String(form instanceof FormData?form.get(k)||"":(form as Record<string,unknown>)[k]||"");
  const token=get("token").trim();
  if(token) {
   const h=await hash(token),stamp=new Date().toISOString();
   const [accRow,refRow]=await Promise.all([
    env.DB.prepare("SELECT family_id FROM oauth_access_tokens WHERE token_hash=?").bind(h).first<{family_id:string|null}>(),
    env.DB.prepare("SELECT family_id FROM oauth_refresh_tokens WHERE token_hash=?").bind(h).first<{family_id:string|null}>(),
   ]);
   const familyId=accRow?.family_id ?? refRow?.family_id ?? null;
   if(familyId) {
    await env.DB.batch([
     env.DB.prepare("UPDATE oauth_access_tokens SET revoked_at=? WHERE (token_hash=? OR family_id=?) AND revoked_at IS NULL").bind(stamp,h,familyId),
     env.DB.prepare("UPDATE oauth_refresh_tokens SET revoked_at=? WHERE (token_hash=? OR family_id=?) AND revoked_at IS NULL").bind(stamp,h,familyId),
    ]);
   } else {
    await env.DB.batch([
     env.DB.prepare("UPDATE oauth_access_tokens SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL").bind(stamp,h),
     env.DB.prepare("UPDATE oauth_refresh_tokens SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL").bind(stamp,h),
    ]);
   }
  }
  return json({},200);
 }
 return null;
}

export type OAuthAuthContext = {
 id: string;
 client_id: string;
 client_name: string | null;
 family_id: string | null;
};

export async function authenticateOAuthToken(token:string,env:Env,resource:string):Promise<OAuthAuthContext|null>{
 const row=await env.DB.prepare("SELECT t.agent_id,t.client_id,t.family_id,c.client_name FROM oauth_access_tokens t LEFT JOIN oauth_clients c ON c.client_id=t.client_id WHERE t.token_hash=? AND t.resource=? AND t.expires_at>? AND t.revoked_at IS NULL AND t.scope LIKE ?").bind(await hash(token),resource,new Date().toISOString(),"%devcollab%").first<{agent_id:string;client_id:string;family_id:string|null;client_name:string|null}>();
 return row?{id:row.agent_id,client_id:row.client_id,client_name:row.client_name??null,family_id:row.family_id??null}:null;
}
