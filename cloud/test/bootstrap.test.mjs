import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareBootstrap,publishBootstrap,bootstrapSummary} from '../bootstrap.mjs';
import {integrationToken} from '../integrations.mjs';
import {seal,unseal} from '../security.mjs';
const env={INTEGRATION_ENCRYPTION_KEY:'11'.repeat(32),SUPABASE_OAUTH_CLIENT_ID:'fixture',SUPABASE_OAUTH_CLIENT_SECRET:'fixture-secret',VERCEL_OAUTH_CLIENT_ID:'fixture',VERCEL_OAUTH_CLIENT_SECRET:'fixture'};
function tokenStore(tokens){
  const row={sealed:seal(tokens,env.INTEGRATION_ENCRYPTION_KEY)},calls=[];let locked=false;
  return {row,calls,async rpc(){if(locked)return false;locked=true;return true;},async table(name,query,opts={}){
    calls.push({name,query,opts});if(name==='transactions'){locked=false;return null;}
    if(opts.method==='PATCH'){assert(query.includes(encodeURIComponent(row.sealed)));Object.assign(row,opts.body);return [row];}return [row];
  }};
}
test('management refresh rotates encrypted tokens, keeps scope and never uses product endpoint',async()=>{
  const store=tokenStore({access_token:'expired',refresh_token:'old-refresh',expires_at:1,scope:'projects'});
  let called=0;const fetcher=async(url,opts)=>{called++;assert.equal(url,'https://api.supabase.com/v1/oauth/token');assert.equal(opts.body.get('grant_type'),'refresh_token');assert.equal(opts.body.get('refresh_token'),'old-refresh');assert(opts.headers.Authorization.startsWith('Basic '));return Response.json({access_token:'new-access',refresh_token:'rotated',expires_in:3600});};
  assert.equal(await integrationToken('supabase','owner',store,env,fetcher),'new-access');
  assert.equal(await integrationToken('supabase','owner',store,env,fetcher),'new-access');assert.equal(called,1);
  assert(!store.row.sealed.includes('rotated'));const saved=unseal(store.row.sealed,env.INTEGRATION_ENCRYPTION_KEY);assert.equal(saved.refresh_token,'rotated');assert.equal(saved.scope,'projects');
});
test('refresh failures preserve old credentials, release lease and require reauthorization',async()=>{
  const store=tokenStore({access_token:'expired',refresh_token:'old',expires_at:1}),before=store.row.sealed;
  await assert.rejects(()=>integrationToken('supabase','owner',store,env,async()=>new Response('',{status:400})),/Reconecte/);
  assert.equal(store.row.sealed,before);assert.equal(store.calls.at(-1).name,'transactions');
});
test('concurrent refresh worker does not reuse rotating refresh token',async()=>{
  const store=tokenStore({access_token:'expired',refresh_token:'old',expires_at:1});let release;
  const pending=integrationToken('supabase','owner',store,env,async()=>{await new Promise(r=>release=r);return Response.json({access_token:'new',expires_in:3600});});
  while(!release)await new Promise(r=>setImmediate(r));
  await assert.rejects(()=>integrationToken('supabase','owner',store,env,()=>{throw Error('must not send');}),/renovando/);release();await pending;
});
test('Vercel installation and Sign in tokens use their respective contracts',async()=>{
  const legacy=tokenStore({access_token:'integration-token'});assert.equal(await integrationToken('vercel','owner',legacy,env),'integration-token');
  await assert.rejects(()=>integrationToken('vercel','owner',tokenStore({access_token:'old',expires_at:1}),env),/Reconecte/);
  const signin=tokenStore({access_token:'old',refresh_token:'single-use',token_mode:'signin',expires_at:1});
  assert.equal(await integrationToken('vercel','owner',signin,env,async(url,opts)=>{assert.equal(url,'https://api.vercel.com/login/oauth/token');assert.equal(opts.body.get('client_id'),'fixture');return Response.json({access_token:'new',expires_in:3600,refresh_token:'new-refresh'});}),'new');
});
function setup(provider='netlify'){
  const values=new Map(),calls=[];
  const journal={get:async k=>values.get(k),set:async(k,v)=>values.set(k,v)};
  const selection={provider,ref:'fixture-ref',project:'mine',origin:'https://mine.example',...(provider==='netlify'?{account:'my-account'}:{team:'my-team'})};
  const legacyKey=role=>`eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({role})).toString('base64url')}.fixture-signature`;
  const supabase={projects:async()=>[{id:'fixture-ref'}],migrate:async()=>calls.push('migrate'),keys:async()=>[{name:'anon',api_key:legacyKey('anon')},{name:'service_role',api_key:legacyKey('service_role')}]};
  const host={projects:async()=>provider==='netlify'?[{id:'mine',account_slug:'my-account',ssl_url:selection.origin}]:{projects:[{id:'mine',targets:{production:{alias:['mine.example']}}}]},environment:async()=>calls.push('environment'),deployBundle:async()=>{calls.push('deploy');return {id:'deployment'};},deploy:async()=>{calls.push('deploy');return {id:'deployment'};}};
  return {selection,supabase,host,journal,calls,migrations:[{version:1,sql:'fixture migration'}],approved:true};
}
test('both bootstrap providers prepare private server configuration without publishing',async()=>{
  for(const p of ['netlify','vercel']){const options=setup(p),plan=await prepareBootstrap(options);assert.deepEqual(options.calls,['migrate']);assert.equal(plan.values.HOST_PROVIDER,p);assert.equal(plan.values.INTEGRATION_ENCRYPTION_KEY.length,64);const summary=JSON.stringify(bootstrapSummary(plan));assert(!summary.includes('fixture-private'));assert(!summary.includes(plan.values.SESSION_SECRET));assert.equal(plan.connected,false);}
});
test('bootstrap selects opaque publishable and secret keys by both type and prefix',async()=>{
  const options=setup();options.supabase.keys=async()=>[
    {type:'publishable',name:'default',api_key:'sb_publishable_public_fixture'},
    {type:'secret',name:'default',api_key:'sb_secret_private_fixture'},
  ];
  const plan=await prepareBootstrap(options);
  assert.equal(plan.values.SUPABASE_PUBLISHABLE_KEY,'sb_publishable_public_fixture');
  assert.equal(plan.values.SUPABASE_SERVICE_ROLE_KEY,'sb_secret_private_fixture');
});
test('bootstrap rejects mismatched opaque key type/prefix and invalid legacy pairs',async()=>{
  const options=setup();options.supabase.keys=async()=>[
    {type:'secret',name:'wrong',api_key:'sb_publishable_public_fixture'},
    {type:'publishable',name:'wrong',api_key:'sb_secret_private_fixture'},
    {name:'anon',api_key:'not-a-jwt'},
    {name:'service_role',api_key:'eyJhbGciOiJIUzI1NiJ9.'+Buffer.from('{"role":"anon"}').toString('base64url')+'.fixture-signature'},
  ];
  await assert.rejects(()=>prepareBootstrap(options),/Chaves do projeto indisponíveis/);
});
test('bootstrap validates approval, ownership and origin before migration or secret retrieval',async()=>{
  for(const change of [{approved:false},{selection:{...setup().selection,project:'other'}},{selection:{...setup().selection,origin:'https://unrelated.example'}},{selection:{...setup().selection,account:'other-account'}}]){const options={...setup(),...change};await assert.rejects(()=>prepareBootstrap(options));assert.deepEqual(options.calls,[]);}
});
test('publication is gated before environment changes; retries preserve deployment and secrets',async()=>{
  for(const provider of ['netlify','vercel']){
    const options=setup(provider),plan=await prepareBootstrap(options),artifacts={files:{'/index.html':Buffer.from('fixture')},functions:{studio:Buffer.from('fixture zip')}};
    const input={plan,host:options.host,artifacts,journal:options.journal};
    await assert.rejects(()=>publishBootstrap({...input,approval:{}}));assert.deepEqual(options.calls,['migrate']);
    const approval=provider==='netlify'?{word:'PUBLICAR',site:'mine'}:{deploy:true,project:'mine'};
    const first=await publishBootstrap({...input,approval}),again=await publishBootstrap({...input,approval});assert.deepEqual(first,again);assert.deepEqual(options.calls,['migrate','environment','deploy']);assert.equal(first.upload_playback_tested,false);
    await assert.rejects(()=>publishBootstrap({...input,approval,artifacts:{...artifacts,files:{'/index.html':Buffer.from('changed')}}}),/mudaram/);
  }
});

