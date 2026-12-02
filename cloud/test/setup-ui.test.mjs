import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const source=await readFile(new URL('../web/setup.js',import.meta.url),'utf8');
const html=await readFile(new URL('../web/setup.html',import.meta.url),'utf8');
const ids=['status','authorization','supabase-auth','host-provider','host-auth','auth-status','registration-help','resources-step','load-projects','supabase-project','host-project','origin','domain-hint','prepare-step','review','recover','prepare','publish-review','publish-consent-label','publish-consent','netlify-word-wrap','netlify-word','publish'];
function page({hash='',search='',fetch=async()=>Response.json({providers:{supabase:true,vercel:true,netlify:false},authorized:['supabase','vercel']})}={}){
  const elements=Object.fromEntries(ids.map(id=>[id,{textContent:'',value:id==='host-provider'?'vercel':'',checked:false,hidden:['authorization','resources-step','prepare-step','registration-help','publish-review','publish-consent-label','netlify-word-wrap','publish'].includes(id),disabled:false,handlers:{},children:[],addEventListener(name,handler){this.handlers[name]=handler;},replaceChildren(...items){this.children=items;this.value=items[0]?.value||'';},append(item){this.children.push(item);}}]));
  const values=new Map(),navigations=[],calls=[];
  const sessionStorage={getItem:key=>values.get(key)||null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)};
  const wrappedFetch=async(url,options)=>{calls.push({url,options});return fetch(url,options);};
  const location={hash,search,assign:url=>navigations.push(url)};
  vm.runInNewContext(source,{document:{getElementById:id=>elements[id],createElement:()=>({value:'',textContent:''})},location,URL,URLSearchParams,sessionStorage,Date,fetch:wrappedFetch});
  return {elements,values,navigations,calls};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const request='A'.repeat(43);

test('setup page has no product login and offers explicit existing-install recovery',()=>{
  assert.doesNotMatch(html,/email|password|signup|access_token|service_role/i);
  assert.match(html,/projetos próprios/);
  assert.match(html,/Conectar a instalação existente/);
  assert.match(html,/Digite PUBLICAR/);
  assert.match(html,/<option value="netlify" disabled>/);
  assert.match(html,/supabase\.com\/dashboard\/projects/);
  assert.match(html,/vercel\.com\/dashboard/);
});

test('invalid request does not create a session or trust callback query text',async()=>{
  const {elements,calls}=page({hash:'#request=<img>',search:'?connected=<img>'});
  await tick();
  assert.equal(calls.length,0);
  assert.equal(elements.status.textContent,'Abra a conexão pelo Studio para continuar.');
  assert.doesNotMatch(elements.status.textContent,/<img>/);
});

test('unregistered integrations are disabled and not described as connected',async()=>{
  const {elements}=page({hash:'#request='+request,fetch:async()=>Response.json({providers:{supabase:false,vercel:false,netlify:false},authorized:[]})});
  await tick();
  assert.equal(elements['supabase-auth'].disabled,true);
  assert.equal(elements['host-auth'].disabled,true);
  assert.equal(elements['registration-help'].hidden,false);
  assert.match(elements['auth-status'].textContent,/aguardando autorização/);
});

test('setup session and OAuth use same-origin cookie and reject untrusted redirects',async()=>{
  const {elements,calls,navigations}=page({hash:'#request='+request,fetch:async(url)=>url==='/api/setup/session'?Response.json({providers:{supabase:true,vercel:true,netlify:false},authorized:[]}):Response.json({url:'https://evil.example/authorize'})});
  await tick();
  assert.equal(calls[0].url,'/api/setup/session');
  assert.equal(calls[0].options.credentials,'same-origin');
  await elements['supabase-auth'].handlers.click();
  assert.deepEqual(JSON.parse(calls[1].options.body),{provider:'supabase'});
  assert.deepEqual(navigations,[]);
  assert.match(elements.status.textContent,/Não foi possível iniciar/);
});

