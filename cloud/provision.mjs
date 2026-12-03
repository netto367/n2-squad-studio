import {hash} from './security.mjs';
// Durable journal supplied by the integration backend. No credentials in journal.
export async function provision({platform,ref,migrations,journal,approved}){
  if(!approved)throw new Error('Revise o projeto e confirme a preparação primeiro.');
  const projects=await platform.projects();
  if(!projects.some(p=>p.id===ref))throw new Error('Projeto fora da conta autorizada.');
  for(const migration of migrations){
    const checksum=hash(migration.sql),key=ref+':'+migration.version;
    const previous=await journal.get(key);
    if(previous&&previous!==checksum)throw new Error('Migração alterada após aplicação.');
    if(!previous){await platform.migrate(ref,migration.sql);await journal.set(key,checksum);}
  }
  return {prepared:true,ref,versions:migrations.map(m=>m.version),connected:false};
}
