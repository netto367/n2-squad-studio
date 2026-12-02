import {random,hash,challenge,seal,unseal,equal} from './security.mjs';
import {PlatformError} from './providers.mjs';

const ready=env=>{
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(env.STUDIO_OWNER_ID||'')||!env.SUPABASE_SERVICE_ROLE_KEY||!env.SUPABASE_PUBLISHABLE_KEY||!env.SUPABASE_OAUTH_CLIENT_ID||!env.SUPABASE_OAUTH_CLIENT_SECRET||!/^[0-9a-f]{64}$/i.test(env.INTEGRATION_ENCRYPTION_KEY||''))throw new PlatformError(503,'Conexão Supabase indisponível.');
  let url;try{url=new URL(env.SUPABASE_URL||'');}catch{throw new PlatformError(503,'Projeto Supabase indisponível.');}
  if(url.protocol!=='https:'||!/^[-a-z0-9]+\.supabase\.co$/i.test(url.hostname))throw new PlatformError(503,'Projeto Supabase indisponível.');
  return {url:url.origin,ref:url.hostname.split('.')[0]};
};
export const installationReady=env=>{try{ready(env);return true;}catch{return false;}};
const expireCookie='n2install=; HttpOnly; Secure; SameSite=Lax; Path=/api/installation; Max-Age=0';

export async function beginInstallation(request,store,env,origin){
  if(typeof request!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(request))throw new PlatformError(400,'Pedido do dispositivo inválido.');
  const {ref}=ready(env),rows=await store.table('transactions','?hash=eq.'+hash(request)+'&kind=eq.device&consumed=eq.false',{admin:true}),device=rows?.[0];
  if(!device||Date.parse(device.expires_at)<=Date.now())throw new PlatformError(410,'Pedido do dispositivo expirado.');
  const saved=unseal(device.sealed,env.INTEGRATION_ENCRYPTION_KEY);
  if(!saved.challenge||saved.access_token)throw new PlatformError(409,'Pedido do dispositivo inválido.');
  if(!await store.rpc('rate',{k:'installation:'+hash(request),lim:5,seconds:600},{admin:true}))throw new PlatformError(429,'Tente novamente mais tarde.');
  const state=random(),verifier=random(),redirect=origin+'/api/installation/callback';
  await store.table('transactions','',{admin:true,method:'POST',body:{hash:hash(state),kind:'installation-oauth',sealed:seal({request_hash:device.hash,device_sealed:device.sealed,verifier,redirect,ref},env.INTEGRATION_ENCRYPTION_KEY),expires_at:new Date(Date.now()+600000).toISOString()}});
  const url=new URL('https://api.supabase.com/v1/oauth/authorize');
  for(const [key,value] of Object.entries({client_id:env.SUPABASE_OAUTH_CLIENT_ID,redirect_uri:redirect,response_type:'code',state,code_challenge:challenge(verifier),code_challenge_method:'S256'}))url.searchParams.set(key,value);
  return {url:url.href,cookie:`n2install=${state}; HttpOnly; Secure; SameSite=Lax; Path=/api/installation; Max-Age=600`};
}

export async function finishInstallation({state,code,cookie},store,env,origin,fetcher=fetch){
  const {url,ref}=ready(env),redirect=origin+'/api/installation/callback';
  if(!state||!code||!equal(cookie,state))throw new PlatformError(403,'Autorização inválida.');
  const rows=await store.rpc('take_transaction',{k:hash(state)},{admin:true}),tx=rows?.[0];
  if(!tx||tx.kind!=='installation-oauth'||Date.parse(tx.expires_at)<=Date.now())throw new PlatformError(410,'Autorização expirada.');
  const saved=unseal(tx.sealed,env.INTEGRATION_ENCRYPTION_KEY);
  if(saved.redirect!==redirect||saved.ref!==ref)throw new PlatformError(403,'Projeto alterado. Reinicie a conexão.');
  const form=new URLSearchParams({grant_type:'authorization_code',code,redirect_uri:redirect,code_verifier:saved.verifier});
  const exchange=await fetcher('https://api.supabase.com/v1/oauth/token',{method:'POST',headers:{Authorization:'Basic '+Buffer.from(env.SUPABASE_OAUTH_CLIENT_ID+':'+env.SUPABASE_OAUTH_CLIENT_SECRET).toString('base64'),'Content-Type':'application/x-www-form-urlencoded'},body:form,redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!exchange.ok)throw new PlatformError(401,'Autorização Supabase recusada.');
  const management=await exchange.json();
  if(typeof management.access_token!=='string'||!management.access_token)throw new PlatformError(401,'Autorização Supabase incompleta.');
  const keysResponse=await fetcher(`https://api.supabase.com/v1/projects/${encodeURIComponent(ref)}/api-keys?reveal=true`,{headers:{Authorization:'Bearer '+management.access_token},redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!keysResponse.ok)throw new PlatformError(403,'A conta não comprovou acesso ao projeto configurado.');
  const keys=await keysResponse.json();
  if(!Array.isArray(keys)||!keys.reduce((found,key)=>equal(key?.api_key,env.SUPABASE_SERVICE_ROLE_KEY)||found,false))throw new PlatformError(403,'A conta não comprovou acesso ao projeto configurado.');
  const owner=await store.raw('/auth/v1/admin/users/'+encodeURIComponent(env.STUDIO_OWNER_ID),{admin:true});
  if(owner?.id!==env.STUDIO_OWNER_ID||typeof owner.email!=='string'||!owner.email)throw new PlatformError(503,'Usuário do Studio indisponível.');
  const link=await store.raw('/auth/v1/admin/generate_link',{admin:true,method:'POST',body:{type:'magiclink',email:owner.email}});
  if(typeof link?.hashed_token!=='string'||link.user?.id!==env.STUDIO_OWNER_ID)throw new PlatformError(502,'Não foi possível emitir a sessão do Studio.');
  const session=await store.raw('/auth/v1/verify',{method:'POST',body:{type:'magiclink',token_hash:link.hashed_token}});
  if(typeof session?.access_token!=='string'||typeof session?.refresh_token!=='string'||(await store.user(session.access_token)).id!==env.STUDIO_OWNER_ID)throw new PlatformError(502,'Sessão do Studio inválida.');
  const devices=await store.table('transactions','?hash=eq.'+saved.request_hash+'&kind=eq.device&consumed=eq.false',{admin:true}),device=devices?.[0];
  if(!device||Date.parse(device.expires_at)<=Date.now()||device.sealed!==saved.device_sealed)throw new PlatformError(410,'Pedido do dispositivo expirado ou já utilizado.');
  const sealed=seal({...unseal(device.sealed,env.INTEGRATION_ENCRYPTION_KEY),...session},env.INTEGRATION_ENCRYPTION_KEY);
  const updated=await store.table('transactions','?hash=eq.'+saved.request_hash+'&kind=eq.device&consumed=eq.false&sealed=eq.'+encodeURIComponent(saved.device_sealed),{admin:true,method:'PATCH',headers:{Prefer:'return=representation'},body:{owner_id:env.STUDIO_OWNER_ID,sealed}});
  if(!updated?.length)throw new PlatformError(409,'Pedido do dispositivo já utilizado.');
}

export {expireCookie};