test('no project or publish succeeds before visible exact-target approval',async()=>{
  const calls=[];
  const {elements,calls:seen}=page({hash:'#request='+request,fetch:async(url,options={})=>{
    calls.push({url,options});
    if(url==='/api/setup/session')return Response.json({providers:{supabase:true,vercel:true,netlify:false},authorized:['supabase','vercel']});
    if(url==='/api/setup/resources')return Response.json({supabase:[{ref:'private-ref',name:'Own DB',region:'region'}],vercel:[{id:'own-project',name:'Own project',team_id:'own-team',origin:'https://own.example'}],netlify:[]});
    if(url==='/api/setup/prepare')return Response.json({state:'prepared',selection:{}});
    if(url==='/api/setup/publish')return Response.json({state:'submitted'});
    throw Error('unexpected call '+url);
  }});
  await tick();
  await elements['load-projects'].handlers.click();
  elements['supabase-project'].value='0';elements['supabase-project'].handlers.change();
  elements['host-project'].value='0';elements['host-project'].handlers.change();
  elements.origin.value='https://own.example';elements.origin.handlers.input();
  assert.equal(elements.prepare.hidden,false);
  assert.match(elements.review.textContent,/Own DB \(private-ref\).*Own project \(own-project\).*https:\/\/own\.example/);
  await elements.prepare.handlers.click();
  assert.equal(elements['publish-consent-label'].hidden,false);
  assert.equal(elements.publish.hidden,false);
  assert.equal(elements.publish.disabled,true);
  assert.equal(calls.some(call=>call.url==='/api/setup/publish'),false);
  elements['publish-consent'].checked=true;elements['publish-consent'].handlers.change();
  assert.equal(elements.publish.disabled,false);
  await elements.publish.handlers.click();
  assert.deepEqual(JSON.parse(seen.find(call=>call.url==='/api/setup/prepare').options.body).selection,{provider:'vercel',ref:'private-ref',project:'own-project',origin:'https://own.example',team:'own-team'});
  assert.deepEqual(JSON.parse(seen.find(call=>call.url==='/api/setup/publish').options.body),{approval:{deploy:true,project:'own-project',name:'Own project'}});
  assert.match(elements.status.textContent,/Publicação solicitada/);
  assert.equal(elements.authorization.hidden,true);
  assert.equal(JSON.stringify(elements).includes('sb_secret'),false);
});

test('host origin mismatch blocks preparation',async()=>{
  const {elements}=page({hash:'#request='+request,fetch:async url=>url==='/api/setup/session'?Response.json({providers:{supabase:true,vercel:true},authorized:['supabase','vercel']}):Response.json({supabase:[{ref:'ref',name:'DB'}],vercel:[{id:'project',name:'Project',team_id:'team',origin:'https://owned.example'}],netlify:[]})});
  await tick();await elements['load-projects'].handlers.click();
  elements['supabase-project'].value='0';elements['supabase-project'].handlers.change();elements['host-project'].value='0';elements['host-project'].handlers.change();elements.origin.value='https://other.example';elements.origin.handlers.input();
  assert.equal(elements['prepare-step'].hidden,true);
});

test('existing-install recovery requires a visible click and exact selected resources',async()=>{
  const calls=[];
  const {elements}=page({hash:'#request='+request,fetch:async(url,options={})=>{
    calls.push({url,options});
    if(url==='/api/setup/session')return Response.json({providers:{supabase:true,vercel:true},authorized:['supabase','vercel']});
    if(url==='/api/setup/resources')return Response.json({supabase:[{ref:'existing-ref',name:'Existing DB'}],vercel:[{id:'existing-project',name:'Existing Studio',team_id:'team',origin:'https://existing.example'}],netlify:[]});
    if(url==='/api/setup/recover')return Response.json({state:'recovered'});
    throw Error('unexpected call '+url);
  }});
  await tick();await elements['load-projects'].handlers.click();
  elements['supabase-project'].value='0';elements['supabase-project'].handlers.change();elements['host-project'].value='0';elements['host-project'].handlers.change();elements.origin.value='https://existing.example';elements.origin.handlers.input();
  assert.equal(elements.recover.disabled,false);
  assert.equal(calls.some(call=>call.url==='/api/setup/recover'),false);
  await elements.recover.handlers.click();
  const body=JSON.parse(calls.find(call=>call.url==='/api/setup/recover').options.body);
  assert.deepEqual(body,{selection:{provider:'vercel',ref:'existing-ref',project:'existing-project',origin:'https://existing.example',team:'team'},approve_recovery:true});
  assert.match(elements.status.textContent,/Sessão recuperada/);
  assert.equal(elements.authorization.hidden,true);
});
