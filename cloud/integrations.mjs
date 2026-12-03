import {random,hash,seal,unseal} from './security.mjs';
import {PlatformError} from './providers.mjs';

// Platform tokens stay in the broker. Product Auth tokens never enter here.
export async function integrationToken(provider,owner,store,env,fetcher=fetch,now=Date.now()) {
  const query=`?owner_id=eq.${encodeURIComponent(owner)}&provider=eq.${provider}`;
  const load=async()=>{
    const rows=await store.table('integrations',query,{admin:true});
    if(!rows?.[0])throw new PlatformError(401,'Conecte sua própria conta '+provider+'.');
    return rows[0];
  };
  const row=await load(),saved=unseal(row.sealed,env.INTEGRATION_ENCRYPTION_KEY);
  if(!saved.access_token)throw new PlatformError(401,'Autorize a integração novamente.');
  const expires=saved.expires_at || (Number(saved.expires_in)>0?saved.obtained_at+Number(saved.expires_in)*1000:0);
  if(!expires||expires>now+60000)return saved.access_token;
  // Netlify and Vercel installation tokens do not promise a refresh grant.
  // SIWV is a distinct registration/endpoint, recorded at authorization time.
  const endpoint=provider==='supabase'?'https://api.supabase.com/v1/oauth/token':
    provider==='vercel'&&saved.token_mode==='signin'?'https://api.vercel.com/login/oauth/token':null;
  if(!endpoint||!saved.refresh_token)throw new PlatformError(401,'A autorização venceu. Reconecte '+provider+' no site oficial.');
  const key=hash('refresh:'+owner+':'+provider),lease=random();
  const claimed=await store.rpc('claim_refresh',{k:key,who:owner,lease},{admin:true});
  if(!claimed)throw new PlatformError(409,'A conta está renovando a sessão. Tente novamente em instantes.');
  try {
    // A concurrent reconnect must never be overwritten by a late refresh.
    if((await load()).sealed!==row.sealed)return integrationToken(provider,owner,store,env,fetcher,now);
    const prefix=provider.toUpperCase()+'_OAUTH',client=env[prefix+'_CLIENT_ID'],secret=env[prefix+'_CLIENT_SECRET'];
    if(!client||!secret)throw new PlatformError(503,'Registro de integração incompleto no servidor.');
    const body=new URLSearchParams({grant_type:'refresh_token',refresh_token:saved.refresh_token});
    const headers={'Content-Type':'application/x-www-form-urlencoded'};
    if(provider==='supabase')headers.Authorization='Basic '+Buffer.from(client+':'+secret).toString('base64');
    else {body.set('client_id',client);body.set('client_secret',secret);}
    const r=await fetcher(endpoint,{method:'POST',headers,body,redirect:'error',signal:AbortSignal.timeout(20000)});
    if(!r.ok)throw new PlatformError(r.status>=500?503:401,'Renovação recusada. Reconecte sua conta no provedor.');
    const tokens=await r.json();
    if(typeof tokens.access_token!=='string'||!(Number(tokens.expires_in)>0))throw new PlatformError(502,'Resposta de renovação incompleta.');
    const sealed=seal({...saved,...tokens,refresh_token:tokens.refresh_token||saved.refresh_token,obtained_at:now,expires_at:now+Number(tokens.expires_in)*1000},env.INTEGRATION_ENCRYPTION_KEY);
    const updated=await store.table('integrations',query+'&sealed=eq.'+encodeURIComponent(row.sealed),{admin:true,method:'PATCH',headers:{Prefer:'return=representation'},body:{sealed}});
    if(!updated?.length)throw new PlatformError(409,'A autorização mudou durante a renovação. Repita a operação.');
    return tokens.access_token;
  } finally {
    await store.table('transactions','?hash=eq.'+key+'&sealed=eq.'+lease,{admin:true,method:'DELETE'});
  }
}
