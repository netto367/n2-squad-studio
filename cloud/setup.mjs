import {createHmac} from 'node:crypto';
import {hash,random,challenge,equal,seal,unseal,httpsOrigin} from './security.mjs';
import {PlatformError,SupabasePlatform,VercelPlatform} from './providers.mjs';
import {prepareBootstrap,bootstrapSummary,publishBootstrap,verifyHostSelection,selectProjectKeys} from './bootstrap.mjs';
import {migration001,migration002} from './migration.mjs';

const headers={'Cache-Control':'no-store','Content-Type':'application/json; charset=utf-8','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY'};
const cookieValue=(request,name)=>{for(const value of (request.headers.get('cookie')||'').split(';')){const i=value.indexOf('=');if(value.slice(0,i).trim()===name)return value.slice(i+1).trim();}return '';};
const json=(value,status=200,extra={})=>new Response(JSON.stringify(value),{status,headers:{...headers,...extra}});

function ready(env,artifacts){
  let origin,project;
  try{origin=httpsOrigin(env.SETUP_BROKER_ORIGIN||env.PUBLIC_ORIGIN);project=new URL(env.SUPABASE_URL).hostname.split('.')[0];}catch{throw new PlatformError(503,'O instalador ainda não está configurado.');}
  if(!env.SESSION_SECRET||!/^[0-9a-f]{64}$/i.test(env.INTEGRATION_ENCRYPTION_KEY||'')||!env.SUPABASE_OAUTH_CLIENT_ID||!env.SUPABASE_OAUTH_CLIENT_SECRET||!env.VERCEL_OAUTH_CLIENT_ID||!env.VERCEL_OAUTH_CLIENT_SECRET||!env.VERCEL_INTEGRATION_SLUG||!artifacts?.vercel?.files||!Object.keys(artifacts.vercel.files).length)throw new PlatformError(503,'O instalador ainda não está configurado.');
  return {origin,project};
}
const body=async request=>{if(Number(request.headers.get('content-length')||0)>1048576)throw new PlatformError(413,'Pedido muito grande.');const text=await request.text();if(text.length>1048576)throw new PlatformError(413,'Pedido muito grande.');try{return JSON.parse(text||'{}');}catch{throw new PlatformError(400,'Pedido inválido.');}};
const cookie=(name,value,age)=>`${name}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/api/setup; Max-Age=${age}`;
const clearCookie=name=>`${name}=; HttpOnly; Secure; SameSite=Lax; Path=/api/setup; Max-Age=0`;

