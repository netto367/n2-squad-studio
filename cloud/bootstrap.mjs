import {hash,random,httpsOrigin} from './security.mjs';
import {PlatformError} from './providers.mjs';
import {provision} from './provision.mjs';

const requireValue=(v,message)=>{if(!v)throw new PlatformError(400,message);};
export function selectProjectKeys(keys) {
  requireValue(Array.isArray(keys),'Chaves do projeto indisponíveis. Confira os escopos no provedor.');
  const modern=(type,prefix)=>keys.find(k=>k.type===type&&typeof k.api_key==='string'&&k.api_key.startsWith(prefix))?.api_key;
  const legacy=(name,role)=>{
    const value=keys.find(k=>k.name===name&&typeof k.api_key==='string')?.api_key;
    try{
      const parts=value.split('.');
      return parts.length===3&&parts.every(part=>/^[A-Za-z0-9_-]+$/.test(part))&&JSON.parse(Buffer.from(parts[1],'base64url').toString()).role===role?value:null;
    }catch{return null;}
  };
  const modernPublishable=modern('publishable','sb_publishable_'),modernSecret=modern('secret','sb_secret_');
  const [publishable,secret]=modernPublishable&&modernSecret?[modernPublishable,modernSecret]:[legacy('anon','anon'),legacy('service_role','service_role')];
  requireValue(publishable&&secret&&(publishable.startsWith('sb_publishable_')===secret.startsWith('sb_secret_')),'Chaves do projeto indisponíveis. Confira os tipos e escopos no provedor.');
  return {publishable,secret};
}
// A broker may run this after OAuth; the CLI uses the same orchestration.
// No project creation, billing changes or deployment during preparation.
export async function verifyHostSelection({selection,host}) {
  const {provider,ref,project,origin,account,team}=selection;
  requireValue(['netlify','vercel'].includes(provider)&&typeof ref==='string'&&typeof project==='string','Selecione Supabase e uma hospedagem.');
  requireValue(/^[a-z0-9-]{3,64}$/.test(ref),'Referência Supabase inválida.');
  httpsOrigin(origin);
  const projects=await host.projects(),list=Array.isArray(projects)?projects:projects.projects;
  const target=list?.find(p=>p.id===project);
  requireValue(target,'Hospedagem fora da conta autorizada.');
  requireValue(provider!=='netlify'||target.account_slug===account||target.account_id===account,'A conta Netlify não corresponde ao site.');
  // Prevent sending credentials to an unrelated domain or a different site.
  const urls=provider==='netlify'?[target.ssl_url,target.url]:[...(target.targets?.production?.alias||[]),...(target.alias||[]).map(a=>typeof a==='string'?a:a.domain)].map(x=>x?.startsWith('https://')?x:'https://'+x);
  if(provider==='vercel'&&!urls.some(x=>{try{return new URL(x).origin===origin;}catch{return false;}})&&typeof host.domains==='function') {
    const listed=await host.domains(project);
    for(const domain of listed.domains||[])if(domain.verified!==false&&typeof domain.name==='string')urls.push('https://'+domain.name);
  }
  requireValue(urls.some(x=>{try{return new URL(x).origin===origin;}catch{return false;}}),'O endereço deve pertencer à hospedagem selecionada.');
  return {provider,ref,project,origin,account,team,target};
}
export async function prepareBootstrap({selection,supabase,host,journal,migrations,approved,beforeProvision}) {
  requireValue(approved===true,'Confirme a preparação do projeto selecionado.');
  const {provider,ref,project,origin,account,team}=selection;
  await verifyHostSelection({selection,host});
  if(beforeProvision)await beforeProvision();
  await provision({platform:supabase,ref,journal,migrations,approved:true});
  const {publishable,secret}=selectProjectKeys(await supabase.keys(ref));
  const values={PUBLIC_ORIGIN:origin,HOST_PROVIDER:provider,SUPABASE_URL:`https://${ref}.supabase.co`,SUPABASE_PUBLISHABLE_KEY:publishable,SUPABASE_SERVICE_ROLE_KEY:secret,SESSION_SECRET:random(),INTEGRATION_ENCRYPTION_KEY:randomHex(),CRON_SECRET:random(),MAX_FILE_BYTES:'52428800',STORAGE_BUDGET_BYTES:'1073741824',EGRESS_BUDGET_BYTES:'5368709120'};
  return {version:1,selection:{provider,ref,project,origin,account,team},values,state:'prepared',connected:false,upload_playback_tested:false};
}
function randomHex(){return Buffer.from(random(),'base64url').toString('hex');}
export function bootstrapSummary(plan){return {state:plan.state,selection:plan.selection,variables:Object.keys(plan.values),connected:false,upload_playback_tested:false};}
export async function publishBootstrap({plan,host,artifacts,approval,journal}) {
  const {provider,project}=plan.selection;
  // Check the publication gate before even configuring server variables.
  requireValue(provider==='netlify'?approval?.word==='PUBLICAR'&&approval.site===project:approval?.deploy===true&&approval.project===project,'Confirme a publicação e a hospedagem exata.');
  requireValue(artifacts?.files&&Object.keys(artifacts.files).length>0,'Prepare os artefatos do backend primeiro.');
  if(provider==='netlify')requireValue(artifacts.functions?.studio,'Compile a função studio com o build oficial Netlify.');
  // Pin the reviewed artifact, preserve generated secrets and resume after a
  // failed upload without rotating the session/encryption keys on each retry.
  const fingerprint=hash(JSON.stringify({selection:plan.selection,files:Object.entries(artifacts.files).map(([n,v])=>[n,hash(v)]),functions:Object.entries(artifacts.functions||{}).map(([n,v])=>[n,hash(v)])}));
  const previous=await journal.get('publication:'+project);
  if(previous){requireValue(previous.fingerprint===fingerprint,'Os artefatos mudaram. Prepare uma nova revisão.');return {...previous,connected:false,upload_playback_tested:false};}
  await host.environment(project,plan.values);
  const deployed=provider==='netlify'?await host.deployBundle(project,artifacts,approval):await host.deploy(project,Object.entries(artifacts.files).map(([file,data])=>({file,data:Buffer.from(data).toString('base64'),encoding:'base64'})),approval);
  const result={state:'submitted',fingerprint,deployment:deployed.id||deployed.uid,connected:false,upload_playback_tested:false};
  await journal.set('publication:'+project,result);return result;
}
