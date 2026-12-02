// Build two independent source bundles. Never calls a provider or deploys.
import {mkdir,copyFile,readFile,writeFile,cp,rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
const root=path.dirname(fileURLToPath(import.meta.url));
await writeFile(path.join(root,'migration.mjs'),(await Promise.all(['001_studio','002_refresh'].map(async(name,i)=>'export const migration00'+(i+1)+'='+JSON.stringify(await readFile(path.join(root,'migrations/'+name+'.sql'),'utf8'))+';'))).join('\n')+'\n');
for(const provider of ['netlify','vercel']){
  const out=path.join(root,'prepared',provider);await mkdir(out,{recursive:true});
  if(provider==='vercel')for(const name of ['index.html','viewer.css','viewer.js','brand.png','connect.html','connect.js','oauth-netlify.html','oauth-netlify.js'])await rm(path.join(out,name),{force:true});
  const publicDir=path.join(out,'public');await mkdir(publicDir,{recursive:true});
  for(const file of ['api.mjs','connection.mjs','setup.mjs','deployment-artifacts.mjs','store.mjs','security.mjs','providers.mjs','oauth.mjs','provision.mjs','integrations.mjs','bootstrap.mjs','migration.mjs','package.json'])await copyFile(path.join(root,file),path.join(out,file));
  for(const file of ['index.html','viewer.css','viewer.js','brand.png'])await copyFile(path.join(root,'../sharing/web',file),path.join(publicDir,file));
  let html=await readFile(path.join(publicDir,'index.html'),'utf8');html=html.replace(/<div class="local-note">.*?<\/div>/,'');await writeFile(path.join(publicDir,'index.html'),html);
  let js=await readFile(path.join(publicDir,'viewer.js'),'utf8');
  js=js.replace('sequence=0,','sequence=Math.floor(Math.random()*1000000000),');
  js=js.replace("const token=location.pathname.split('/')[2];","const token=location.hash.slice(1);").replace("const base='/api/view/'+encodeURIComponent(token);","const base='/api/view';");
  js=js.replace("headers:data?{'Content-Type':'application/json'}:{}","headers:{'X-Share-Token':token,...(data?{'Content-Type':'application/json'}:{})}");
  js=js.replace("video.poster=base+'/cover';video.src=base+'/video';","video.poster=metadata.cover_url;video.src=metadata.media_url;");
  js=js.replace("const updated=await api();renderComments(updated.comments);","const updated=await api();renderComments(updated.comments);");
  // Renew authorization after a signed URL expires; preserve viewing position.
  js=js.replace("await load();});\n$('stamp')","const position=video.currentTime||0;await load();video.addEventListener('loadedmetadata',()=>{video.currentTime=position;},{once:true});});\n$('stamp')");
  await writeFile(path.join(publicDir,'viewer.js'),js);await cp(path.join(root,'web'),publicDir,{recursive:true});
  if(provider==='netlify'){
    await cp(path.join(root,'netlify'),path.join(out,'netlify'),{recursive:true});await copyFile(path.join(root,'netlify.toml'),path.join(out,'netlify.toml'));
    // Function source lives two directories below the packaged root.
  }else{
    await mkdir(path.join(out,'api'),{recursive:true});
    // The source and prepared standalone entrypoint share Vercel's fetch contract.
    const entry=await readFile(path.join(root,'vercel/api/studio.mjs'),'utf8');
    await writeFile(path.join(out,'api/studio.mjs'),entry.replace("'../../api.mjs'","'../api.mjs'"));
    await copyFile(path.join(root,'vercel.json'),path.join(out,'vercel.json'));
  }
}
// Child deployments never carry broker credentials or recursively provision others.
const child=path.join(root,'prepared','vercel');
const encoded={};
async function collect(dir,prefix='') {
  const entries=await (await import('node:fs/promises')).readdir(dir,{withFileTypes:true});
  for(const entry of entries.sort((a,b)=>a.name.localeCompare(b.name))) {
    const name=prefix+entry.name;
    if(entry.name.startsWith('.'))continue;
    if(entry.isDirectory())await collect(path.join(dir,entry.name),name+'/');
    else encoded[name]=(name==='deployment-artifacts.mjs'?Buffer.from('export default null;\n'):await readFile(path.join(dir,entry.name))).toString('base64');
  }
}
await collect(child);
const source='const encoded='+JSON.stringify(encoded)+';\nexport default {vercel:{files:Object.fromEntries(Object.entries(encoded).map(([name,data])=>[name,Buffer.from(data,"base64")]))},netlify:null};\n';
for(const provider of ['netlify','vercel'])await writeFile(path.join(root,'prepared',provider,'deployment-artifacts.mjs'),source);
console.log('Prepared isolated child deployment and provider source packages locally. No deployment.');
