import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const source=await readFile(new URL('../web/connect.js',import.meta.url),'utf8');
const html=await readFile(new URL('../web/connect.html',import.meta.url),'utf8');
function page({hash='',search='',fetch=async()=>Response.json({connection_mode:'platform',installation_ready:true,auth_url:'https://fixture-project.supabase.co',publishable_key:'must-not-render'})}={}){
  const elements=Object.fromEntries(['status','connect','workspace','project'].map(id=>[id,{textContent:'',hidden:['connect','workspace'].includes(id),disabled:false,handlers:{},addEventListener(name,handler){this.handlers[name]=handler;}}]));
  const navigations=[];
  vm.runInNewContext(source,{document:{getElementById:id=>elements[id]},location:{hash,search,assign:url=>navigations.push(url)},URL,URLSearchParams,fetch});
  return {elements,navigations};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('connection page has no product signup or platform management controls',()=>{
  assert.doesNotMatch(html,/signup|email|password|data-provider|projects|prepare/i);
  assert.match(html,/Conectar Supabase/);
  assert.match(html,/role="status" aria-live="polite"/);
});

test('without a device request, page explains how to start in Studio',()=>{
  const {elements,navigations}=page();
  assert.equal(elements.status.textContent,'Para conectar este Mac, volte ao Studio e clique em Conectar nuvem.');
  assert.equal(elements.connect.hidden,true);
  assert.deepEqual(navigations,[]);
});

test('unprepared installation does not offer OAuth or imply success',async()=>{
  const {elements,navigations}=page({hash:'#request=opaque-request',fetch:async()=>Response.json({connection_mode:'platform',installation_ready:false})});
  await tick();
  assert.equal(elements.connect.hidden,true);
  assert.match(elements.status.textContent,/ainda está sendo preparada/);
  assert.deepEqual(navigations,[]);
});

test('ready installation starts OAuth with the device request and redirects only to Supabase',async()=>{
  const calls=[];
  const {elements,navigations}=page({hash:'#request=device-request',fetch:async(url,options)=>{
    calls.push({url,options});
    return url==='/api/health'?Response.json({connection_mode:'platform',installation_ready:true,auth_url:'https://exampleprojectref.supabase.co',publishable_key:'never-render-this'}):Response.json({url:'https://api.supabase.com/v1/oauth/authorize?state=fixture'});
  }});
  await tick();
  assert.equal(elements.connect.hidden,false);
  await elements.connect.handlers.click();
  assert.equal(calls.length,2);
  assert.equal(calls[1].options.credentials,'same-origin');
  assert.deepEqual(JSON.parse(calls[1].options.body),{request:'device-request'});
  assert.deepEqual(navigations,['https://api.supabase.com/v1/oauth/authorize?state=fixture']);
  assert.equal(elements.workspace.hidden,false);
  assert.equal(elements.project.textContent,'Projeto desta instalação: exampleprojectref');
  assert.doesNotMatch(JSON.stringify(elements),/never-render-this/);
});

test('OAuth failure stays readable and does not accept an arbitrary redirect',async()=>{
  const {elements,navigations}=page({hash:'#request=device-request',fetch:async url=>url==='/api/health'?Response.json({connection_mode:'platform',installation_ready:true,auth_url:'https://fixture-project.supabase.co'}):Response.json({url:'https://evil.example/steal'})});
  await tick();
  await elements.connect.handlers.click();
  assert.deepEqual(navigations,[]);
  assert.equal(elements.connect.disabled,false);
  assert.equal(elements.status.textContent,'Não foi possível iniciar a conexão. Volte ao Studio e tente novamente.');
});

test('foreign or malformed Auth URL is never shown as the configured project',async()=>{
  for(const auth_url of ['https://evil.example','http://fixture-project.supabase.co','https://user:secret@fixture-project.supabase.co','https://fixture-project.supabase.co/untrusted']){
    const {elements,navigations}=page({hash:'#request=device-request',fetch:async()=>Response.json({connection_mode:'platform',installation_ready:true,auth_url,publishable_key:'never-render-this'})});
    await tick();
    assert.equal(elements.workspace.hidden,true,auth_url);
    assert.equal(elements.project.textContent,'',auth_url);
    assert.equal(elements.connect.hidden,true,auth_url);
    assert.match(elements.status.textContent,/confirmar o projeto/);
    assert.deepEqual(navigations,[]);
  }
});

test('OAuth callback success reports completion without requesting account credentials',()=>{
  const {elements}=page({search:'?connected=1',hash:'#request=ignored',fetch:()=>{throw Error('must not call');}});
  assert.equal(elements.status.textContent,'Mac conectado. Volte ao aplicativo. A sincronização continua automaticamente.');
  assert.equal(elements.connect.hidden,true);
});
