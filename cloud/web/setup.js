'use strict';
const $=id=>document.getElementById(id);
const knownProviders=['supabase','vercel','netlify'];
const params=new URLSearchParams(location.hash.slice(1)),query=new URLSearchParams(location.search);
const requestFromUrl=params.get('request');
let request=null,providers={},authorized=[],resources=null,prepared=false;
const status=$('status'),hostProvider=$('host-provider'),supabaseSelect=$('supabase-project'),hostSelect=$('host-project');

function setStatus(message){status.textContent=message;}
function post(path,body={}){
  return fetch('/api/setup/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),credentials:'same-origin',cache:'no-store'}).then(async response=>{
    if(!response.ok)throw new Error();
    return response.json();
  });
}
function validOrigin(value){
  try{const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&url.pathname==='/'&&!url.search&&!url.hash?url.origin:null;}catch{return null;}
}
function projectList(provider){return resources?.[provider]||[];}
function chosen(select,list){const index=Number(select.value);return Number.isInteger(index)&&index>=0?list[index]:null;}
function hostKey(){return hostProvider.value;}
function authorizedFor(provider){return authorized.includes(provider);}
function fillSelect(select,items,placeholder,label){
  select.replaceChildren();const empty=document.createElement('option');empty.value='';empty.textContent=placeholder;select.append(empty);
  items.forEach((item,index)=>{const option=document.createElement('option');option.value=String(index);option.textContent=label(item);select.append(option);});
}
function updateSteps(){
  const host=hostKey();
  $('host-auth').textContent='Conectar '+(host==='vercel'?'Vercel':'Netlify');
  $('host-auth').disabled=!providers[host];
  $('supabase-auth').disabled=!providers.supabase;
  $('registration-help').hidden=providers.supabase&&providers[host];
  $('auth-status').textContent=['supabase',host].map(p=>p[0].toUpperCase()+p.slice(1)+': '+(authorizedFor(p)?'autorizado':'aguardando autorização')).join(' · ');
  const ready=authorizedFor('supabase')&&authorizedFor(host);
  $('resources-step').hidden=!ready;
  $('prepare-step').hidden=!ready||!resources;
  updateReview();
}
function updateReview(){
  const provider=hostKey(),supabase=chosen(supabaseSelect,projectList('supabase')),host=chosen(hostSelect,projectList(provider));
  const origin=validOrigin($('origin').value),allowed=host&&validOrigin(host.origin);
  $('domain-hint').textContent=host?`Digite o domínio autorizado deste projeto: ${allowed||'domínio indisponível'}.`:'Selecione um projeto de hospedagem para conferir o domínio autorizado.';
  const matches=!!origin&&!!allowed&&origin===allowed;
  const ready=authorizedFor('supabase')&&authorizedFor(provider)&&!!supabase&&!!host&&matches;
  $('prepare-step').hidden=!ready;
  $('review').textContent=ready?`Supabase: ${supabase.name} (${supabase.ref}) · ${provider==='vercel'?'Vercel':'Netlify'}: ${host.name} (${host.id}) · ${origin}`:'';
  $('recover').disabled=!ready;
  $('prepare').disabled=!ready||prepared;
  if(!prepared){
    $('publish-review').hidden=true;$('publish-consent-label').hidden=true;$('netlify-word-wrap').hidden=true;$('publish').hidden=true;$('publish').disabled=true;
    return;
  }
  $('publish-review').hidden=false;
  $('publish-review').textContent=`Preparação concluída para ${host.name} em ${origin}. A publicação é uma etapa separada.`;
  $('publish-consent-label').hidden=provider==='netlify';
  $('netlify-word-wrap').hidden=provider!=='netlify';
  $('publish').hidden=false;
  $('publish').disabled=provider==='netlify'?!($('netlify-word').value==='PUBLICAR'):!$('publish-consent').checked;
}
function allowedRedirect(provider,value){
  try{
    const url=new URL(value),host=url.hostname;
    if(url.protocol!=='https:'||url.username||url.password||url.port)return null;
    const ok=provider==='supabase'?url.origin==='https://api.supabase.com'&&url.pathname==='/v1/oauth/authorize':
      provider==='vercel'?(host==='vercel.com'||host.endsWith('.vercel.com')):
      provider==='netlify'&&host==='app.netlify.com';
    return ok?url.href:null;
  }catch{return null;}
}

