'use strict';
const $=id=>document.getElementById(id);
const token=location.hash.slice(1)||location.pathname.split('/')[2]||'';
const base=location.hash?'/api/view':'/api/view/'+encodeURIComponent(token);
const video=$('video');let metadata=null,captionTrack=null,captionCues=[],nativeFullscreen=false,sequence=Math.floor(Math.random()*1000000000),lastProgress=0,refreshAt=0,loading=false;
const clock=seconds=>{const value=Number.isFinite(seconds)?Math.max(0,seconds):0;return `${Math.floor(value/60).toString().padStart(2,'0')}:${Math.floor(value%60).toString().padStart(2,'0')}`;};
async function api(path='',data){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
  try{
    const response=await fetch(base+path,{method:data?'POST':'GET',headers:{'X-Share-Token':token,...(data?{'Content-Type':'application/json'}:{})},body:data?JSON.stringify(data):undefined,credentials:'same-origin',cache:'no-store',signal:controller.signal});
    const value=await response.json();if(!response.ok){const error=new Error(value.error||'Não foi possível abrir o vídeo.');error.status=response.status;throw error;}return value;
  }finally{clearTimeout(timer);}
}
function updateCaptions(captions){
  const selector=$('captions'),status=$('captions-status');
  captionCues=Array.isArray(captions?.cues)?captions.cues.slice(0,6000).filter(cue=>cue&&Number.isFinite(cue.start)&&Number.isFinite(cue.end)&&cue.start>=0&&cue.end>cue.start&&typeof cue.text==='string'&&cue.text.length<=1000):[];
  if(!captionCues.length){selector.hidden=true;$('caption-control').hidden=true;status.hidden=false;status.textContent='Legendas indisponíveis para este vídeo.';if(captionTrack)captionTrack.mode='disabled';renderCaption();return;}
  if(!captionTrack)captionTrack=video.addTextTrack('captions','Português','pt');
  captionTrack.mode='hidden';
  while(captionTrack.cues.length)captionTrack.removeCue(captionTrack.cues[0]);
  for(const cue of captionCues){const text=cue.text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');captionTrack.addCue(new VTTCue(cue.start,cue.end,text));}
  captionTrack.mode=selector.value==='off'?'disabled':nativeFullscreen?'showing':'hidden';
  $('caption-overlay').dataset.theme=selector.value==='off'?'black':selector.value;
  selector.hidden=false;$('caption-control').hidden=false;status.hidden=true;status.textContent='';
  renderCaption();
}
function renderCaption(){
  const cue=$('captions').value==='off'?null:captionCues.find(item=>video.currentTime>=item.start&&video.currentTime<item.end);
  $('caption-text').textContent=cue?.text||'';$('caption-overlay').hidden=!cue;
}
$('captions').addEventListener('change',()=>{
  if(captionTrack)captionTrack.mode=$('captions').value==='off'?'disabled':nativeFullscreen?'showing':'hidden';
  $('caption-overlay').dataset.theme=$('captions').value==='off'?'black':$('captions').value;
  renderCaption();
});
function gate(title,message,unlock=false,retry=false){
  video.pause();video.removeAttribute('src');video.load();$('content').hidden=true;$('gate').hidden=false;$('gate-title').textContent=title;$('gate-message').textContent=message;$('unlock').hidden=!unlock;$('retry-page').hidden=!retry;
}
async function load({position=0,resume=false}={}){
  if(loading)return;loading=true;$('retry-video').disabled=true;$('retry-page').disabled=true;
  try{
    if(!token){gate('Link incompleto','Abra o link completo enviado pelo profissional para assistir ao vídeo.');return;}
    metadata=await api();
    document.title=(metadata.title||'Seu vídeo')+' · N² Squad Studio';
    for(const key of ['title','student','professional','message'])$(key).textContent=metadata[key]||'';
    $('demo').hidden=!metadata.demo;$('initials').textContent=(metadata.professional||'N²').trim().split(/\s+/).slice(0,2).map(n=>n[0]).join('');
    $('duration').textContent=clock(metadata.duration);
    updateCaptions(metadata.captions);
    $('expiry').textContent=metadata.expires?'Disponível até '+new Date(metadata.expires*1000).toLocaleDateString('pt-BR'):'';
    $('gate').hidden=true;$('content').hidden=false;$('player-error').hidden=true;
    video.onloadedmetadata=()=>{
      if(position>0)video.currentTime=Math.min(position,Number.isFinite(video.duration)?video.duration:position);
      video.playbackRate=Number($('speed').value);
      renderCaption();
      if(resume)video.play().catch(()=>{});
      video.onloadedmetadata=null;
    };
    video.poster=metadata.cover_url||base+'/cover';video.src=metadata.media_url||base+'/video';video.load();
  }catch(error){
    if(error.status===401)gate('Este vídeo tem senha','Informe a senha recebida para assistir.',true);
    else if(error.status===410||error.status===404)gate('Link indisponível','Este vídeo foi removido ou o prazo de acesso terminou. Peça um novo link ao profissional.');
    else gate('Não foi possível conectar','Confira sua conexão e tente novamente.',false,true);
  }finally{loading=false;$('retry-video').disabled=false;$('retry-page').disabled=false;}
}
$('unlock').addEventListener('submit',async event=>{
  event.preventDefault();$('unlock-button').disabled=true;
  try{await api('/unlock',{password:$('password').value});$('password').value='';await load();}
  catch(error){$('gate-message').textContent=error.status===401?'Senha incorreta. Tente novamente.':'Não foi possível abrir o vídeo. Tente novamente.';}
  finally{$('unlock-button').disabled=false;}
});
$('retry-page').addEventListener('click',()=>load());
$('speed').addEventListener('change',()=>video.playbackRate=Number($('speed').value));
$('fullscreen').addEventListener('click',async()=>{
  try{if($('video-wrap').requestFullscreen)await $('video-wrap').requestFullscreen();else if(video.webkitEnterFullscreen)video.webkitEnterFullscreen();else throw new Error();}
  catch{$('player-error').hidden=false;$('player-error-message').textContent='Use o botão de tela cheia nos controles do vídeo.';}
});
video.addEventListener('webkitbeginfullscreen',()=>{nativeFullscreen=true;if(captionTrack)captionTrack.mode=$('captions').value==='off'?'disabled':'showing';});
video.addEventListener('webkitendfullscreen',()=>{nativeFullscreen=false;if(captionTrack)captionTrack.mode=$('captions').value==='off'?'disabled':'hidden';renderCaption();});
for(const event of ['timeupdate','seeked'])video.addEventListener(event,renderCaption);
document.addEventListener('fullscreenchange',()=>{nativeFullscreen=document.fullscreenElement===video;if(captionTrack)captionTrack.mode=$('captions').value==='off'?'disabled':nativeFullscreen?'showing':'hidden';renderCaption();});
video.addEventListener('error',async()=>{
  if(loading||!metadata)return;
  if(metadata.media_url&&Date.now()-refreshAt>15000){refreshAt=Date.now();await load({position:video.currentTime||0,resume:!video.paused});return;}
  $('player-error-message').textContent='Não foi possível carregar o vídeo.';$('player-error').hidden=false;
});
$('retry-video').addEventListener('click',()=>load({position:video.currentTime||0,resume:!video.paused}));
async function track(kind){
  if(!$('consent').checked||!metadata)return;
  try{await api('/events',{consent:true,seq:sequence++,kind,at:Math.min(video.currentTime||0,metadata.duration)});$('tracking-status').textContent='Preferência aplicada a esta sessão.';}
  catch{$('tracking-status').textContent='Não foi possível registrar a reprodução.';}
}
$('consent').addEventListener('change',()=>{$('tracking-status').textContent=$('consent').checked?'Registro permitido nesta sessão.':'Os próximos eventos não serão registrados.';});
video.addEventListener('timeupdate',()=>{if(Date.now()-lastProgress>15000&&!video.paused&&!video.seeking&&document.visibilityState==='visible'){lastProgress=Date.now();track('progress');}});
video.addEventListener('play',()=>track('play'));video.addEventListener('ended',()=>track('ended'));load();
