import {random,hash,challenge,seal,unseal,equal} from './security.mjs';
import {PlatformError} from './providers.mjs';
const definitions={
  supabase:{auth:'https://api.supabase.com/v1/oauth/authorize',token:'https://api.supabase.com/v1/oauth/token',prefix:'SUPABASE_OAUTH'},
  vercel:{token:'https://api.vercel.com/v2/oauth/access_token',prefix:'VERCEL_OAUTH'},
  netlify:{auth:'https://app.netlify.com/authorize',prefix:'NETLIFY_OAUTH'}
};
export async function beginOAuth(provider,owner,store,env){
  const d=definitions[provider];if(!d)throw new PlatformError(400,'Provedor inválido.');
  const client=env[d.prefix+'_CLIENT_ID'];
  if(!client||(provider!=='netlify'&&!env[d.prefix+'_CLIENT_SECRET'])||(provider==='vercel'&&env.VERCEL_OAUTH_MODE!=='signin'&&!env.VERCEL_INTEGRATION_SLUG))throw new PlatformError(503,'Integração ainda não registrada. Conclua o cadastro no site oficial; nenhuma conta foi conectada.');
  const state=random(),verifier=random();const signin=provider==='vercel'&&env.VERCEL_OAUTH_MODE==='signin';const redirect=env.PUBLIC_ORIGIN+'/api/oauth/'+provider+'/callback';
  await store.table('transactions','',{admin:true,method:'POST',body:{hash:hash(state),owner_id:owner,kind:'oauth:'+provider,sealed:seal({verifier,redirect,token_mode:signin?'signin':'integration'},env.INTEGRATION_ENCRYPTION_KEY),expires_at:new Date(Date.now()+600000).toISOString()}});
  const u=new URL(signin?'https://vercel.com/oauth/authorize':provider==='vercel'?`https://vercel.com/integrations/${env.VERCEL_INTEGRATION_SLUG}/new`:d.auth);
  u.searchParams.set('state',state);
  if(provider!=='vercel'||signin){u.searchParams.set('client_id',client);u.searchParams.set('redirect_uri',redirect);u.searchParams.set('response_type',provider==='netlify'?'token':'code');}
  if(provider==='supabase'||signin){u.searchParams.set('code_challenge',challenge(verifier));u.searchParams.set('code_challenge_method','S256');}
  return {url:u.href,state};
}
export async function finishOAuth(provider,{state,code,access_token},cookie,store,env,fetcher=fetch){
  if(!state||!equal(cookie,state))throw new PlatformError(403,'Autorização sem sessão correspondente. Reinicie a conexão.');
  const rows=await store.rpc('take_transaction',{k:hash(state)},{admin:true});const tx=rows?.[0];
  if(!tx||tx.kind!=='oauth:'+provider)throw new PlatformError(403,'Autorização expirada ou já utilizada.');
  const d=definitions[provider],saved=unseal(tx.sealed,env.INTEGRATION_ENCRYPTION_KEY);let tokens;
  if(provider==='netlify'){
    if(!access_token)throw new PlatformError(400,'Autorização Netlify incompleta.');
    const r=await fetcher('https://api.netlify.com/api/v1/user',{headers:{Authorization:'Bearer '+access_token},redirect:'error'});
    if(!r.ok)throw new PlatformError(401,'Autorização Netlify recusada.');tokens={access_token};
  }else{
    const body=new URLSearchParams({grant_type:'authorization_code',code:code||'',redirect_uri:saved.redirect});
    const headers={'Content-Type':'application/x-www-form-urlencoded'};
    if(provider==='supabase'){body.set('code_verifier',saved.verifier);headers.Authorization='Basic '+Buffer.from(env[d.prefix+'_CLIENT_ID']+':'+env[d.prefix+'_CLIENT_SECRET']).toString('base64');}
    else{body.set('client_id',env[d.prefix+'_CLIENT_ID']);body.set('client_secret',env[d.prefix+'_CLIENT_SECRET']);}
    if(provider==='vercel'&&saved.token_mode==='signin')body.set('code_verifier',saved.verifier);
    const r=await fetcher(provider==='vercel'&&saved.token_mode==='signin'?'https://api.vercel.com/login/oauth/token':d.token,{method:'POST',headers,body,redirect:'error'});
    if(!r.ok)throw new PlatformError(401,'Código recusado pelo provedor. Reinicie a autorização.');tokens=await r.json();
  }
  if(typeof tokens.access_token!=='string'||!tokens.access_token)throw new PlatformError(502,'Resposta de autorização incompleta.');
  await store.table('integrations','?on_conflict=owner_id,provider',{admin:true,method:'POST',headers:{Prefer:'resolution=merge-duplicates'},body:{owner_id:tx.owner_id,provider,sealed:seal({...tokens,token_mode:saved.token_mode||'integration',obtained_at:Date.now(),...(Number(tokens.expires_in)>0?{expires_at:Date.now()+Number(tokens.expires_in)*1000}:{})},env.INTEGRATION_ENCRYPTION_KEY)}});
  return {authorized:true,provisioned:false};
}