async function connectProvider(provider){
  if(!knownProviders.includes(provider)||!providers[provider])return;
  try{
    const result=await post('oauth/start',{provider}),target=allowedRedirect(provider,result.url);
    if(!target)throw new Error();
    location.assign(target);
  }catch{setStatus('Não foi possível iniciar a autorização. Confira a integração e tente novamente.');}
}

async function loadResources(){
  $('load-projects').disabled=true;setStatus('Carregando seus projetos…');
  try{
    const result=await post('resources');
    resources={supabase:Array.isArray(result.supabase)?result.supabase:[],vercel:Array.isArray(result.vercel)?result.vercel:[],netlify:Array.isArray(result.netlify)?result.netlify:[]};
    fillSelect(supabaseSelect,projectList('supabase'),'Selecione um projeto Supabase',p=>`${p.name} · ${p.ref}`);
    fillSelect(hostSelect,projectList(hostKey()),'Selecione um projeto de hospedagem',p=>`${p.name} · ${p.id}`);
    $('prepare-step').hidden=true;
    if(!projectList('supabase').length||!projectList(hostKey()).length){
      setStatus('Não há projetos autorizados para esta instalação. Crie ou escolha seus projetos nos sites oficiais e tente novamente.');
    }else setStatus('Escolha um projeto Supabase e um projeto de hospedagem seus.');
    updateSteps();
  }catch{setStatus('Não foi possível listar os projetos autorizados. Conecte as contas e tente novamente.');}
  finally{$('load-projects').disabled=false;}
}

async function prepare(){
  const supabase=chosen(supabaseSelect,projectList('supabase')),host=chosen(hostSelect,projectList(hostKey())),origin=validOrigin($('origin').value);
  if(!supabase||!host||!origin||origin!==validOrigin(host.origin)){setStatus('Confira seus projetos e o domínio HTTPS autorizado.');return;}
  $('prepare').disabled=true;setStatus('Preparando os projetos escolhidos…');
  try{
    const selection={provider:hostKey(),ref:supabase.ref,project:host.id,origin,...(hostKey()==='vercel'?{team:host.team_id}:{account:host.account_id})};
    const result=await post('prepare',{selection,approve_preparation:true});
    if(result.state!=='prepared')throw new Error();
    prepared=true;
    $('publish-consent').checked=false;$('netlify-word').value='';
    setStatus('Projetos preparados. Confira o destino antes de autorizar a publicação.');
    updateReview();
  }catch{setStatus('Não foi possível preparar estes projetos. Nenhum sucesso foi confirmado; confira a seleção e tente novamente.');$('prepare').disabled=false;}
}

async function recover(){
  const supabase=chosen(supabaseSelect,projectList('supabase')),host=chosen(hostSelect,projectList(hostKey())),origin=validOrigin($('origin').value);
  if(!supabase||!host||!origin||origin!==validOrigin(host.origin)){setStatus('Confira seus projetos e o domínio HTTPS autorizado.');return;}
  $('recover').disabled=true;setStatus('Verificando a instalação existente e recuperando sua sessão…');
  try{
    const selection={provider:hostKey(),ref:supabase.ref,project:host.id,origin,...(hostKey()==='vercel'?{team:host.team_id}:{account:host.account_id})};
    const result=await post('recover',{selection,approve_recovery:true});
    if(result.state!=='recovered')throw new Error();
    sessionStorage.removeItem('n2setup_request');request=null;
    setStatus('Sessão recuperada. Volte ao Studio para concluir a conexão.');
    $('authorization').hidden=true;$('resources-step').hidden=true;$('prepare-step').hidden=true;
  }catch{setStatus('Não foi possível confirmar esta instalação e seu proprietário. Nenhum dado foi alterado.');$('recover').disabled=false;}
}

