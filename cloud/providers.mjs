// Management adapters. No account, project or deployment is created on import.
export class PlatformError extends Error { constructor(status, message) { super(message); this.status=status; } }
export async function call(fetcher, url, token, method='GET', body, extra={}) {
  const r=await fetcher(url,{method,headers:{Authorization:`Bearer ${token}`,...(body?{'Content-Type':'application/json'}:{}),...extra},body:body===undefined?undefined:JSON.stringify(body),redirect:'error'});
  if(!r.ok) throw new PlatformError(r.status, r.status===401||r.status===403?'Autorização recusada. Reconecte sua própria conta.':`O provedor respondeu ${r.status}. Tente novamente.`);
  return r.status===204?null:r.json();
}
const part=x=>encodeURIComponent(x);
export class SupabasePlatform {
  constructor(token,fetcher=fetch){this.token=token;this.fetch=fetcher;}
  request(path,method,body){return call(this.fetch,'https://api.supabase.com/v1'+path,this.token,method,body);}
  organizations(){return this.request('/organizations');}
  projects(){return this.request('/projects');}
  create({name,organization_id,region,db_pass},approval){
    if(approval?.create!==true)throw new PlatformError(403,'Criação precisa de confirmação do projeto e limites.');
    return this.request('/projects','POST',{name,organization_id,region,db_pass});
  }
  query(ref,query){return this.request(`/projects/${part(ref)}/database/query`,'POST',{query});}
  async migrate(ref,sql){return this.query(ref,sql);}
  keys(ref){return this.request(`/projects/${part(ref)}/api-keys?reveal=true`);}
  storageConfig(ref){return this.request(`/projects/${part(ref)}/config/storage`);}
}
export class NetlifyPlatform {
  constructor(token,account,fetcher=fetch){this.token=token;this.account=account;this.fetch=fetcher;}
  request(path,method,body){return call(this.fetch,'https://api.netlify.com/api/v1'+path,this.token,method,body);}
  projects(){return this.request('/sites?per_page=100');}
  create(name,approval){if(approval?.create!==true)throw new PlatformError(403,'Confirme o novo site.');return this.request(`/${part(this.account)}/sites`,'POST',{name});}
  async environment(site,values){
    for(const [key,value] of Object.entries(values)){
      const body={key,scopes:['functions'],values:[{context:'all',value}],is_secret:true};
      try{await this.request(`/accounts/${part(this.account)}/env/${part(key)}?site_id=${part(site)}`,'PUT',body);}
      catch(e){if(e.status!==404)throw e;await this.request(`/accounts/${part(this.account)}/env?site_id=${part(site)}`,'POST',[body]);}
    }
  }
  async deploy(site,zip,approval){
    if(approval?.word!=='PUBLICAR'||approval?.site!==site)throw new PlatformError(403,'Netlify exige PUBLICAR e o site indicado.');
    const r=await this.fetch(`https://api.netlify.com/api/v1/sites/${part(site)}/deploys`,{method:'POST',headers:{Authorization:`Bearer ${this.token}`,'Content-Type':'application/zip'},body:zip,redirect:'error'});
    if(!r.ok)throw new PlatformError(r.status,'Deploy recusado pelo Netlify.');return r.json();
  }
  async deployBundle(site,{files,functions},approval){
    if(approval?.word!=='PUBLICAR'||approval?.site!==site)throw new PlatformError(403,'Netlify exige PUBLICAR e o site indicado.');
    const {createHash}=await import('node:crypto');const sums={},fnSums={};
    for(const [name,bytes]of Object.entries(files))sums[name]=createHash('sha1').update(bytes).digest('hex');
    for(const [name,bytes]of Object.entries(functions))fnSums[name]=createHash('sha256').update(bytes).digest('hex');
    const deploy=await this.request(`/sites/${part(site)}/deploys`,'POST',{files:sums,functions:fnSums});
    const upload=async(path,bytes)=>{const r=await this.fetch('https://api.netlify.com/api/v1'+path,{method:'PUT',headers:{Authorization:`Bearer ${this.token}`,'Content-Type':'application/octet-stream'},body:bytes,redirect:'error'});if(!r.ok)throw new PlatformError(r.status,'Envio de artefato interrompido.');};
    for(const [name,bytes]of Object.entries(files))if(deploy.required.includes(sums[name]))await upload(`/deploys/${part(deploy.id)}/files${name}`,bytes);
    for(const [name,bytes]of Object.entries(functions))if(deploy.required_functions.includes(fnSums[name]))await upload(`/deploys/${part(deploy.id)}/functions/${part(name)}`,bytes);
    return this.request(`/deploys/${part(deploy.id)}`);
  }
}
export class VercelPlatform {
  constructor(token,team,fetcher=fetch){this.token=token;this.team=team;this.fetch=fetcher;}
  request(path,method,body){const separator=path.includes('?')?'&':'?';return call(this.fetch,'https://api.vercel.com'+path+(this.team?separator+'teamId='+part(this.team):''),this.token,method,body);}
  projects(){return this.request('/v9/projects?limit=100');}
  domains(project){return this.request(`/v9/projects/${part(project)}/domains`);}
  create(name,approval){if(approval?.create!==true)throw new PlatformError(403,'Confirme o novo projeto.');return this.request('/v10/projects','POST',{name,framework:null});}
  async environment(project,values){return this.request(`/v10/projects/${part(project)}/env?upsert=true`,'POST',Object.entries(values).map(([key,value])=>({key,value,type:'encrypted',target:['production']})));}
  deploy(project,files,approval){if(approval?.deploy!==true||approval?.project!==project)throw new PlatformError(403,'Confirme a publicação e o projeto Vercel.');return this.request('/v13/deployments','POST',{name:approval.name,project,target:'production',files,projectSettings:{framework:null}});}
}
