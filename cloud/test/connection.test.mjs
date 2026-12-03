import test from 'node:test';
import assert from 'node:assert/strict';
import {createAPI} from '../api.mjs';
import {hash,challenge,seal,unseal,random} from '../security.mjs';

const owner='44444444-4444-4444-8444-444444444444',requestId=random();
const deviceVerifier='v'.repeat(43);
const env={PUBLIC_ORIGIN:'https://studio.example',SUPABASE_URL:'https://projectref.supabase.co',SUPABASE_PUBLISHABLE_KEY:'public-key',SUPABASE_SERVICE_ROLE_KEY:'sb_secret_server_only',SUPABASE_OAUTH_CLIENT_ID:'client-id',SUPABASE_OAUTH_CLIENT_SECRET:'client-secret',STUDIO_OWNER_ID:owner,INTEGRATION_ENCRYPTION_KEY:'11'.repeat(32)};

class Store {
  constructor(){this.rows=[];this.adminCalls=[];this.dataCalls=[];}
  async table(name,query='',options={}){
    if(name!=='transactions'){this.dataCalls.push({name,query,options});return [];}
    const params=new URLSearchParams(query.slice(1));
    const matches=row=>[...params].every(([key,value])=>!value.startsWith('eq.')||String(row[key])===decodeURIComponent(value.slice(3)))&&[...params].every(([key,value])=>!value.startsWith('neq.')||String(row[key])!==value.slice(4));
    if(options.method==='POST'){this.rows.push({...options.body});return null;}
    const rows=this.rows.filter(matches);
    if(options.method==='PATCH'){rows.forEach(row=>Object.assign(row,options.body));return options.headers?.Prefer==='return=representation'?rows: null;}
    return rows;
  }
  async rpc(name,{k}={}){
    if(name==='rate')return true;
    const row=this.rows.find(row=>row.hash===k&&!row.consumed);
    if(!row)return [];
    row.consumed=true;return [row];
  }
  async raw(path,options={}){
    this.adminCalls.push(path);
    if(path==='/auth/v1/admin/users/'+owner)return {id:owner,email:'owner@example.test'};
    if(path==='/auth/v1/admin/generate_link')return {hashed_token:'opaque-one-time-token',user:{id:owner}};
    if(path==='/auth/v1/verify')return {access_token:'session-access',refresh_token:'session-refresh'};
    throw new Error('Unexpected Auth request '+path);
  }
  async user(token){assert.equal(token,'session-access');return {id:owner};}
}
const request=(path,{body,token,headers={}}={})=>new Request(env.PUBLIC_ORIGIN+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...headers},body:body?JSON.stringify(body):undefined});
const fixture=()=>{const store=new Store(),api=createAPI(env,{store,fetch:providerFetch()});return {store,api};};
function providerFetch({key=env.SUPABASE_SERVICE_ROLE_KEY,ref='projectref',status=200}={}){
  return async(url,options)=>{
    if(url==='https://api.supabase.com/v1/oauth/token'){
      assert.equal(options.redirect,'error');assert(options.signal);assert(options.body instanceof URLSearchParams);assert.equal(options.body.get('code_verifier')?.length,43);
      return Response.json({access_token:'management-token'});
    }
    assert.equal(url,'https://api.supabase.com/v1/projects/'+ref+'/api-keys?reveal=true');
    assert.equal(options.headers.Authorization,'Bearer management-token');assert.equal(options.redirect,'error');assert(options.signal);
    return Response.json([{type:'secret',name:'anything',api_key:key}],{status});
  };
}
async function start(api,store){
  const requestHash=hash(requestId);store.rows.push({hash:requestHash,kind:'device',sealed:seal({challenge:challenge(deviceVerifier)},env.INTEGRATION_ENCRYPTION_KEY),expires_at:new Date(Date.now()+600000).toISOString(),consumed:false});
  const response=await api(request('/api/installation/start',{body:{request:requestId},headers:{Origin:env.PUBLIC_ORIGIN}}));
  assert.equal(response.status,200);const {url}=await response.json(),state=new URL(url).searchParams.get('state');
  return {state,cookie:'n2install='+state};
}

test('health reports platform mode and fail-closed readiness',async()=>{
  const {api}=fixture(),health=await(await api(request('/api/health'))).json();
  assert.equal(health.connection_mode,'platform');assert.equal(health.installation_ready,true);assert(!JSON.stringify(health).includes(env.SUPABASE_SERVICE_ROLE_KEY));
  assert.equal(health.owner_fingerprint,hash(owner));assert(!JSON.stringify(health).includes(owner));
  const noOwner=createAPI({...env,STUDIO_OWNER_ID:''},{store:new Store()});assert.equal((await(await noOwner(request('/api/health'))).json()).installation_ready,false);
  assert.equal((await(await noOwner(request('/api/health'))).json()).owner_fingerprint,null);
});

