import {Store} from './store.mjs';
import {PlatformError,SupabasePlatform,NetlifyPlatform,VercelPlatform} from './providers.mjs';
import {random,hash,challenge,passwordHash,passwordCheck,session,readSession,seal,unseal,httpsOrigin,equal} from './security.mjs';
import {beginOAuth,finishOAuth} from './oauth.mjs';
import {provision} from './provision.mjs';
import {integrationToken} from './integrations.mjs';
import {beginInstallation,finishInstallation,installationReady,expireCookie} from './connection.mjs';
import {createSetupAPI} from './setup.mjs';
import deploymentArtifacts from './deployment-artifacts.mjs';
import {migration001,migration002} from './migration.mjs';
import {createHmac} from 'node:crypto';
const enc=encodeURIComponent;
const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s);
function requireValue(ok,message,status=400){if(!ok)throw new PlatformError(status,message);}
const cookies=request=>Object.fromEntries((request.headers.get('cookie')||'').split(';').map(s=>s.trim().split('=')));
export const headers={'Cache-Control':'no-store','Content-Type':'application/json; charset=utf-8','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY'};
export function createAPI(env,dependencies={}) {
  const store=dependencies.store||new Store(env,dependencies.fetch||fetch);
  const setupAPI=createSetupAPI(env,{store,fetch:dependencies.fetch||fetch,artifacts:dependencies.artifacts??deploymentArtifacts});
  const respond=(body,status=200,extra={})=>new Response(JSON.stringify(body),{status,headers:{...headers,...extra}});
  return async function handle(request){
    try{
      const url=new URL(request.url),path=url.pathname.replace(/^\/.netlify\/functions\/studio/,'/api');
      const setupResponse=await setupAPI(request,path);if(setupResponse)return setupResponse;
      const method=request.method;
      const origin=httpsOrigin(env.PUBLIC_ORIGIN);
      if(method!=='GET'&&request.headers.get('origin'))requireValue(request.headers.get('origin')===origin,'Origem recusada.',403);
      const data=async()=>{requireValue(Number(request.headers.get('content-length')||0)<=1048576,'Pedido muito grande.',413);const text=await request.text();requireValue(text.length<=1048576,'Pedido muito grande.',413);try{return JSON.parse(text||'{}');}catch{throw new PlatformError(400,'Pedido inválido.');}};
      const bearer=request.headers.get('authorization')?.replace(/^Bearer /,'');
      if(path==='/api/maintenance'){requireValue(!!env.CRON_SECRET&&equal(bearer,env.CRON_SECRET),'Autorização recusada.',401);await store.rpc('maintenance',{}, {admin:true});return respond({cleaned:true});}
      const auth=async()=>store.user(bearer);
      const limited=async(key,n=30,seconds=60)=>requireValue(await store.rpc('rate',{k:key,lim:n,seconds},{admin:true}),'Limite temporário. Tente novamente mais tarde.',429);
      if(path==='/api/health')return respond({product:'n2-studio',version:1,storage:'private',origin,provider:env.HOST_PROVIDER,auth_url:env.SUPABASE_URL,publishable_key:env.SUPABASE_PUBLISHABLE_KEY,owner_fingerprint:uuid(env.STUDIO_OWNER_ID)?hash(env.STUDIO_OWNER_ID):null,connection_mode:'platform',installation_ready:installationReady(env),oauth_registered:{supabase:!!env.SUPABASE_OAUTH_CLIENT_ID,netlify:!!env.NETLIFY_OAUTH_CLIENT_ID,vercel:!!env.VERCEL_OAUTH_CLIENT_ID},limits:{file_bytes:Number(env.MAX_FILE_BYTES||52428800),storage_bytes:Number(env.STORAGE_BUDGET_BYTES||1073741824),egress_bytes:Number(env.EGRESS_BUDGET_BYTES||5368709120)},remote_tested:false});
      if(path==='/api/installation/start'&&method==='POST'){
        requireValue(request.headers.get('origin')===origin,'Origem recusada.',403);
        const b=await data(),v=await beginInstallation(b.request,store,env,origin);
        return respond({url:v.url},200,{'Set-Cookie':v.cookie});
      }
      if(path==='/api/installation/callback'&&method==='GET'){
        try{
          await finishInstallation({...Object.fromEntries(url.searchParams),cookie:cookies(request).n2install},store,env,origin,dependencies.fetch||fetch);
          return new Response(null,{status:302,headers:{Location:'/connect?connected=1',...headers,'Set-Cookie':expireCookie}});
        }catch{return new Response(null,{status:302,headers:{Location:'/connect?error=connection',...headers,'Set-Cookie':expireCookie}});}
      }
      // Desktop PKCE pairing: secret never appears in a URL. Login remains on the site.
      if(path==='/api/device/start'&&method==='POST'){
        const b=await data();requireValue(/^[A-Za-z0-9_-]{43}$/.test(b.challenge),'Desafio inválido.');
        await limited('device:'+b.challenge,5,600);const id=random();
        await store.table('transactions','',{admin:true,method:'POST',body:{hash:hash(id),kind:'device',sealed:seal({challenge:b.challenge},env.INTEGRATION_ENCRYPTION_KEY),expires_at:new Date(Date.now()+600000).toISOString()}});
        return respond({login_url:origin+'/connect#request='+id,request:id});
      }
      if(path==='/api/device/approve'&&method==='POST'){
        const user=await auth(),b=await data();requireValue(typeof b.request==='string'&&b.request.length===43,'Pedido inválido.');
        const rows=await store.table('transactions','?hash=eq.'+hash(b.request)+'&kind=eq.device&consumed=eq.false',{admin:true});const tx=rows?.[0];requireValue(tx&&Date.parse(tx.expires_at)>Date.now(),'Autorização expirada.',410);
        const saved=unseal(tx.sealed,env.INTEGRATION_ENCRYPTION_KEY);requireValue(!saved.access_token,'Autorização já concedida.',409);
        // Refresh token belongs to the same validated user, not an arbitrary submitted token.
        const refreshed=await store.raw('/auth/v1/token?grant_type=refresh_token',{method:'POST',body:{refresh_token:b.refresh_token}});
        requireValue(refreshed.user.id===user.id,'Sessão diferente.',403);
        await store.table('transactions','?hash=eq.'+hash(b.request),{admin:true,method:'PATCH',body:{owner_id:user.id,sealed:seal({...saved,...refreshed},env.INTEGRATION_ENCRYPTION_KEY)}});
        return respond({approved:true});
      }
      if(path==='/api/device/poll'&&method==='POST'){
        const b=await data();requireValue(typeof b.request==='string'&&typeof b.verifier==='string','Pedido inválido.');
        const rows=await store.table('transactions','?hash=eq.'+hash(b.request)+'&kind=eq.device&consumed=eq.false',{admin:true});const tx=rows?.[0];requireValue(tx&&Date.parse(tx.expires_at)>Date.now(),'Autorização expirada.',410);
        const saved=unseal(tx.sealed,env.INTEGRATION_ENCRYPTION_KEY);requireValue(equal(challenge(b.verifier),saved.challenge),'Verificador inválido.',403);
        if(!saved.access_token)return respond({pending:true},202);
        const taken=await store.rpc('take_transaction',{k:hash(b.request)},{admin:true});requireValue(taken?.length===1,'Pedido já utilizado.',410);
        delete saved.challenge;return respond(saved);
      }
      const oauth=/^\/api\/oauth\/(supabase|netlify|vercel)\/(start|callback)$/.exec(path);
      if(oauth){
        const [,provider,action]=oauth;
        if(action==='start'){
          const user=await auth();const v=await beginOAuth(provider,user.id,store,env);
          return respond({url:v.url},200,{'Set-Cookie':`n2oauth=${v.state}; HttpOnly; Secure; SameSite=Lax; Path=/api/oauth; Max-Age=600`});
        }
        if(provider==='netlify'&&method==='GET')return new Response(null,{status:302,headers:{Location:'/oauth-netlify'+url.search,...headers}});
        const b=method==='POST'?await data():Object.fromEntries(url.searchParams);
        const result=await finishOAuth(provider,b,cookies(request).n2oauth,store,env,dependencies.fetch||fetch);
        return respond(result,200,{'Set-Cookie':'n2oauth=; Secure; HttpOnly; SameSite=Lax; Path=/api/oauth; Max-Age=0'});
      }
      if(path==='/api/integrations'&&method==='GET'){
        const user=await auth();const rows=await store.table('integrations','?select=provider&owner_id=eq.'+user.id,{admin:true});return respond({authorized:rows.map(x=>x.provider),prepared:false});
      }
      if(path==='/api/platform/projects'&&method==='POST'){
        const user=await auth(),b=await data();requireValue(['supabase','netlify','vercel'].includes(b.provider),'Provedor inválido.');
        const rows=await store.table('integrations',`?owner_id=eq.${user.id}&provider=eq.${b.provider}`,{admin:true});requireValue(rows?.[0],'Conecte a conta primeiro.',401);
        const token=await integrationToken(b.provider,user.id,store,env,dependencies.fetch||fetch);
        const fetcher=dependencies.fetch||fetch;
        const p=b.provider==='supabase'?new SupabasePlatform(token,fetcher):b.provider==='netlify'?new NetlifyPlatform(token,b.account,fetcher):new VercelPlatform(token,b.team,fetcher);
        return respond({projects:await p.projects()});
      }
      if(path==='/api/connection/test'&&method==='POST'){
        // This is a product connection test, never platform authorization.
        const user=await auth();const id='connection-test-'+random();
        // Non-personal fixture; JWT/RLS authenticated read/write, then remove only its own fixture.
        await store.table('snapshots','',{token:bearer,method:'POST',body:{owner_id:user.id,id,data:{fixture:true}}});
        const rows=await store.table('snapshots',`?owner_id=eq.${user.id}&id=eq.${id}`,{token:bearer});
        await store.table('snapshots',`?owner_id=eq.${user.id}&id=eq.${id}`,{token:bearer,method:'DELETE'});
        const bucket=await store.raw('/storage/v1/bucket/n2-studio-v1',{admin:true});
        requireValue(rows?.[0]?.data?.fixture===true&&bucket.public===false,'Verificação incompleta.',409);
        return respond({authenticated:true,metadata:true,private_bucket:true,upload_playback_tested:false,owner:user.id});
      }
      if(path==='/api/connection/verify'&&method==='GET'){
        const user=await auth();
        await Promise.all(['snapshots','recordings'].map(name=>store.table(name,`?select=id&owner_id=eq.${user.id}&limit=1`,{token:bearer})));
        return respond({owner_fingerprint:hash(user.id),catalog_readable:true});
      }
      if(path==='/api/catalog'){
        const user=await auth();
        if(method==='GET')return respond({snapshots:(await store.table('snapshots','?owner_id=eq.'+user.id,{token:bearer})).filter(x=>typeof x.id!=='string'||!x.id.startsWith('captions:')),recordings:await store.table('recordings','?owner_id=eq.'+user.id,{token:bearer})});
        const b=await data();requireValue(typeof b.id==='string'&&b.id.length<=100&&!b.id.startsWith('captions:')&&JSON.stringify(b.data).length<=800000,'Catálogo muito grande.');
        await store.table('snapshots','?on_conflict=owner_id,id',{token:bearer,method:'POST',headers:{Prefer:'resolution=merge-duplicates'},body:{owner_id:user.id,id:b.id,data:b.data,updated_at:new Date().toISOString()}});return respond({saved:true});
      }
      const captionsRoute=/^\/api\/recordings\/([a-f0-9-]+)\/captions$/.exec(path);
      if(captionsRoute&&method==='POST'){
        const user=await auth(),id=captionsRoute[1];requireValue(uuid(id),'Vídeo inválido.');
        const records=await store.table('recordings',`?owner_id=eq.${user.id}&id=eq.${id}`,{token:bearer}),recording=records?.[0];requireValue(recording?.state==='ready','Vídeo indisponível.',404);
        const b=await data();requireValue(b.language==='pt'&&Array.isArray(b.cues)&&b.cues.length<=6000,'Legendas inválidas.');
        let previousEnd=0;
        for(const cue of b.cues){requireValue(cue&&Number.isFinite(cue.start)&&Number.isFinite(cue.end)&&cue.start>=previousEnd&&cue.end>cue.start&&cue.end<=recording.duration+.1&&typeof cue.text==='string'&&cue.text.length>=1&&cue.text.length<=1000,'Legendas inválidas.');previousEnd=cue.end;}
        await store.table('snapshots','?on_conflict=owner_id,id',{token:bearer,method:'POST',headers:{Prefer:'resolution=merge-duplicates'},body:{owner_id:user.id,id:'captions:'+id,data:{language:'pt',cues:b.cues},updated_at:new Date().toISOString()}});
        return respond({saved:true});
      }
      if(path==='/api/uploads'&&method==='POST'){
        const user=await auth(),b=await data();
        requireValue(uuid(b.id)&&Number.isSafeInteger(b.bytes)&&b.bytes>0&&b.bytes<=Number(env.MAX_FILE_BYTES||52428800),'Arquivo excede o limite configurado.',413);
        requireValue(typeof b.title==='string'&&b.title.trim().length>0&&b.title.length<=200&&typeof b.student_id==='string'&&b.student_id.length<=100,'Preencha aluno e título.');
        requireValue(Number.isFinite(b.duration)&&b.duration>0&&b.duration<86400,'Duração inválida.');
        const existing=await store.table('recordings',`?owner_id=eq.${user.id}&id=eq.${b.id}`,{token:bearer});
        if(existing.length){requireValue(existing[0].bytes===b.bytes,'O arquivo do job mudou.',409);return respond(existing[0]);}
        const usage=await store.table('recordings','?select=bytes&state=neq.cancelled&owner_id=eq.'+user.id,{token:bearer});
        requireValue(usage.reduce((n,r)=>n+r.bytes,0)+b.bytes<=Number(env.STORAGE_BUDGET_BYTES||1073741824),'O orçamento de armazenamento foi atingido.',413);
        await store.table('students','?on_conflict=owner_id,id',{token:bearer,method:'POST',headers:{Prefer:'resolution=merge-duplicates'},body:{owner_id:user.id,id:b.student_id,name:String(b.student||'Aluno').slice(0,80)}});
        const r={owner_id:user.id,id:b.id,local_id:String(b.recording||'').slice(0,100),student_id:b.student_id,title:b.title.trim(),message:String(b.message||'').slice(0,4000),student:String(b.student||'').slice(0,80),professional:String(b.professional||'').slice(0,80),bytes:b.bytes,duration:b.duration,object_path:`${user.id}/${b.id}/video.mp4`,cover_path:`${user.id}/${b.id}/cover.jpg`,state:'uploading'};
        await store.table('recordings','',{token:bearer,method:'POST',body:r});return respond(r,201);
      }
      const upload=/^\/api\/uploads\/([a-f0-9-]+)\/(confirm|share|cancel)$/.exec(path);
      const download=/^\/api\/recordings\/([a-f0-9-]+)\/download$/.exec(path);
      if(download){const user=await auth(),id=download[1];requireValue(uuid(id),'Vídeo inválido.');const rows=await store.table('recordings',`?owner_id=eq.${user.id}&id=eq.${id}`,{token:bearer});const r=rows?.[0];requireValue(r?.state==='ready','Vídeo indisponível.',404);return respond({recording:r,url:await store.sign(r.object_path,60)});}
      if(upload&&method==='POST'){
        const user=await auth(),[,id,action]=upload;requireValue(uuid(id),'Pedido inválido.');
        const rows=await store.table('recordings',`?owner_id=eq.${user.id}&id=eq.${id}`,{token:bearer}),r=rows?.[0];
        if(action==='cancel'){if(r)await store.table('recordings',`?owner_id=eq.${user.id}&id=eq.${id}`,{token:bearer,method:'PATCH',body:{state:'cancelled'}});return respond({cancelled:true,original_preserved:true});}
        requireValue(r,'Vídeo indisponível.',404);
        if(action==='confirm')return respond({ready:await store.rpc('confirm',{rid:id},{token:bearer})});
        requireValue(r.state==='ready','O arquivo ainda não foi confirmado.',409);
        const b=await data();requireValue(Number.isInteger(b.days)&&b.days>=1&&b.days<=90,'Expiração inválida.');
        requireValue(!b.password||typeof b.password==='string'&&b.password.length>=8&&b.password.length<=128,'Use 8 a 128 caracteres na senha.');
        requireValue(/^[\w-]{43}$/.test(b.idempotency||''),'Chave de operação inválida.');
        const token=createHmac('sha256',env.SESSION_SECRET).update(user.id+':'+id+':'+b.idempotency).digest('base64url');
        const prior=await store.table('shares',`?owner_id=eq.${user.id}&hash=eq.${hash(token)}`,{admin:true});
        if(!prior.length)await store.table('shares','?on_conflict=hash',{admin:true,method:'POST',headers:{Prefer:'resolution=ignore-duplicates'},body:{hash:hash(token),owner_id:user.id,recording_id:id,password_hash:passwordHash(b.password),expires_at:new Date(Date.now()+b.days*86400000).toISOString()}});
        return respond({url:origin+'/watch#'+token,state:'ready',hash:hash(token)});
      }
      if(path==='/api/shares/revoke'&&method==='POST'){
        const user=await auth(),b=await data();requireValue(/^[a-f0-9]{64}$/.test(b.hash),'Link inválido.');
        await store.table('shares',`?owner_id=eq.${user.id}&hash=eq.${b.hash}`,{admin:true,method:'PATCH',body:{revoked_at:new Date().toISOString()}});return respond({revoked:true});
      }
      if(path==='/api/shares/status'&&method==='POST'){
        const user=await auth(),b=await data();requireValue(/^[a-f0-9]{64}$/.test(b.hash),'Link inválido.');const rows=await store.table('shares',`?owner_id=eq.${user.id}&hash=eq.${b.hash}`,{admin:true});const s=rows?.[0];return respond({state:!s?'missing':s.revoked_at?'revoked':Date.parse(s.expires_at)<Date.now()?'expired':'ready'});
      }
      if(path==='/api/platform/prepare'&&method==='POST'){
        const user=await auth(),b=await data();requireValue(b.approve_preparation===true&&typeof b.ref==='string','Confirme o projeto e a preparação.');
        const rows=await store.table('integrations',`?owner_id=eq.${user.id}&provider=eq.supabase`,{admin:true});requireValue(rows?.[0],'Conecte sua conta Supabase.',401);
        const token=await integrationToken('supabase',user.id,store,env,dependencies.fetch||fetch),platform=new SupabasePlatform(token,dependencies.fetch||fetch);
        const journal={get:async key=>{const r=await store.table('transactions','?hash=eq.'+hash('migration:'+user.id+':'+key),{admin:true});return r?.[0]?unseal(r[0].sealed,env.INTEGRATION_ENCRYPTION_KEY).checksum:null;},set:async(key,checksum)=>store.table('transactions','?on_conflict=hash',{admin:true,method:'POST',headers:{Prefer:'resolution=ignore-duplicates'},body:{hash:hash('migration:'+user.id+':'+key),owner_id:user.id,kind:'migration',sealed:seal({checksum},env.INTEGRATION_ENCRYPTION_KEY),expires_at:'2099-01-01T00:00:00Z'}})};
        return respond(await provision({platform,ref:b.ref,migrations:[{version:1,sql:migration001},{version:2,sql:migration002}],journal,approved:true}));
      }
      if(path.startsWith('/api/view')){
        const token=request.headers.get('x-share-token');requireValue(/^[\w-]{43}$/.test(token||''),'Link indisponível.',404);
        const h=hash(token),rows=await store.table('shares','?hash=eq.'+h,{admin:true}),s=rows?.[0];
        requireValue(s&&!s.revoked_at&&Date.parse(s.expires_at)>Date.now(),'Link expirado ou revogado.',410);
        const records=await store.table('recordings',`?owner_id=eq.${s.owner_id}&id=eq.${s.recording_id}`,{admin:true}),r=records?.[0];requireValue(r?.state==='ready','Vídeo indisponível.',404);
        let access=readSession(cookies(request).n2view,env.SESSION_SECRET);
        const extra={};
        if(path==='/api/view/unlock'&&method==='POST'){
          await limited('password:'+h,10,900);const b=await data();requireValue(passwordCheck(b.password,s.password_hash),'Senha incorreta.',401);
          access={hash:h,id:random(),exp:Math.min(Date.now()/1000+3600,Date.parse(s.expires_at)/1000)};
          return respond({unlocked:true},200,{'Set-Cookie':`n2view=${session(access,env.SESSION_SECRET)}; Path=/api/view; Secure; HttpOnly; SameSite=Strict; Max-Age=3600`});
        }
        if(s.password_hash)requireValue(access?.hash===h,'Informe a senha do vídeo.',401);
        if(access?.hash!==h){access={hash:h,id:random(),exp:Date.now()/1000+3600};extra['Set-Cookie']=`n2view=${session(access,env.SESSION_SECRET)}; Path=/api/view; Secure; HttpOnly; SameSite=Strict; Max-Age=3600`;}
        if(path==='/api/view/comments'&&method==='POST'){
          await limited('comment:'+h,30,60);const b=await data();requireValue(typeof b.author==='string'&&b.author.trim().length>0&&b.author.length<=80&&typeof b.text==='string'&&b.text.trim().length>0&&b.text.length<=2000&&Number.isFinite(b.at)&&b.at>=0&&b.at<=r.duration,'Revise sua resposta e o instante.');
          await store.table('comments','',{admin:true,method:'POST',body:{share_hash:h,author:b.author.trim(),text:b.text.trim(),at:b.at}});return respond({saved:true},200,extra);
        }
        if(path==='/api/view/events'&&method==='POST'){
          await limited('event:'+h,120,60);const b=await data();requireValue(b.consent===true&&['play','progress','ended'].includes(b.kind)&&Number.isInteger(b.seq)&&b.seq>=0&&Number.isFinite(b.at)&&b.at>=0&&b.at<=r.duration,'Evento inválido.');
          await store.rpc('maintenance',{}, {admin:true});await store.table('events','?on_conflict=share_hash,session_id,seq',{admin:true,method:'POST',headers:{Prefer:'resolution=ignore-duplicates'},body:{share_hash:h,session_id:access.id,seq:b.seq,kind:b.kind,at:b.at}});return respond({recorded:true,identity:'anonymous'},200,extra);
        }
        requireValue(path==='/api/view'&&method==='GET','Rota indisponível.',404);
        const expires=Math.max(1,Math.min(60,Math.floor((Date.parse(s.expires_at)-Date.now())/1000)));
        const [media_url,cover_url,comments,savedCaptions]=await Promise.all([store.sign(r.object_path,expires),store.sign(r.cover_path,expires),store.table('comments','?share_hash=eq.'+h+'&select=author,text,at&order=created_at&limit=200',{admin:true}),store.table('snapshots',`?owner_id=eq.${s.owner_id}&id=eq.${enc('captions:'+s.recording_id)}`,{admin:true})]);
        const saved=savedCaptions?.[0]?.data;
        return respond({title:r.title,message:r.message,professional:r.professional,student:r.student,duration:r.duration,expires:Date.parse(s.expires_at)/1000,comments,captions:saved?.language==='pt'&&Array.isArray(saved.cues)?{language:'pt',cues:saved.cues}:null,media_url,cover_url,media_ttl:expires,demo:false},200,extra);
      }
      return respond({error:'Rota indisponível.'},404);
    }catch(error){return respond({error:error instanceof PlatformError?error.message:'Não foi possível concluir. Seus dados locais foram preservados.'},error.status||500);}
  };
}
