import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const source=await readFile(new URL('../../sharing/web/viewer.js',import.meta.url),'utf8');
const html=await readFile(new URL('../../sharing/web/index.html',import.meta.url),'utf8');
const metadata={title:'Treino <seguro>',student:'Ana',professional:'Profissional Teste',message:'Orientação',duration:120,expires:2000000000,media_url:'https://storage.example/video?signature=ficticia',cover_url:'https://storage.example/cover'};
async function page({hash='#share-fixture',pathname='/watch/local-fixture',fetcher=async()=>Response.json(metadata)}={}){
 const calls=[],elements=new Map();
 class Element{
  constructor(){this.hidden=false;this.textContent='';this.value='';this.disabled=false;this.checked=false;this.paused=true;this.currentTime=0;this.duration=120;this.listeners=new Map();}
  addEventListener(name,fn){const list=this.listeners.get(name)||[];list.push(fn);this.listeners.set(name,list);}
  async fire(name,event={preventDefault(){}}){for(const fn of this.listeners.get(name)||[])await fn(event);}
  pause(){this.paused=true;} async play(){this.paused=false;}
  removeAttribute(name){delete this[name];}
  load(){if(this.src)queueMicrotask(()=>this.onloadedmetadata?.());}
 }
 for(const match of html.matchAll(/id="([^"]+)"/g))elements.set(match[1],new Element());
 elements.get('speed').value='1';elements.get('content').hidden=true;
 const context=vm.createContext({document:{getElementById:id=>{assert.ok(elements.has(id),`Missing element ${id}`);return elements.get(id);},visibilityState:'visible',title:''},location:{hash,pathname},fetch:async(url,options)=>{calls.push({url,options});return fetcher(url,options);},AbortController,setTimeout,clearTimeout,Date,Number,Math,Error,encodeURIComponent,console});
 vm.runInContext(source,context);await new Promise(resolve=>setImmediate(resolve));
 return {elements,calls,video:elements.get('video')};
}
test('viewer removes conversation, uses inline native mobile controls and a labeled password form',()=>{
 for(const text of ['comment-form','Ficou alguma dúvida','A CONVERSA CONTINUA','SEU ACOMPANHAMENTO, MAIS PERTO'])assert.equal(html.includes(text),false);
 assert.match(html,/<video[^>]+controls playsinline/);assert.match(html,/viewport-fit=cover/);assert.match(html,/<label for="password">/);
});
test('cloud viewer sends capability only in header and renders metadata as text',async()=>{
 const {elements,calls,video}=await page();assert.equal(calls[0].url,'/api/view');assert.equal(calls[0].options.headers['X-Share-Token'],'share-fixture');
 assert.equal(video.src,metadata.media_url);assert.equal(elements.get('title').textContent,metadata.title);assert.equal(elements.get('content').hidden,false);assert.equal(elements.get('gate').hidden,true);assert.equal(calls.length,1);
});
test('local viewer keeps its path-based media protocol',async()=>{
 const {calls,video}=await page({hash:'',fetcher:async()=>Response.json({...metadata,media_url:null,cover_url:null})});
 assert.equal(calls[0].url,'/api/view/local-fixture');assert.equal(video.src,'/api/view/local-fixture/video');
});
test('password failure retains the entered password and permits a successful retry',async()=>{
 let unlocked=false;const {elements}=await page({fetcher:async(url,options)=>{
  if(url.endsWith('/unlock')){if(JSON.parse(options.body).password==='correct'){unlocked=true;return Response.json({unlocked:true});}return Response.json({error:'Senha incorreta'},{status:401});}
  return unlocked?Response.json(metadata):Response.json({error:'Senha necessária'},{status:401});
 }});
 assert.equal(elements.get('unlock').hidden,false);elements.get('password').value='wrong';await elements.get('unlock').fire('submit');assert.equal(elements.get('password').value,'wrong');assert.equal(elements.get('unlock-button').disabled,false);
 elements.get('password').value='correct';await elements.get('unlock').fire('submit');assert.equal(elements.get('password').value,'');assert.equal(elements.get('content').hidden,false);
});
test('expired links pause and clear media; network failures offer retry',async()=>{
 for(const status of [404,410,503]){
  const {elements,video}=await page({fetcher:async()=>Response.json({error:'indisponível'},{status})});
  assert.equal(elements.get('content').hidden,true);assert.equal(video.paused,true);assert.equal(video.src,undefined);assert.equal(elements.get('retry-page').hidden,status!==503);
 }
});
test('media renewal keeps position and playback rate; telemetry remains opt-in',async()=>{
 const {elements,video,calls}=await page();video.currentTime=48;video.paused=false;elements.get('speed').value='1.5';await video.fire('error');await new Promise(resolve=>setImmediate(resolve));
 assert.equal(video.currentTime,48);assert.equal(video.playbackRate,1.5);assert.equal(video.paused,false);assert.equal(calls.length,2);
 await video.fire('play');assert.equal(calls.length,2);
 elements.get('consent').checked=true;await video.fire('play');assert.equal(calls[2].url,'/api/view/events');assert.equal(JSON.parse(calls[2].options.body).consent,true);
});
test('fullscreen falls back to the iPhone native media API',async()=>{
 const {elements,video}=await page();let entered=false;video.webkitEnterFullscreen=()=>{entered=true;};await elements.get('fullscreen').fire('click');assert.equal(entered,true);
});

test('incomplete link explains missing access without a network request',async()=>{const {elements,calls}=await page({hash:'',pathname:'/watch'});assert.equal(calls.length,0);assert.equal(elements.get('gate-title').textContent,'Link incompleto');assert.equal(elements.get('content').hidden,true);});
