'use strict';
const $=id=>document.getElementById(id);
const status=$('status'),button=$('connect');
const workspace=$('workspace'),project=$('project');
const request=new URLSearchParams(location.hash.slice(1)).get('request');
const connected=new URLSearchParams(location.search).get('connected')==='1';

function projectRef(value){
  try{
    const url=new URL(value);
    const match=/^([a-z0-9-]+)\.supabase\.co$/.exec(url.hostname);
    return url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&url.pathname==='/'&&!url.search&&!url.hash?match?.[1]:null;
  }catch{return null;}
}

if(connected){
  status.textContent='Mac conectado. Volte ao aplicativo. A sincronização continua automaticamente.';
}else if(!request){
  status.textContent='Para conectar este Mac, volte ao Studio e clique em Conectar nuvem.';
}else{
  fetch('/api/health',{cache:'no-store'}).then(async response=>{
    if(!response.ok)throw new Error();
    const health=await response.json();
    if(health.connection_mode!=='platform'||health.installation_ready!==true){
      status.textContent='A conexão ainda está sendo preparada. Tente novamente mais tarde.';
      return;
    }
    const ref=projectRef(health.auth_url);
    if(!ref){status.textContent='Não foi possível confirmar o projeto desta instalação.';return;}
    project.textContent='Projeto desta instalação: '+ref;
    workspace.hidden=false;
    status.textContent='Conecte a conta Supabase para autorizar este Studio.';
    button.hidden=false;
  }).catch(()=>{status.textContent='Não foi possível verificar a conexão. Tente novamente mais tarde.';});
}

button.addEventListener('click',async()=>{
  button.disabled=true;
  status.textContent='Abrindo o Supabase…';
  try{
    const response=await fetch('/api/installation/start',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({request}),credentials:'same-origin',cache:'no-store'});
    if(!response.ok)throw new Error();
    const result=await response.json(),target=new URL(result.url);
    if(target.origin!=='https://api.supabase.com'||target.pathname!=='/v1/oauth/authorize')throw new Error();
    location.assign(target.href);
  }catch{
    button.disabled=false;
    status.textContent='Não foi possível iniciar a conexão. Volte ao Studio e tente novamente.';
  }
});
