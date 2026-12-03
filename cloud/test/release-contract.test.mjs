import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const [cloud, isolation] = await Promise.all([
  readFile(new URL('../../docs/NUVEM.md', import.meta.url), 'utf8'),
  readFile(new URL('../../docs/ISOLAMENTO.md', import.meta.url), 'utf8'),
]);

test('release docs describe per-owner setup without obsolete account or broker blockers', () => {
  assert.match(cloud, /Não há cadastro separado por e-mail e senha no Studio/);
  assert.match(cloud, /não oferece assistente de conexão com Supabase ou Vercel/);
  assert.doesNotMatch(cloud, /após login do produto, a seleção lista projetos/i);
  assert.doesNotMatch(cloud, /uma conta do produto confirmada/i);
  assert.doesNotMatch(isolation, /Não há broker central implementado/i);
  assert.doesNotMatch(isolation, /e-mail de suporte/i);
  assert.match(isolation, /HTTP 409 antes de migrações/);
  assert.match(isolation, /testes locais simulam OAuth/);
});

 test('desktop leaves provider provisioning to the installation agent',async()=>{const source=await readFile(new URL('../../src/cloud.rs',import.meta.url),'utf8');const ui=source.slice(source.indexOf('pub fn ui('),source.indexOf('#[cfg(test)]'));for(const action of ['setup_start','login_start','Conectar minhas contas','Configurar minha nuvem'])assert.equal(ui.includes(action),false);assert.match(ui,/Tentar sincronizar novamente/);assert.match(ui,/Recuperar catálogo/);});
