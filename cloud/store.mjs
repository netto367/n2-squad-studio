import {PlatformError} from './providers.mjs';
export class Store {
  constructor(env,fetcher=fetch){this.env=env;this.fetch=fetcher;}
  async raw(path,{method='GET',body,token,admin=false,headers={}}={}){
    const key=admin?this.env.SUPABASE_SERVICE_ROLE_KEY:this.env.SUPABASE_PUBLISHABLE_KEY;
    const r=await this.fetch(this.env.SUPABASE_URL+path,{method,headers:{apikey:key,Authorization:`Bearer ${admin?key:token||key}`,'Content-Type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body),redirect:'error'});
    if(!r.ok)throw new PlatformError(r.status,r.status===401||r.status===403?'Sua sessão expirou. Entre novamente.':`Falha de armazenamento (${r.status}).`);
    return r.status===204||r.headers.get('content-length')==='0'?null:r.json();
  }
  table(name,query='',options={}){return this.raw('/rest/v1/n2studio_'+name+query,options);}
  rpc(name,body,options={}){return this.raw('/rest/v1/rpc/n2studio_'+name,{...options,method:'POST',body});}
  async user(token){if(!token)throw new PlatformError(401,'Entre pelo site oficial.');return this.raw('/auth/v1/user',{token});}
  async sign(path,expiresIn){const v=await this.raw('/storage/v1/object/sign/n2-studio-v1/'+path,{admin:true,method:'POST',body:{expiresIn}});return this.env.SUPABASE_URL+'/storage/v1'+v.signedURL;}
}