test('new Vercel project accepts only its verified assigned domain before any migration',async()=>{
  let migrated=0;
  const journal={get:async()=>null,set:async()=>{}};
  const supabase={projects:async()=>[{id:'myproject'}],migrate:async()=>{migrated++;},keys:async()=>[{type:'publishable',api_key:'sb_publishable_local'},{type:'secret',api_key:'sb_secret_local'}]};
  const host={projects:async()=>({projects:[{id:'myhost'}]}),domains:async id=>{assert.equal(id,'myhost');return {domains:[{name:'own.vercel.app',verified:true}]};}};
  const selection={provider:'vercel',ref:'myproject',project:'myhost',origin:'https://own.vercel.app'};
  const result=await prepareBootstrap({selection,supabase,host,journal,migrations:[],approved:true});
  assert.equal(result.selection.origin,selection.origin);
  await assert.rejects(()=>prepareBootstrap({selection:{...selection,origin:'https://foreign.vercel.app'},supabase,host,journal,migrations:[],approved:true}),/endereço/);
  const unverified={...host,domains:async()=>({domains:[{name:'own.vercel.app',verified:false}]})};
  await assert.rejects(()=>prepareBootstrap({selection,supabase,host:unverified,journal,migrations:[],approved:true}),/endereço/);
  assert.equal(migrated,0);
});
