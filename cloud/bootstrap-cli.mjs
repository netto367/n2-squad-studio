// Distributor entry point. Credentials are read from a private local file,
// never arguments, stdout, frontend bundles or the installed desktop app.
import {readFile,writeFile,stat,mkdir,readdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {SupabasePlatform,NetlifyPlatform,VercelPlatform} from './providers.mjs';
import {prepareBootstrap,publishBootstrap,bootstrapSummary} from './bootstrap.mjs';
import {migration001,migration002} from './migration.mjs';
import {seal,unseal} from './security.mjs';
const args=process.argv.slice(2),flag=n=>args.includes(n),arg=n=>args[args.indexOf(n)+1];
const root=path.dirname(fileURLToPath(import.meta.url));
async function privateJSON(file){const s=await stat(file);if(!s.isFile()||(s.mode&0o077)!==0)throw Error('Use um arquivo local privado, com permissão 0600.');return JSON.parse(await readFile(file,'utf8'));}
try {
  if(!flag('--config'))throw Error('Informe --config /caminho/privado.json. O modo padrão apenas descreve o plano.');
  const config=await privateJSON(path.resolve(arg('--config'))),selection=config.selection;
  const dir=path.resolve(arg('--config')+'.state');await mkdir(dir,{recursive:true,mode:0o700});
  if((await stat(dir)).mode&0o077)throw Error('O diretório de estado precisa de permissão 0700.');
  if(!/^[a-f0-9]{64}$/i.test(config.encryption_key||''))throw Error('Configure uma chave local de cifragem no arquivo privado.');
  const journal={get:async k=>{try{return unseal(await readFile(path.join(dir,Buffer.from(k).toString('hex')),'utf8'),config.encryption_key).value;}catch(e){if(e.code==='ENOENT')return null;throw e;}},set:async(k,value)=>writeFile(path.join(dir,Buffer.from(k).toString('hex')),seal({value},config.encryption_key),{mode:0o600})};
  const supabase=new SupabasePlatform(config.supabase_token),host=selection.provider==='netlify'?new NetlifyPlatform(config.host_token,selection.account):new VercelPlatform(config.host_token,selection.team);
  if(!flag('--prepare')&&!flag('--publish')) {
    console.log(JSON.stringify({state:'plan',selection,network_called:false,requires:['Supabase e hospedagem próprios','--prepare com projeto revisado','publicação explicitamente aprovada']},null,2));
  } else {
    let plan=await journal.get('prepared');
    if(flag('--prepare')&&!plan){plan=await prepareBootstrap({selection,supabase,host,journal,migrations:[{version:1,sql:migration001},{version:2,sql:migration002}],approved:flag('--approve-preparation')});await journal.set('prepared',plan);}
    if(!plan)throw Error('Prepare e revise a instalação antes de publicar.');
    if(!Object.entries(plan.selection).every(([key,value])=>value===selection[key]))throw Error('A seleção mudou. Use outro arquivo de estado para esta instalação.');
    if(flag('--publish')) {
      const files={};async function walk(dir,prefix=''){for(const item of await readdir(dir,{withFileTypes:true})){const name=prefix+item.name;if(item.isDirectory())await walk(path.join(dir,item.name),name+'/');else files[name]=await readFile(path.join(dir,item.name));}}
      const prepared=path.join(root,'prepared',selection.provider);await walk(prepared);
      // Netlify digest paths are public paths; function archives come only from
      // the official functions build, never a static HTML ZIP.
      let artifacts={files};
      if(selection.provider==='netlify') {
        const publicFiles={};for(const [name,data]of Object.entries(files))if(name.startsWith('public/'))publicFiles['/'+name.slice(7)]=data;
        publicFiles['/_redirects']=Buffer.from('/api/* /.netlify/functions/studio/:splat 200\n/watch /index.html 200\n/connect /connect.html 200\n/oauth-netlify /oauth-netlify.html 200\n');
        if(!config.functions_directory)throw Error('Informe functions_directory com ZIPs compilados pelo Netlify.');
        const functions={};for(const item of await readdir(config.functions_directory)){if(item.endsWith('.zip'))functions[item.slice(0,-4)]=await readFile(path.join(config.functions_directory,item));}
        artifacts={files:publicFiles,functions};
      }
      const approval=selection.provider==='netlify'?{word:arg('--word'),site:arg('--site')}:{deploy:flag('--approve-deploy'),project:arg('--project'),name:config.name};
      console.log(JSON.stringify(await publishBootstrap({plan,host,artifacts,approval,journal}),null,2));
    } else console.log(JSON.stringify(bootstrapSummary(plan),null,2));
  }
} catch(error) {
  // Provider response bodies and configuration are deliberately not printed.
  console.error(error.message?.startsWith('Unexpected')?'Arquivo de configuração inválido.':error.message);process.exitCode=1;
}