test('recovery identity check reads only the authenticated owner catalog and returns its fingerprint',async()=>{
  const {api,store}=fixture(),response=await api(request('/api/connection/verify',{token:'session-access'}));
  assert.equal(response.status,200);assert.deepEqual(await response.json(),{owner_fingerprint:hash(owner),catalog_readable:true});
  assert.deepEqual(store.dataCalls.map(({name,query,options})=>({name,query,token:options.token,method:options.method})),[
    {name:'snapshots',query:`?select=id&owner_id=eq.${owner}&limit=1`,token:'session-access',method:undefined},
    {name:'recordings',query:`?select=id&owner_id=eq.${owner}&limit=1`,token:'session-access',method:undefined},
  ]);
});

test('installation OAuth proves exact project secret, mints only fixed owner session, and remains PKCE gated',async()=>{
  const {api,store}=fixture(),{state,cookie}=await start(api,store);
  const redirect=await api(request('/api/installation/callback?state='+state+'&code=fixture-code',{headers:{Cookie:cookie}}));
  assert.equal(redirect.status,302);assert.equal(redirect.headers.get('location'),'/connect?connected=1');
  const device=store.rows.find(row=>row.kind==='device');assert.equal(device.owner_id,owner);
  const saved=unseal(device.sealed,env.INTEGRATION_ENCRYPTION_KEY);assert.equal(saved.access_token,'session-access');assert.equal(saved.refresh_token,'session-refresh');
  assert(store.adminCalls.includes('/auth/v1/admin/users/'+owner));assert(store.adminCalls.includes('/auth/v1/admin/generate_link'));
  assert(!redirect.headers.get('location').includes('token'));assert(!redirect.headers.get('location').includes('code='));
  const poll=await api(request('/api/device/poll',{body:{request:requestId,verifier:'x'.repeat(43)}}));assert.equal(poll.status,403);
  const completed=await api(request('/api/device/poll',{body:{request:requestId,verifier:deviceVerifier}}));assert.equal(completed.status,200);assert.deepEqual(await completed.json(),{access_token:'session-access',refresh_token:'session-refresh'});
  const replay=await api(request('/api/device/poll',{body:{request:requestId,verifier:deviceVerifier}}));assert.equal(replay.status,410);
});

test('wrong project secret or owner config cannot create a session',async()=>{
  const store=new Store(),api=createAPI(env,{store,fetch:providerFetch({key:'foreign-secret'})}),{state,cookie}=await start(api,store);
  const response=await api(request('/api/installation/callback?state='+state+'&code=fixture-code',{headers:{Cookie:cookie}}));
  assert.equal(response.headers.get('location'),'/connect?error=connection');assert.equal(store.adminCalls.length,0);
  const unavailable=createAPI({...env,STUDIO_OWNER_ID:''},{store:new Store()});
  assert.equal((await unavailable(request('/api/installation/start',{body:{request:requestId},headers:{Origin:env.PUBLIC_ORIGIN}}))).status,503);
});

test('OAuth state, device expiry, origin, replay and PKCE gates reject requests',async()=>{
  const {api,store}=fixture();
  assert.equal((await api(request('/api/installation/start',{body:{request:requestId},headers:{Origin:'https://evil.example'}}))).status,403);
  const {state,cookie}=await start(api,store);
  assert.equal((await api(request('/api/installation/callback?state='+state+'&code=code',{headers:{Cookie:'n2install=wrong'}}))).headers.get('location'),'/connect?error=connection');
  const device=store.rows.find(row=>row.kind==='device');device.expires_at=new Date(0).toISOString();
  assert.equal((await api(request('/api/installation/callback?state='+state+'&code=code',{headers:{Cookie:cookie}}))).headers.get('location'),'/connect?error=connection');
});

test('callback replay cannot replace an already issued device session',async()=>{
  const {api,store}=fixture(),{state,cookie}=await start(api,store),path='/api/installation/callback?state='+state+'&code=fixture-code';
  assert.equal((await api(request(path,{headers:{Cookie:cookie}}))).headers.get('location'),'/connect?connected=1');
  const original=store.rows.find(row=>row.kind==='device').sealed;
  assert.equal((await api(request(path,{headers:{Cookie:cookie}}))).headers.get('location'),'/connect?error=connection');
  assert.equal(store.rows.find(row=>row.kind==='device').sealed,original);
});