async function publish(){
  const host=chosen(hostSelect,projectList(hostKey())),origin=validOrigin($('origin').value);
  if(!prepared||!host||!origin||hostKey()==='netlify'&&$('netlify-word').value!=='PUBLICAR'||hostKey()==='vercel'&&!$('publish-consent').checked){setStatus('Revise e confirme o projeto e o domínio para continuar.');return;}
  $('publish').disabled=true;setStatus('Enviando a publicação solicitada…');
  try{
    const approval=hostKey()==='vercel'?{deploy:true,project:host.id,name:host.name}:{word:'PUBLICAR',site:host.id};
    const result=await post('publish',{approval});
    if(result.state!=='submitted')throw new Error();
    sessionStorage.removeItem('n2setup_request');request=null;
    setStatus('Publicação solicitada para o projeto e domínio confirmados. Volte ao Studio para concluir a conexão e testar a sincronização.');
    $('authorization').hidden=true;$('resources-step').hidden=true;$('prepare-step').hidden=true;
  }catch{setStatus('A publicação não foi confirmada. Confira o projeto e tente novamente.');$('publish').disabled=false;}
}

hostProvider.addEventListener('change',()=>{
  if(resources)fillSelect(hostSelect,projectList(hostKey()),'Selecione um projeto de hospedagem',p=>`${p.name} · ${p.id}`);
  $('origin').value='';prepared=false;updateSteps();
});
$('supabase-auth').addEventListener('click',()=>connectProvider('supabase'));
$('host-auth').addEventListener('click',()=>connectProvider(hostKey()));
$('load-projects').addEventListener('click',loadResources);
supabaseSelect.addEventListener('change',updateReview);hostSelect.addEventListener('change',()=>{$('origin').value='';prepared=false;updateReview();});
$('origin').addEventListener('input',()=>{prepared=false;updateReview();});
$('prepare').addEventListener('click',prepare);
$('recover').addEventListener('click',recover);
$('publish-consent').addEventListener('change',updateReview);$('netlify-word').addEventListener('input',updateReview);
$('publish').addEventListener('click',publish);

async function start(){
  try{
    const stored=JSON.parse(sessionStorage.getItem('n2setup_request')||'null');
    request=typeof requestFromUrl==='string'&&/^[A-Za-z0-9_-]{43}$/.test(requestFromUrl)?requestFromUrl:
      stored&&Date.now()<stored.expires_at&&/^[A-Za-z0-9_-]{43}$/.test(stored.request)?stored.request:null;
    if(!request){setStatus('Abra a conexão pelo Studio para continuar.');return;}
    sessionStorage.setItem('n2setup_request',JSON.stringify({request,expires_at:Date.now()+600000}));
    const session=await post('session',{request});
    providers=Object.fromEntries(knownProviders.map(provider=>[provider,session.providers?.[provider]===true]));
    authorized=Array.isArray(session.authorized)?session.authorized.filter(provider=>knownProviders.includes(provider)):[];
    $('authorization').hidden=false;
    const connected=query.get('connected');
    if(knownProviders.includes(connected)&&authorized.includes(connected))setStatus(`Conta ${connected} autorizada. Continue escolhendo os projetos desta instalação.`);
    else if(query.get('error')==='connection')setStatus('A autorização não foi concluída. Você pode tentar novamente.');
    else setStatus('Autorize as contas que pertencem ao dono desta instalação.');
    updateSteps();
  }catch{
    sessionStorage.removeItem('n2setup_request');request=null;
    setStatus('Pedido expirado ou configuração indisponível. Volte ao Studio e tente novamente.');
  }
}
start();
