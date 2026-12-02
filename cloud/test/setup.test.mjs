import test from 'node:test';
import assert from 'node:assert/strict';
import {createAPI} from '../api.mjs';
import {hash,random,challenge,unseal,seal} from '../security.mjs';

const origin='https://broker.example',requestId=random(),key='22'.repeat(32);
const env={PUBLIC_ORIGIN:origin,SETUP_BROKER_ORIGIN:origin,SUPABASE_URL:'https://brokerref.supabase.co',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_broker',SUPABASE_SERVICE_ROLE_KEY:'sb_secret_broker',SESSION_SECRET:'session-secret',INTEGRATION_ENCRYPTION_KEY:key,SUPABASE_OAUTH_CLIENT_ID:'supabase-client',SUPABASE_OAUTH_CLIENT_SECRET:'supabase-secret',VERCEL_OAUTH_CLIENT_ID:'vercel-client',VERCEL_OAUTH_CLIENT_SECRET:'vercel-secret',VERCEL_INTEGRATION_SLUG:'n2-studio',VERCEL_PROJECT_ID:'broker-vercel-project'};
const artifacts={vercel:{files:{'/index.html':Buffer.from('fixture')}},netlify:null};

class Store{
  constructor(){this.rows=[];this.calls=[];}
  async table(name,query='',options={}){
    assert.equal(name,'transactions');this.calls.push({query,options});
    const p=new URLSearchParams(query.replace(/^\?/,'')).entries();const filters=[...p].map(([k,v])=>[k,v.slice(3)]);
    const matches=r=>filters.every(([k,v])=>String(r[k])===decodeURIComponent(v));
    if(options.method==='POST'){this.rows.push({consumed:false,...options.body});return null;}
    const found=this.rows.filter(matches);
    if(options.method==='PATCH'){found.forEach(r=>Object.assign(r,options.body));return options.headers?.Prefer==='return=representation'?found:null;}
    if(options.method==='DELETE'){this.rows=this.rows.filter(r=>!matches(r));return null;}
    return found;
  }
  async rpc(name,{k}={}){
    if(name==='rate')return true;
    if(name==='claim_refresh')return true;
    if(name==='take_transaction'){const row=this.rows.find(r=>r.hash===k&&!r.consumed);if(!row)return[];row.consumed=true;return[row];}
    return [];
  }
}
const request=(path,{body,headers={},method=body?'POST':'GET'}={})=>new Request(origin+path,{method,headers:{...(body?{'Content-Type':'application/json'}:{}),...headers},body:body?JSON.stringify(body):undefined});
const fixture=({fetch=async()=>Response.json({projects:[]}),overrides={}}={})=>{const store=new Store(),api=createAPI({...env,...overrides},{store,fetch,artifacts});return{store,api};};
const responseCookie=r=>r.headers.get('set-cookie').split(';')[0];

test('setup fails closed until broker OAuth and deploy artifacts are configured',async()=>{
  const {api}=fixture({overrides:{SUPABASE_OAUTH_CLIENT_ID:''}});
  const r=await api(request('/api/setup/start',{body:{challenge:'a'.repeat(43)}}));assert.equal(r.status,503);
});

test('browser session is origin-bound and its signed cookie locates setup on every route',async()=>{
  const {api,store}=fixture();
  const started=await api(request('/api/setup/start',{body:{challenge:'a'.repeat(43)}}));assert.equal(started.status,200);
  const setup=await started.json();assert.equal(setup.request.length,43);assert.equal(store.rows[0].owner_id,undefined);assert.equal(store.rows[0].kind,'setup');
  const denied=await api(request('/api/setup/session',{body:{request:setup.request},headers:{Origin:'https://evil.example'}}));assert.equal(denied.status,403);
  const opened=await api(request('/api/setup/session',{body:{request:setup.request},headers:{Origin:origin}}));assert.equal(opened.status,200);
  const cookie=responseCookie(opened);assert.match(cookie,/^n2setup=/);
  const resources=await api(request('/api/setup/resources',{body:{},headers:{Origin:origin,Cookie:cookie}}));assert.equal(resources.status,200);assert.deepEqual(await resources.json(),{supabase:[],vercel:[]});
  const wrong=await api(request('/api/setup/resources',{body:{},headers:{Origin:origin,Cookie:'n2setup=forged'}}));assert.equal(wrong.status,401);
  const exposed=JSON.stringify(await opened.clone().json());assert(!exposed.includes('service_role'));assert(!exposed.includes('access_token'));
});

test('a broker project cannot be selected as the user deployment',async()=>{
  const providerFetch=async url=>{
    if(String(url).endsWith('/api/health'))return new Response('',{status:404});
    if(String(url).startsWith('https://api.supabase.com/v1/projects'))return Response.json([{id:'ownref',name:'Own database'}]);
    if(String(url).startsWith('https://api.vercel.com/v9/projects'))return Response.json({projects:[{id:'broker-vercel-project',name:'Broker',targets:{production:{alias:['studio.example']}}}]});
    if(String(url).startsWith('https://api.vercel.com/v2/teams'))return Response.json({teams:[]});
    throw new Error('Unexpected provider call '+url);
  };
  const {api,store}=fixture({fetch:providerFetch});
  const started=await(await api(request('/api/setup/start',{body:{challenge:'b'.repeat(43)}}))).json();
  const row=store.rows.find(r=>r.kind==='setup'),saved=unseal(row.sealed,key);saved.providers={supabase:{access_token:'supabase-grant'},vercel:{access_token:'vercel-grant'}};row.sealed=seal(saved,key);
  const opened=await api(request('/api/setup/session',{body:{request:started.request},headers:{Origin:origin}})),cookie=responseCookie(opened);
  const prepare=await api(request('/api/setup/prepare',{body:{selection:{provider:'vercel',ref:'ownref',project:'broker-vercel-project',origin:'https://studio.example',team:null},approve_preparation:true},headers:{Origin:origin,Cookie:cookie}}));
  assert.equal(prepare.status,403);assert.equal(store.calls.filter(c=>c.options.method==='PATCH').length,1);
});

test('foreign origins are rejected before probing and existing owner Studios before migrations',async()=>{
  for(const scenario of [
    {origin:'https://foreign.example',status:400,expectHealth:false},
    {origin:'https://owner.example',status:409,expectHealth:true},
  ]){
    const calls=[];
    const providerFetch=async url=>{
      const u=new URL(url);calls.push(u.href);
      if(u.hostname==='api.vercel.com'&&u.pathname==='/v9/projects')return Response.json({projects:[{id:'owner-project',name:'Owner project',targets:{production:{alias:['owner.example']}}}]});
      if(u.hostname==='api.vercel.com'&&u.pathname==='/v9/projects/owner-project/domains')return Response.json({domains:[{name:'owner.example',verified:true}]});
      if(u.origin==='https://owner.example'&&u.pathname==='/api/health')return Response.json({product:'n2-studio'});
      throw new Error(`Unexpected request before migration guard: ${u.href}`);
    };
    const {api,store}=fixture({fetch:providerFetch});
    const started=await(await api(request('/api/setup/start',{body:{challenge:'c'.repeat(43)}}))).json();
    const row=store.rows.find(r=>r.kind==='setup'),saved=unseal(row.sealed,key);
    saved.providers={supabase:{access_token:'supabase-grant'},vercel:{access_token:'vercel-grant'}};row.sealed=seal(saved,key);
    const opened=await api(request('/api/setup/session',{body:{request:started.request},headers:{Origin:origin}}));
    const response=await api(request('/api/setup/prepare',{body:{selection:{provider:'vercel',ref:'ownerref',project:'owner-project',origin:scenario.origin,team:null},approve_preparation:true},headers:{Origin:origin,Cookie:responseCookie(opened)}}));
    assert.equal(response.status,scenario.status,JSON.stringify({body:await response.clone().json(),calls}));
    assert.equal(calls.some(url=>url===scenario.origin+'/api/health'),scenario.expectHealth);
    assert.equal(calls.some(url=>url.includes('/database/query')),false);
    assert.equal(calls.some(url=>url.includes('/api-keys')),false);
  }
});

test('recovery verifies existing project, public key and owner fingerprint; preserves owner and skips setup mutations',async()=>{
  const verifier=random(),ownOrigin='https://owner.example',ownerId='44444444-4444-4444-8444-444444444444',deploymentId='owner-project';
  const calls=[],fingerprint=hash(ownerId);let healthFingerprint=fingerprint;
  const providerFetch=async(url,options={})=>{
    const u=new URL(url);calls.push({url:u.href,options});
    if(u.hostname==='api.supabase.com'&&u.pathname==='/v1/projects')return Response.json([{id:'ownerref',name:'Owner database'}]);
    if(u.hostname==='api.supabase.com'&&u.pathname==='/v1/projects/ownerref/api-keys')return Response.json([{type:'publishable',api_key:'sb_publishable_owner'},{type:'secret',api_key:'sb_secret_owner'}]);
    if(u.hostname==='api.vercel.com'&&u.pathname==='/v9/projects')return Response.json({projects:[{id:deploymentId,name:'Owner Studio',alias:['owner.example']}]});
    if(u.origin===ownOrigin&&u.pathname==='/api/health')return Response.json({product:'n2-studio',storage:'private',origin:ownOrigin,auth_url:'https://ownerref.supabase.co',publishable_key:'sb_publishable_owner',owner_fingerprint:healthFingerprint});
    if(u.origin==='https://ownerref.supabase.co'&&u.pathname==='/auth/v1/admin/users')return Response.json({users:[{id:'other-user',email:'other@studio.invalid'},{id:ownerId,email:'n2-owner@studio.invalid'}]});
    if(u.origin==='https://ownerref.supabase.co'&&u.pathname==='/auth/v1/admin/generate_link')return Response.json({hashed_token:'one-time-link',user:{id:ownerId}});
    if(u.origin==='https://ownerref.supabase.co'&&u.pathname==='/auth/v1/verify')return Response.json({access_token:'existing-owner-access',refresh_token:'existing-owner-refresh',expires_in:3600});
    if(u.origin==='https://ownerref.supabase.co'&&u.pathname==='/auth/v1/user')return Response.json({id:ownerId});
    if(u.origin===ownOrigin&&u.pathname==='/api/connection/verify'){assert.equal(options.headers.Authorization,'Bearer existing-owner-access');return Response.json({owner_fingerprint:fingerprint,catalog_readable:true});}
    throw new Error(`Unexpected request ${options.method||'GET'} ${u.href}`);
  };
  const {api,store}=fixture({fetch:providerFetch});
  const start=await api(request('/api/setup/start',{body:{challenge:challenge(verifier)}})),{request:requestId}=await start.json();
  const opened=await api(request('/api/setup/session',{body:{request:requestId},headers:{Origin:origin}})),cookie=responseCookie(opened);
  const row=store.rows.find(r=>r.kind==='setup'),saved=unseal(row.sealed,key);saved.providers={supabase:{access_token:'owner-supabase-grant',identity:{gotrue_id:'supabase-platform-owner'}},vercel:{access_token:'owner-vercel-grant'}};row.sealed=seal(saved,key);
  const selection={provider:'vercel',ref:'ownerref',project:deploymentId,origin:ownOrigin,team:null};
  const response=await api(request('/api/setup/recover',{body:{selection,approve_recovery:true},headers:{Origin:origin,Cookie:cookie}}));
  assert.equal(response.status,200,JSON.stringify(await response.clone().json()));assert.deepEqual(await response.json(),{state:'recovered'});
  assert.equal(calls.some(call=>{const u=new URL(call.url);return u.pathname.includes('/database/query')||u.pathname==='/v10/projects/owner-project/env'||u.pathname==='/v13/deployments';}),false);
  const committed=unseal(row.sealed,key);assert.equal(committed.plan,undefined);assert.equal(committed.publication,undefined);assert.equal(committed.providers,undefined);
  assert(!row.sealed.includes('owner-supabase-grant'));assert(!row.sealed.includes('owner-vercel-grant'));
  const wrongVerifier=await api(request('/api/setup/poll',{body:{request:requestId,verifier:random()}}));assert.equal(wrongVerifier.status,403);assert.equal(row.consumed,false);
  const poll=await api(request('/api/setup/poll',{body:{request:requestId,verifier}}));assert.equal(poll.status,200);
  assert.deepEqual(await poll.json(),{origin:ownOrigin,supabase_url:'https://ownerref.supabase.co',access_token:'existing-owner-access',refresh_token:'existing-owner-refresh',expires_in:3600,user:{id:ownerId}});
  assert.equal((await api(request('/api/setup/poll',{body:{request:requestId,verifier}}))).status,410);
  assert.equal(calls.filter(call=>call.url.includes('/auth/v1/admin/users')).length,1);
  assert.equal(calls.filter(call=>call.url.includes('/auth/v1/admin/generate_link')).length,1);

  healthFingerprint='0'.repeat(64);
  const second=await api(request('/api/setup/start',{body:{challenge:'d'.repeat(43)}})),secondSetup=await second.json(),secondRow=store.rows.find(r=>r.hash===hash(secondSetup.request)),secondState=unseal(secondRow.sealed,key);
  secondState.providers={supabase:{access_token:'owner-supabase-grant'},vercel:{access_token:'owner-vercel-grant'}};secondRow.sealed=seal(secondState,key);
  const secondOpen=await api(request('/api/setup/session',{body:{request:secondSetup.request},headers:{Origin:origin}}));
  const rejected=await api(request('/api/setup/recover',{body:{selection,approve_recovery:true},headers:{Origin:origin,Cookie:responseCookie(secondOpen)}}));
  assert.equal(rejected.status,409);assert.equal(calls.filter(call=>call.url.includes('/auth/v1/admin/generate_link')).length,1);
  assert.equal(unseal(secondRow.sealed,key).session,undefined);
});

test('recovery refuses a domain that is not verified on the authorized Vercel project before probing it',async()=>{
  const calls=[],providerFetch=async(url)=>{
    const u=new URL(url);calls.push(u.href);
    if(u.hostname==='api.vercel.com'&&u.pathname==='/v9/projects')return Response.json({projects:[{id:'owner-project',name:'Owner Studio',alias:['actual.example']}]});
    if(u.hostname==='api.vercel.com'&&u.pathname==='/v9/projects/owner-project/domains')return Response.json({domains:[{name:'actual.example',verified:true}]});
    throw new Error('Unexpected request '+u.href);
  };
  const {api,store}=fixture({fetch:providerFetch}),started=await api(request('/api/setup/start',{body:{challenge:'e'.repeat(43)}})),{request:requestId}=await started.json();
  const row=store.rows.find(r=>r.kind==='setup'),saved=unseal(row.sealed,key);saved.providers={supabase:{access_token:'owner-supabase-grant'},vercel:{access_token:'owner-vercel-grant'}};row.sealed=seal(saved,key);
  const opened=await api(request('/api/setup/session',{body:{request:requestId},headers:{Origin:origin}}));
  const response=await api(request('/api/setup/recover',{body:{selection:{provider:'vercel',ref:'ownerref',project:'owner-project',origin:'https://wrong.example',team:null},approve_recovery:true},headers:{Origin:origin,Cookie:responseCookie(opened)}}));
  assert.equal(response.status,400);assert.equal(calls.some(url=>url==='https://wrong.example/api/health'),false);
  assert.equal(unseal(row.sealed,key).session,undefined);
});

test('OAuth setup publishes to the owner resources and returns one native PKCE session',async()=>{
  const verifier=random(),pkce=challenge(verifier),ownOrigin='https://owner.example',ownerId='owner-user-id',deploymentId='owner-deployment';
  const calls=[];let publishedToOwner=false,supabaseOAuthChallenge;
  const providerFetch=async(url,options={})=>{
    const u=new URL(url);calls.push({url:u.href,options});
    if(u.hostname==='api.supabase.com'&&u.pathname==='/v1/oauth/token'){
      const form=new URLSearchParams(options.body);assert.equal(challenge(form.get('code_verifier')),supabaseOAuthChallenge);
      return Response.json({access_token:'supabase-grant',refresh_token:'supabase-grant-refresh'});
    }
    if(u.hostname==='api.supabase.com'&&u.pathname==='/v1/profile')return Response.json({gotrue_id:'supabase-owner'});
    if(u.hostname==='api.vercel.com'&&u.pathname==='/v2/oauth/access_token')return Response.json({access_token:'vercel-grant'});
    if(u.hostname==='api.supabase.com'&&u.pathname==='/v1/projects')return Response.json([{id:'ownerref',name:'Owner database',region:'sa-east-1'}]);
    if(u.hostname==='api.vercel.com'&&u.pathname==='/v9/projects')return Response.json({projects:[{id:'owner-project',name:'Owner project',alias:['owner.example']}]});
    if(u.hostname==='api.vercel.com'&&u.pathname==='/v2/teams')return Response.json({teams:[]});
    if(u.hostname==='api.supabase.com'&&u.pathname==='/v1/projects/ownerref/database/query')return Response.json([]);
    if(u.hostname==='api.supabase.com'&&u.pathname==='/v1/projects/ownerref/api-keys')return Response.json([{type:'publishable',api_key:'sb_publishable_owner'},{type:'secret',api_key:'sb_secret_owner'}]);
    if(u.origin===ownOrigin&&u.pathname==='/api/health')return publishedToOwner?Response.json({product:'n2-studio',storage:'private',origin:ownOrigin,auth_url:'https://ownerref.supabase.co'}):new Response('',{status:404});
    if(u.origin==='https://ownerref.supabase.co'&&u.pathname==='/auth/v1/admin/users'&&options.method==='POST'){
      const submitted=JSON.parse(options.body);assert.match(submitted.email,/^n2-[a-f0-9]{32}@studio\.invalid$/);
      return Response.json({id:ownerId,email:submitted.email});
    }
    if(u.hostname==='api.vercel.com'&&u.pathname==='/v10/projects/owner-project/env')return Response.json({created:true});
    if(u.hostname==='api.vercel.com'&&u.pathname==='/v13/deployments'){publishedToOwner=true;return Response.json({id:deploymentId});}
    if(u.hostname==='api.vercel.com'&&u.pathname===`/v13/deployments/${deploymentId}`)return Response.json({readyState:'READY',url:'owner.example'});
    if(u.origin==='https://ownerref.supabase.co'&&u.pathname==='/auth/v1/admin/generate_link')return Response.json({hashed_token:'owner-magic-hash',user:{id:ownerId}});
    if(u.origin==='https://ownerref.supabase.co'&&u.pathname==='/auth/v1/verify')return Response.json({access_token:'native-access',refresh_token:'native-refresh',expires_in:3600});
    if(u.origin==='https://ownerref.supabase.co'&&u.pathname==='/auth/v1/user')return Response.json({id:ownerId});
    throw new Error(`Unexpected provider request ${options.method||'GET'} ${u.href}`);
  };
  const {api,store}=fixture({fetch:providerFetch});
  const start=await api(request('/api/setup/start',{body:{challenge:pkce}}));assert.equal(start.status,200);
  const {request:requestId}=await start.json();
  const opened=await api(request('/api/setup/session',{body:{request:requestId},headers:{Origin:origin}}));assert.equal(opened.status,200);
  const sessionCookie=responseCookie(opened);

  for(const provider of ['supabase','vercel']){
    const begun=await api(request('/api/setup/oauth/start',{body:{provider},headers:{Origin:origin,Cookie:sessionCookie}}));assert.equal(begun.status,200);
    const authUrl=new URL((await begun.json()).url),state=authUrl.searchParams.get('state'),oauthCookie=responseCookie(begun);
    if(provider==='supabase'){
      assert.match(authUrl.searchParams.get('code_challenge'),/^[A-Za-z0-9_-]{43}$/);
      assert.equal(authUrl.searchParams.get('code_challenge_method'),'S256');
      supabaseOAuthChallenge=authUrl.searchParams.get('code_challenge');
    }
    const callback=await api(new Request(`${origin}/api/setup/oauth/${provider}/callback?state=${state}&code=${provider}-code`,{headers:{Cookie:`${sessionCookie}; ${oauthCookie}`}}));
    assert.equal(callback.status,302);assert.equal(new URL(callback.headers.get('location'),origin).searchParams.get('connected'),provider);
  }

  const resources=await api(request('/api/setup/resources',{body:{},headers:{Origin:origin,Cookie:sessionCookie}}));assert.equal(resources.status,200,JSON.stringify({response:await resources.clone().json(),calls:calls.map(call=>call.url)}));
  assert.deepEqual(await resources.json(),{supabase:[{ref:'ownerref',name:'Owner database',region:'sa-east-1'}],vercel:[{id:'owner-project',name:'Owner project',team_id:null,origin:ownOrigin}]});
  const selection={provider:'vercel',ref:'ownerref',project:'owner-project',origin:ownOrigin,team:null};
  const prepared=await api(request('/api/setup/prepare',{body:{selection,approve_preparation:true},headers:{Origin:origin,Cookie:sessionCookie}}));assert.equal(prepared.status,200,JSON.stringify(await prepared.clone().json()));
  assert.equal((await prepared.json()).state,'prepared');
  const published=await api(request('/api/setup/publish',{body:{approval:{deploy:true,project:'owner-project',name:'Owner project'}},headers:{Origin:origin,Cookie:sessionCookie}}));assert.equal(published.status,200);
  assert.deepEqual(await published.json(),{state:'submitted',project:'owner-project',deployment:deploymentId});

  const polled=await api(request('/api/setup/poll',{body:{request:requestId,verifier}}));assert.equal(polled.status,200);
  const serialized=JSON.stringify(await polled.clone().json());
  assert.deepEqual(await polled.json(),{origin:ownOrigin,supabase_url:'https://ownerref.supabase.co',access_token:'native-access',refresh_token:'native-refresh',expires_in:3600,user:{id:ownerId}});
  for(const secret of ['supabase-secret','vercel-secret','sb_secret_owner','supabase-grant','vercel-grant','n2setup=',sessionCookie.slice('n2setup='.length),requestId])assert.equal(serialized.includes(secret),false,`response leaked ${secret}`);
  const replay=await api(request('/api/setup/poll',{body:{request:requestId,verifier}}));assert.equal(replay.status,410);
  assert.equal(calls.filter(call=>new URL(call.url).pathname==='/auth/v1/user').length,1);
  assert.equal(store.rows.find(row=>row.kind==='setup').consumed,true);
});
