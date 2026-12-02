import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const [cloud, isolation] = await Promise.all([
  readFile(new URL('../../docs/NUVEM.md', import.meta.url), 'utf8'),
  readFile(new URL('../../docs/ISOLAMENTO.md', import.meta.url), 'utf8'),
]);

test('release docs describe per-owner setup without obsolete account or broker blockers', () => {
  assert.match(cloud, /Não há cadastro separado por e-mail e senha no Studio/);
  assert.match(cloud, /tela de configuração usa `\/api\/setup\/\*`/);
  assert.doesNotMatch(cloud, /após login do produto, a seleção lista projetos/i);
  assert.doesNotMatch(cloud, /uma conta do produto confirmada/i);
  assert.doesNotMatch(isolation, /Não há broker central implementado/i);
  assert.doesNotMatch(isolation, /e-mail de suporte/i);
  assert.match(isolation, /HTTP 409 antes de migrações/);
  assert.match(isolation, /testes locais simulam OAuth/);
});
