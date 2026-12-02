'use strict';
const $=id=>document.getElementById(id);
const token=location.pathname.split('/')[2];
const base='/api/view/'+encodeURIComponent(token);
const video=$('video');let metadata=null,stamp=0,sequence=0,lastProgress=0;
const clock=seconds=>`${Math.floor(seconds/60).toString().padStart(2,'0')}:${Math.floor(seconds%60).toString().padStart(2,'0')}`;
async function api(path='',data){
  const response=await fetch(base+path,{method:data?'POST':'GET',headers:data?{'Content-Type':'application/json'}:{},body:data?JSON.stringify(data):undefined,credentials:'same-origin',cache:'no-store'});
  const value=await response.json();if(!response.ok){const error=new Error(value.error||'Falha ao conectar.');error.status=response.status;throw error;}return value;
}
function commentCard(comment){
  const card=document.createElement('div');card.className='comment-card';
  const time=document.createElement('button');time.className='timecode';time.type='button';time.textContent=clock(comment.at);time.setAttribute('aria-label','Ir para '+clock(comment.at));time.addEventListener('click',()=>{video.currentTime=comment.at;video.focus();});
  const author=document.createElement('strong');author.textContent=comment.author;
  const text=document.createElement('p');text.textContent=comment.text;
  card.append(time,author,text);return card;
}
function renderComments(comments){$('comments').replaceChildren();if(!comments.length){const empty=document.createElement('p');empty.className='empty';empty.textContent='Sua primeira resposta pode começar aqui.';$('comments').append(empty);}else comments.forEach(comment=>$('comments').append(commentCard(comment)));}
function gate(title,message,unlock=false){$('content').hidden=true;$('gate').hidden=false;$('gate-title').textContent=title;$('gate-message').textContent=message;$('unlock').hidden=!unlock;}
async function load(){
  try{
    metadata=await api();$('gate').hidden=true;$('content').hidden=false;
    document.title=metadata.title+' · N² Squad';
    for(const key of ['title','student','professional','message'])$(key).textContent=metadata[key];
    if(!metadata.message)$('message').textContent='Assista no seu ritmo e deixe sua resposta ao lado.';
    $('demo').hidden=!metadata.demo;$('initials').textContent=metadata.professional.split(' ').slice(0,2).map(n=>n[0]).join('');
    $('duration').textContent=clock(metadata.duration)+' de orientação';$('expiry').textContent='Acesso até '+new Date(metadata.expires*1000).toLocaleDateString('pt-BR');
    video.poster=base+'/cover';video.src=base+'/video';renderComments(metadata.comments);
  }catch(error){if(error.status===401)gate('Um vídeo reservado para você',error.message,true);else gate('Não foi possível abrir o vídeo',error.message);}
}
$('unlock').addEventListener('submit',async event=>{event.preventDefault();const button=event.submitter;button.disabled=true;try{await api('/unlock',{password:$('password').value});$('password').value='';await load();}catch(error){$('gate-message').textContent=error.message;}finally{button.disabled=false;}});
$('speed').addEventListener('change',()=>video.playbackRate=Number($('speed').value));
$('fullscreen').addEventListener('click',async()=>{try{if(video.requestFullscreen)await video.requestFullscreen();else if(video.webkitEnterFullscreen)video.webkitEnterFullscreen();else throw new Error();}catch{$('player-error').hidden=false;$('player-error').firstChild.textContent='Use o controle de tela cheia do player. ';}});
video.addEventListener('error',()=>{$('player-error').hidden=false;});
$('retry-video').addEventListener('click',async()=>{$('player-error').hidden=true;await load();});
$('stamp').addEventListener('click',()=>{stamp=Math.min(video.currentTime||0,metadata.duration);$('stamp').textContent=clock(stamp);});
video.addEventListener('timeupdate',()=>{if(document.activeElement!==$('comment')&&!$('comment').value){stamp=video.currentTime;$('stamp').textContent=clock(stamp);}if(Date.now()-lastProgress>15000&&!video.paused&&!video.seeking&&document.visibilityState==='visible'){lastProgress=Date.now();track('progress');}});
$('comment-form').addEventListener('submit',async event=>{
  event.preventDefault();$('send').disabled=true;$('comment-status').textContent='Salvando sua resposta…';
  try{await api('/comments',{author:$('author').value,text:$('comment').value,at:stamp});$('comment').value='';$('comment-status').textContent='Resposta salva.';const updated=await api();renderComments(updated.comments);}
  catch(error){$('comment-status').textContent=error.message+' Sua resposta continua no campo para tentar novamente.';}
  finally{$('send').disabled=false;}
});
async function track(kind){
  if(!$('consent').checked||!metadata)return;
  try{await api('/events',{consent:true,seq:sequence++,kind,at:Math.min(video.currentTime||0,metadata.duration)});$('tracking-status').textContent='Evento de reprodução registrado nesta sessão anônima.';}
  catch{$('tracking-status').textContent='Não foi possível registrar o evento de reprodução.';}
}
$('consent').addEventListener('change',()=>{$('tracking-status').textContent=$('consent').checked?'Registro autorizado para os próximos eventos desta sessão.':'Próximos eventos não serão registrados. Os anteriores seguem a retenção de 30 dias.';});
video.addEventListener('play',()=>track('play'));video.addEventListener('ended',()=>track('ended'));load();