export function createSetupAPI(env,{store,fetch:fetcher=fetch,artifacts}={}){
  const projectFetch=(url,options={})=>fetcher(url,{...options,redirect:'error',signal:AbortSignal.timeout(20000)});
  const current=async request=>{
    const {origin}=ready(env,artifacts),b=await body(request),browser=cookieValue(request,'n2setup'),[requestId,mac]=browser.split('.');
    if(request.headers.get('origin')!==origin)throw new PlatformError(403,'Origem recusada.');
    if(!/^[A-Za-z0-9_-]{43}$/.test(requestId||'')||!equal(mac||'',createHmac('sha256',env.SESSION_SECRET).update('setup:'+hash(requestId)).digest('base64url')))throw new PlatformError(401,'Reabra o instalador no Studio.');
    const rows=await store.table('transactions','?hash=eq.'+hash(requestId)+'&kind=eq.setup&consumed=eq.false',{admin:true}),row=rows?.[0];
    if(!row||Date.parse(row.expires_at)<=Date.now())throw new PlatformError(410,'Esta configuração expirou.');
    const saved=unseal(row.sealed,env.INTEGRATION_ENCRYPTION_KEY);
    if(!saved.browser_hash||!equal(hash(browser),saved.browser_hash))throw new PlatformError(401,'Reabra o instalador no Studio.');
    return {row,saved,origin,b};
  };
  const save=async(row,saved)=>{
    const updated=await store.table('transactions','?hash=eq.'+row.hash+'&kind=eq.setup&consumed=eq.false&sealed=eq.'+encodeURIComponent(row.sealed),{admin:true,method:'PATCH',headers:{Prefer:'return=representation'},body:{sealed:seal(saved,env.INTEGRATION_ENCRYPTION_KEY)}});
    if(!updated?.length)throw new PlatformError(409,'Esta etapa foi atualizada em outra sessão. Recarregue o instalador.');
    row.sealed=updated[0].sealed;return row;
  };
  const lock=async(requestId,run)=>{
    const k=hash('setup-lock:'+requestId),lease=random();
    if(!await store.rpc('claim_refresh',{k,who:null,lease},{admin:true}))throw new PlatformError(409,'Outra etapa da configuração está em andamento.');
    const heartbeat=setInterval(()=>store.table('transactions','?hash=eq.'+k+'&kind=eq.integration-refresh&sealed=eq.'+encodeURIComponent(lease),{admin:true,method:'PATCH',body:{expires_at:new Date(Date.now()+60000).toISOString()}}).catch(()=>{}),20000);
    heartbeat.unref?.();
    try{return await run();}finally{clearInterval(heartbeat);await store.table('transactions','?hash=eq.'+k+'&kind=eq.integration-refresh&sealed=eq.'+encodeURIComponent(lease),{admin:true,method:'DELETE'});}
  };
  const providerCredentials=provider=>{
    if(provider==='supabase')return {client:env.SUPABASE_OAUTH_CLIENT_ID,secret:env.SUPABASE_OAUTH_CLIENT_SECRET,auth:'https://api.supabase.com/v1/oauth/authorize',token:'https://api.supabase.com/v1/oauth/token'};
    if(provider==='vercel')return {client:env.VERCEL_OAUTH_CLIENT_ID,secret:env.VERCEL_OAUTH_CLIENT_SECRET,auth:`https://vercel.com/integrations/${env.VERCEL_INTEGRATION_SLUG}/new`,token:'https://api.vercel.com/v2/oauth/access_token'};
    throw new PlatformError(400,'Provedor indisponível.');
  };
  const platformFor=(provider,saved,team)=>{
    const tokens=saved.providers?.[provider];if(!tokens?.access_token)throw new PlatformError(401,'Conecte suas contas primeiro.');
    return provider==='supabase'?new SupabasePlatform(tokens.access_token,projectFetch):new VercelPlatform(tokens.access_token,team,projectFetch);
  };
  const connectURL=(path,extra={})=>new Response(null,{status:302,headers:{...headers,Location:path,...extra}});

  return async function handle(request,path){
    if(!path.startsWith('/api/setup/'))return null;
    try{
      const {origin}=ready(env,artifacts),method=request.method;
      if(path==='/api/setup/start'&&method==='POST'){
        const b=await body(request);if(typeof b.challenge!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(b.challenge))throw new PlatformError(400,'Desafio PKCE inválido.');
        if(!await store.rpc('rate',{k:'setup:'+hash(b.challenge),lim:4,seconds:600},{admin:true}))throw new PlatformError(429,'Tente novamente mais tarde.');
        const requestId=random(),expiry=new Date(Date.now()+1800000).toISOString(),setupHash=hash(requestId);
        await store.table('transactions','',{admin:true,method:'POST',body:{hash:setupHash,kind:'setup',sealed:seal({request_hash:setupHash,challenge:b.challenge,providers:{},created_at:Date.now()},env.INTEGRATION_ENCRYPTION_KEY),expires_at:expiry}});
        return json({request:requestId,setup_url:origin+'/setup#request='+requestId},200);
      }
      if(path==='/api/setup/session'&&method==='POST'){
        const b=await body(request);if(request.headers.get('origin')!==origin||typeof b.request!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(b.request))throw new PlatformError(403,'Sessão do instalador inválida.');
        const setupHash=hash(b.request),rows=await store.table('transactions','?hash=eq.'+setupHash+'&kind=eq.setup&consumed=eq.false',{admin:true}),row=rows?.[0];
        if(!row||Date.parse(row.expires_at)<=Date.now())throw new PlatformError(410,'Esta configuração expirou.');
        const saved=unseal(row.sealed,env.INTEGRATION_ENCRYPTION_KEY),browser=b.request+'.'+createHmac('sha256',env.SESSION_SECRET).update('setup:'+setupHash).digest('base64url');
        if(!equal(saved.request_hash,setupHash))throw new PlatformError(403,'Pedido do instalador inválido.');
        if(saved.browser_hash&&!equal(saved.browser_hash,hash(browser)))throw new PlatformError(409,'Este pedido já está aberto em outra sessão.');
        if(!saved.browser_hash){saved.browser_hash=hash(browser);const bound=await store.table('transactions','?hash=eq.'+setupHash+'&kind=eq.setup&consumed=eq.false&sealed=eq.'+encodeURIComponent(row.sealed),{admin:true,method:'PATCH',headers:{Prefer:'return=representation'},body:{sealed:seal(saved,env.INTEGRATION_ENCRYPTION_KEY)}});if(!bound?.length)throw new PlatformError(409,'Este pedido já foi aberto em outra sessão.');}
        return json({providers:{supabase:true,vercel:true,netlify:false},authorized:Object.keys(saved.providers||{}),expires_at:row.expires_at},200,{'Set-Cookie':cookie('n2setup',browser,1800)});
      }
      const oauth=/^\/api\/setup\/oauth\/(start|supabase\/callback|vercel\/callback)$/.exec(path);
      if(oauth&&oauth[1]==='start'&&method==='POST'){
        const {row,saved,b}=await current(request);const p=b.provider,credentials=providerCredentials(p),state=random(),verifier=p==='supabase'?random():'';
        const redirect=origin+'/api/setup/oauth/'+p+'/callback';
        await store.table('transactions','',{admin:true,method:'POST',body:{hash:hash(state),kind:'setup-oauth:'+p,sealed:seal({setup_hash:row.hash,provider:p,verifier,redirect},env.INTEGRATION_ENCRYPTION_KEY),expires_at:new Date(Date.now()+600000).toISOString()}});
        const url=new URL(credentials.auth);url.searchParams.set('state',state);
        if(p==='supabase')for(const [key,value]of Object.entries({client_id:credentials.client,redirect_uri:redirect,response_type:'code',code_challenge:challenge(verifier),code_challenge_method:'S256'}))url.searchParams.set(key,value);
        return json({url:url.href},200,{'Set-Cookie':cookie('n2setupoauth',state,600)});
      }
      if(oauth&&oauth[1].endsWith('/callback')&&method==='GET'){
        const provider=oauth[1].split('/')[0],state=new URL(request.url).searchParams.get('state'),code=new URL(request.url).searchParams.get('code'),savedCookie=cookieValue(request,'n2setupoauth');
        if(!state||!equal(state,savedCookie))throw new PlatformError(403,'Autorização inválida.');
        const txs=await store.rpc('take_transaction',{k:hash(state)},{admin:true}),tx=txs?.[0];if(!tx||tx.kind!=='setup-oauth:'+provider)throw new PlatformError(410,'Autorização expirada.');
        const auth=unseal(tx.sealed,env.INTEGRATION_ENCRYPTION_KEY),rootRows=await store.table('transactions','?hash=eq.'+auth.setup_hash+'&kind=eq.setup&consumed=eq.false',{admin:true}),root=rootRows?.[0];
        if(!root||Date.parse(root.expires_at)<=Date.now())throw new PlatformError(410,'Esta configuração expirou.');
        const sessionCookie=cookieValue(request,'n2setup'),rootSaved=unseal(root.sealed,env.INTEGRATION_ENCRYPTION_KEY);
        if(!equal(hash(sessionCookie),rootSaved.browser_hash))throw new PlatformError(401,'Sessão do instalador expirada.');
        const cred=providerCredentials(provider);if(!code)throw new PlatformError(401,'Autorização recusada.');
        const form=new URLSearchParams({grant_type:'authorization_code',code,redirect_uri:auth.redirect});
        const headers={'Content-Type':'application/x-www-form-urlencoded',Authorization:'Basic '+Buffer.from(cred.client+':'+cred.secret).toString('base64')};
        if(provider==='supabase')form.set('code_verifier',auth.verifier);
        const exchange=await projectFetch(cred.token,{method:'POST',headers,body:form});if(!exchange.ok)throw new PlatformError(401,'Autorização recusada.');
        const tokens=await exchange.json();if(typeof tokens.access_token!=='string'||!tokens.access_token)throw new PlatformError(502,'Resposta OAuth inválida.');
        let identity;
        if(provider==='supabase'){
          const profile=await projectFetch('https://api.supabase.com/v1/profile',{headers:{Authorization:'Bearer '+tokens.access_token}});
          if(!profile.ok)throw new PlatformError(401,'Identidade Supabase não confirmada.');identity=await profile.json();
          if(typeof identity.gotrue_id!=='string'||!identity.gotrue_id)throw new PlatformError(401,'Identidade Supabase não confirmada.');
          identity={gotrue_id:identity.gotrue_id};
        }
        rootSaved.providers||={};rootSaved.providers[provider]={...tokens,identity};
        const linked=await store.table('transactions','?hash=eq.'+root.hash+'&kind=eq.setup&consumed=eq.false&sealed=eq.'+encodeURIComponent(root.sealed),{admin:true,method:'PATCH',headers:{Prefer:'return=representation'},body:{sealed:seal(rootSaved,env.INTEGRATION_ENCRYPTION_KEY)}});if(!linked?.length)throw new PlatformError(409,'Atualize o instalador e tente novamente.');
        return connectURL('/setup?connected='+provider,{'Set-Cookie':clearCookie('n2setupoauth')});
      }
      if(path==='/api/setup/resources'&&method==='POST'){
        const {saved}=await current(request),result={supabase:[],vercel:[]};
        if(saved.providers?.supabase?.access_token){const data=await platformFor('supabase',saved).projects(),items=Array.isArray(data)?data:data?.projects||[];result.supabase=items.map(p=>({ref:p.id,name:p.name,region:p.region})).filter(p=>p.ref&&p.name);}
        if(saved.providers?.vercel?.access_token){
          const token=saved.providers.vercel.access_token,base=await new VercelPlatform(token,undefined,projectFetch).projects(),personal=Array.isArray(base)?base:base?.projects||[];
          const teamsResponse=await projectFetch('https://api.vercel.com/v2/teams?limit=100',{headers:{Authorization:'Bearer '+token}}),teamsData=teamsResponse.ok?await teamsResponse.json():{teams:[]},teams=teamsData.teams||[];
          const projects=[...personal.map(p=>({...p,teamId:null})),...(await Promise.all(teams.map(async team=>{const data=await platformFor('vercel',saved,team.id).projects();return(Array.isArray(data)?data:data?.projects||[]).map(p=>({...p,teamId:team.id,teamName:team.name}));}))).flat()];
          result.vercel=(await Promise.all(projects.map(async p=>{let alias=p.targets?.production?.alias?.[0]||p.alias?.[0]?.domain||p.alias?.[0]||p.targets?.production?.url;if(!alias&&typeof new VercelPlatform(token,p.teamId,projectFetch).domains==='function'){const domains=await new VercelPlatform(token,p.teamId,projectFetch).domains(p.id);alias=(domains.domains||[]).find(d=>d.verified!==false)?.name;}return{id:p.id,name:p.name,team_id:p.teamId||null,origin:alias?(alias.startsWith('https://')?alias:'https://'+alias):''};}))).filter(p=>p.id&&p.name&&p.origin);
        }
        return json(result);
      }
      if(path==='/api/setup/recover'&&method==='POST'){
        const {row,b,origin:brokerOrigin}=await current(request);return await lock(row.hash,async()=>{
          const rows=await store.table('transactions','?hash=eq.'+row.hash+'&kind=eq.setup&consumed=eq.false',{admin:true}),fresh=rows?.[0];if(!fresh||Date.parse(fresh.expires_at)<=Date.now())throw new PlatformError(410,'Esta configuração expirou.');
          const state=unseal(fresh.sealed,env.INTEGRATION_ENCRYPTION_KEY);if(state.session)return json({state:'recovered'});
          const selection=b.selection;if(b.approve_recovery!==true||!selection||selection.provider!=='vercel'||(selection.team!==null&&typeof selection.team!=='string')||typeof selection.ref!=='string'||typeof selection.project!=='string'||typeof selection.origin!=='string')throw new PlatformError(403,'Confirme a instalação existente e seus projetos.');
          const grantTeam=state.providers?.vercel?.team_id||state.providers?.vercel?.teamId;if(grantTeam&&selection.team!==grantTeam)throw new PlatformError(403,'A equipe Vercel não corresponde à autorização concedida.');
          if(httpsOrigin(selection.origin)!==selection.origin||selection.ref===new URL(env.SUPABASE_URL).hostname.split('.')[0]||selection.origin===brokerOrigin||selection.project===env.VERCEL_PROJECT_ID||selection.project===env.SETUP_BROKER_PROJECT_ID)throw new PlatformError(403,'Selecione os projetos próprios desta instalação.');
          const supabase=platformFor('supabase',state),host=platformFor('vercel',state,selection.team||undefined);
          await verifyHostSelection({selection,host});
          const owned=await supabase.projects(),ownedProjects=Array.isArray(owned)?owned:owned?.projects||[];if(!ownedProjects.some(project=>project.id===selection.ref))throw new PlatformError(403,'O projeto Supabase não pertence à conta autorizada.');
          const healthResponse=await projectFetch(httpsOrigin(selection.origin)+'/api/health').catch(()=>null);if(!healthResponse?.ok)throw new PlatformError(409,'Esta instalação não confirmou sua identidade.');
          const health=await healthResponse.json().catch(()=>null),base=`https://${selection.ref}.supabase.co`;
          if(health?.product!=='n2-studio'||health.storage!=='private'||health.origin!==selection.origin||health.auth_url!==base||!/^([a-f0-9]{64})$/i.test(health.owner_fingerprint||''))throw new PlatformError(409,'Esta instalação não corresponde aos projetos selecionados ou não oferece recuperação segura.');
          const keys=selectProjectKeys(await supabase.keys(selection.ref));if(!equal(keys.publishable,health.publishable_key||''))throw new PlatformError(409,'O projeto Supabase não corresponde a esta instalação.');
          const adminHeaders={apikey:keys.secret,Authorization:'Bearer '+keys.secret,'Content-Type':'application/json'};
          let owner;
          for(let page=1;page<=10&&!owner;page++){
            const listed=await projectFetch(base+`/auth/v1/admin/users?page=${page}&per_page=1000`,{headers:adminHeaders});if(!listed.ok)throw new PlatformError(403,'O proprietário desta instalação não pôde ser confirmado.');
            const users=(await listed.json()).users||[],matches=users.filter(user=>equal(hash(user.id||''),health.owner_fingerprint));
            if(matches.length>1)throw new PlatformError(409,'A identidade do proprietário é ambígua.');
            owner=matches[0];if(users.length<1000)break;
          }
          if(!owner||typeof owner.email!=='string'||!owner.email)throw new PlatformError(409,'O proprietário desta instalação não foi encontrado.');
          const linkResponse=await projectFetch(base+'/auth/v1/admin/generate_link',{method:'POST',headers:adminHeaders,body:JSON.stringify({type:'magiclink',email:owner.email})});
          if(!linkResponse.ok)throw new PlatformError(502,'Não foi possível recuperar a sessão desta instalação.');const link=await linkResponse.json();
          if(typeof link.hashed_token!=='string'||link.user?.id!==owner.id)throw new PlatformError(502,'A identidade interna não corresponde à instalação.');
          const verified=await projectFetch(base+'/auth/v1/verify',{method:'POST',headers:{apikey:keys.publishable,'Content-Type':'application/json'},body:JSON.stringify({type:'magiclink',token_hash:link.hashed_token})});if(!verified.ok)throw new PlatformError(502,'Não foi possível emitir a sessão.');
          const session=await verified.json(),userResponse=await projectFetch(base+'/auth/v1/user',{headers:{apikey:keys.publishable,Authorization:'Bearer '+session.access_token}});if(!userResponse.ok)throw new PlatformError(502,'A sessão recuperada não foi validada.');
          const user=await userResponse.json();if(user.id!==owner.id||!equal(hash(user.id),health.owner_fingerprint)||typeof session.access_token!=='string'||typeof session.refresh_token!=='string'||!Number.isFinite(session.expires_in)||session.expires_in<=0)throw new PlatformError(502,'A sessão recuperada não corresponde ao proprietário.');
          const appIdentity=await projectFetch(selection.origin+'/api/connection/verify',{headers:{Authorization:'Bearer '+session.access_token}});if(!appIdentity.ok)throw new PlatformError(502,'O backend não confirmou a sessão recuperada.');
          const verifiedApp=await appIdentity.json();if(verifiedApp.catalog_readable!==true||!equal(verifiedApp.owner_fingerprint,health.owner_fingerprint))throw new PlatformError(502,'O backend confirmou outro proprietário.');
          const clean={request_hash:fresh.hash,challenge:state.challenge,browser_hash:state.browser_hash,session:{origin:selection.origin,supabase_url:base,access_token:session.access_token,refresh_token:session.refresh_token,expires_in:session.expires_in,user:{id:user.id}}};
          await save(fresh,clean);return json({state:'recovered'});
        });
      }
      if(path==='/api/setup/prepare'&&method==='POST'){
        const {row,saved,b}=await current(request);return await lock(row.hash,async()=>{
          const currentRows=await store.table('transactions','?hash=eq.'+row.hash+'&kind=eq.setup&consumed=eq.false',{admin:true}),fresh=currentRows?.[0],state=unseal(fresh.sealed,env.INTEGRATION_ENCRYPTION_KEY);
          if(state.session)throw new PlatformError(409,'A sessão desta instalação já foi recuperada.');
          if(state.plan)return json({state:'prepared',...bootstrapSummary(state.plan)});
          const selection=b.selection;if(!selection||selection.provider!=='vercel'||(selection.team!==null&&typeof selection.team!=='string')||typeof selection.ref!=='string'||typeof selection.project!=='string')throw new PlatformError(400,'Selecione seu projeto Supabase e Vercel.');
          const grantTeam=state.providers?.vercel?.team_id||state.providers?.vercel?.teamId;if(grantTeam&&selection.team!==grantTeam)throw new PlatformError(403,'A equipe Vercel não corresponde à autorização concedida.');
          const brokerProject=new URL(env.SUPABASE_URL).hostname.split('.')[0];if(selection.ref===brokerProject||httpsOrigin(selection.origin)===origin||selection.project===env.VERCEL_PROJECT_ID||selection.project===env.SETUP_BROKER_PROJECT_ID)throw new PlatformError(403,'Escolha seus próprios recursos, fora do broker.');
          if(b.approve_preparation!==true)throw new PlatformError(403,'Confirme a preparação do seu projeto.');
          const supabase=platformFor('supabase',state),host=platformFor('vercel',state,selection.team||undefined),journal={
            get:async key=>{const value=state.journal?.[key];return value===undefined?null:value;},
            set:async(key,value)=>{state.journal||={};state.journal[key]=value;await save(fresh,state);}
          };
          const plan=await prepareBootstrap({selection,supabase,host,journal,migrations:[{version:1,sql:migration001},{version:2,sql:migration002}],approved:true,beforeProvision:async()=>{
          const existingResponse=await projectFetch(httpsOrigin(selection.origin)+'/api/health').catch(()=>null);
          if(existingResponse?.ok){const existing=await existingResponse.json().catch(()=>null);if(existing?.product==='n2-studio')throw new PlatformError(409,'Este domínio já contém um Studio. Use a conexão da instalação existente para preservar seus dados e links.');}
          }});
          const syntheticEmail=`n2-${row.hash.slice(0,32)}@studio.invalid`,adminHeaders={apikey:plan.values.SUPABASE_SERVICE_ROLE_KEY,Authorization:'Bearer '+plan.values.SUPABASE_SERVICE_ROLE_KEY,'Content-Type':'application/json'},marker={n2_setup_hash:row.hash};
          let created=await projectFetch(plan.values.SUPABASE_URL+'/auth/v1/admin/users',{method:'POST',headers:adminHeaders,body:JSON.stringify({email:syntheticEmail,email_confirm:true,app_metadata:{provider:'n2-studio',...marker}})}),owner;
          if(created.ok)owner=await created.json();
          else if(created.status===422){
            for(let page=1;page<=10&&!owner;page++){
              const listed=await projectFetch(plan.values.SUPABASE_URL+`/auth/v1/admin/users?page=${page}&per_page=1000`,{headers:adminHeaders});if(!listed.ok)break;
              const users=(await listed.json()).users||[];owner=users.find(user=>user.email===syntheticEmail&&user.app_metadata?.n2_setup_hash===row.hash);
              if(users.length<1000)break;
            }
          }
          if(owner?.email!==syntheticEmail||typeof owner.id!=='string')throw new PlatformError(502,'Não foi possível criar a identidade interna do seu Studio.');
          plan.values.STUDIO_OWNER_ID=owner.id;plan.owner_email=syntheticEmail;
          state.plan=plan;state.selection=selection;await save(fresh,state);
          return json({state:'prepared',...bootstrapSummary(plan)});
        });
      }
      if(path==='/api/setup/publish'&&method==='POST'){
        const {row,saved,b}=await current(request);return await lock(row.hash,async()=>{
          const rows=await store.table('transactions','?hash=eq.'+row.hash+'&kind=eq.setup&consumed=eq.false',{admin:true}),fresh=rows?.[0],state=unseal(fresh.sealed,env.INTEGRATION_ENCRYPTION_KEY);if(!state.plan)throw new PlatformError(409,'Prepare a instalação e revise os detalhes primeiro.');
          const approval=b.approval;if(!approval||approval.deploy!==true||approval.project!==state.selection.project)throw new PlatformError(403,'Confirme a publicação para este projeto Vercel.');
          const host=platformFor('vercel',state,state.selection.team||undefined),journal={get:async key=>state.journal?.[key]||null,set:async(key,value)=>{state.journal||={};state.journal[key]=value;await save(fresh,state);}};
          const result=await publishBootstrap({plan:state.plan,host,artifacts:artifacts.vercel,approval,journal});state.publication=result;await save(fresh,state);return json({state:result.state,project:state.selection.project,deployment:result.deployment});
        });
      }
      if(path==='/api/setup/poll'&&method==='POST'){
        const b=await body(request);if(typeof b.request!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(b.request)||typeof b.verifier!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(b.verifier))throw new PlatformError(400,'Verificador inválido.');
        const setupHash=hash(b.request);return await lock(setupHash,async()=>{
          const rows=await store.table('transactions','?hash=eq.'+setupHash+'&kind=eq.setup&consumed=eq.false',{admin:true}),row=rows?.[0];if(!row||Date.parse(row.expires_at)<=Date.now())throw new PlatformError(410,'Esta configuração expirou.');
          const state=unseal(row.sealed,env.INTEGRATION_ENCRYPTION_KEY);if(!equal(challenge(b.verifier),state.challenge))throw new PlatformError(403,'Verificador inválido.');
          if(state.session){const taken=await store.rpc('take_transaction',{k:setupHash},{admin:true});if(!taken?.length)throw new PlatformError(410,'Esta configuração já foi usada.');return json(unseal(taken[0].sealed,env.INTEGRATION_ENCRYPTION_KEY).session);}
          if(!state.publication||!state.plan)return json({pending:true},202);
          const origin=httpsOrigin(state.selection.origin),vercelToken=state.providers?.vercel?.access_token;if(!vercelToken)return json({pending:true},202);
          const deploymentId=state.publication.deployment;if(!deploymentId)return json({pending:true},202);
          const teamArg=state.selection.team?'&teamId='+encodeURIComponent(state.selection.team):'';
          const deploymentResponse=await projectFetch('https://api.vercel.com/v13/deployments/'+encodeURIComponent(deploymentId)+'?'+teamArg.replace(/^&/,''),{headers:{Authorization:'Bearer '+vercelToken}});
          if(!deploymentResponse.ok)return json({pending:true},202);const deployment=await deploymentResponse.json();
          if(deployment.readyState==='ERROR'||deployment.readyState==='CANCELED')throw new PlatformError(502,'A publicação não ficou pronta. Revise o projeto Vercel e tente novamente.');
          if(deployment.readyState!=='READY')return json({pending:true},202);
          const deployOrigin=httpsOrigin(deployment.url?.startsWith('https://')?deployment.url:'https://'+(deployment.url||''));
          const [deployedResponse,healthResponse]=await Promise.all([projectFetch(deployOrigin+'/api/health'),projectFetch(origin+'/api/health')]);if(!deployedResponse.ok||!healthResponse.ok)return json({pending:true},202);
          const [deployedHealth,health]=await Promise.all([deployedResponse.json(),healthResponse.json()]);
          const matches=h=>h.product==='n2-studio'&&h.storage==='private'&&h.origin===origin&&h.auth_url===state.plan.values.SUPABASE_URL;
          if(!matches(deployedHealth)||!matches(health))return json({pending:true},202);
          const base=state.plan.values.SUPABASE_URL,admin=state.plan.values.SUPABASE_SERVICE_ROLE_KEY;
          const linkResponse=await projectFetch(base+'/auth/v1/admin/generate_link',{method:'POST',headers:{apikey:admin,Authorization:'Bearer '+admin,'Content-Type':'application/json'},body:JSON.stringify({type:'magiclink',email:state.plan.owner_email})});
          if(!linkResponse.ok)throw new PlatformError(502,'Não foi possível preparar sua sessão.');const link=await linkResponse.json();
          if(typeof link.hashed_token!=='string'||link.user?.id!==state.plan.values.STUDIO_OWNER_ID)throw new PlatformError(502,'Identidade interna não corresponde.');
          const verified=await projectFetch(base+'/auth/v1/verify',{method:'POST',headers:{apikey:state.plan.values.SUPABASE_PUBLISHABLE_KEY,'Content-Type':'application/json'},body:JSON.stringify({type:'magiclink',token_hash:link.hashed_token})});if(!verified.ok)throw new PlatformError(502,'Não foi possível emitir sua sessão.');
          const session=await verified.json(),userResponse=await projectFetch(base+'/auth/v1/user',{headers:{apikey:state.plan.values.SUPABASE_PUBLISHABLE_KEY,Authorization:'Bearer '+session.access_token}});if(!userResponse.ok)throw new PlatformError(502,'Sessão interna inválida.');
          const user=await userResponse.json();if(user.id!==state.plan.values.STUDIO_OWNER_ID||typeof session.refresh_token!=='string')throw new PlatformError(502,'Sessão interna inválida.');
          const clean={session:{origin,supabase_url:base,access_token:session.access_token,refresh_token:session.refresh_token,expires_in:session.expires_in,user:{id:user.id}}};
          const saved=await store.table('transactions','?hash=eq.'+setupHash+'&kind=eq.setup&consumed=eq.false&sealed=eq.'+encodeURIComponent(row.sealed),{admin:true,method:'PATCH',headers:{Prefer:'return=representation'},body:{sealed:seal(clean,env.INTEGRATION_ENCRYPTION_KEY)}});if(!saved?.length)throw new PlatformError(409,'A conclusão do setup mudou; tente novamente.');
          const taken=await store.rpc('take_transaction',{k:setupHash},{admin:true});if(!taken?.length)throw new PlatformError(410,'Esta configuração já foi usada.');
          const completed=unseal(taken[0].sealed,env.INTEGRATION_ENCRYPTION_KEY);return json(completed.session);
        });
      }
      return json({error:'Rota indisponível.'},404);
    }catch(error){if(/^\/api\/setup\/oauth\/(supabase|vercel)\/callback$/.test(path))return connectURL('/setup?error=connection',{'Set-Cookie':clearCookie('n2setupoauth')});return json({error:error instanceof PlatformError?error.message:'Não foi possível concluir a configuração.'},error.status||500);}
  };
}
