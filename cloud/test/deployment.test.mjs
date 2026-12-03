import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {VercelPlatform} from '../providers.mjs';
import vercel from '../vercel/api/studio.mjs';

test('standalone Vercel entrypoint handles Web Requests with its default fetch export',async t=>{
  const old=process.env.PUBLIC_ORIGIN;process.env.PUBLIC_ORIGIN='https://studio.example';
  t.after(()=>{if(old===undefined)delete process.env.PUBLIC_ORIGIN;else process.env.PUBLIC_ORIGIN=old;});
  assert.equal(typeof vercel.fetch,'function');
  const health=await vercel.fetch(new Request('https://studio.example/api/health'));
  assert.equal(health.status,200);assert.equal((await health.json()).product,'n2-studio');
  const denied=await vercel.fetch(new Request('https://studio.example/api/uploads',{method:'POST',body:'{}'}));
  assert.equal(denied.status,401);
  execFileSync(process.execPath,[fileURLToPath(new URL('../package.mjs',import.meta.url))],{stdio:'pipe'});
  const prepared=await import('../prepared/vercel/api/studio.mjs');
  assert.equal(typeof prepared.default.fetch,'function');
  assert.equal((await prepared.default.fetch(new Request('https://studio.example/api/health'))).status,200);
  const config=JSON.parse(await readFile(new URL('../prepared/vercel/vercel.json',import.meta.url)));
  assert(config.rewrites.some(r=>r.source==='/api/:path*'&&r.destination==='/api/studio'));
  const artifacts=(await import('../prepared/vercel/deployment-artifacts.mjs')).default;
  assert.equal(artifacts.netlify,null);
  assert(artifacts.vercel.files['api/studio.mjs']);
  assert.equal(artifacts.vercel.files['deployment-artifacts.mjs'].toString(),'export default null;\n');
  assert(artifacts.vercel.files['setup.mjs']);
  assert(!Object.keys(artifacts.vercel.files).some(name=>name.startsWith('.')||name.endsWith('.env')));
  assert(config.rewrites.some(r=>r.source==='/setup'&&r.destination==='/setup.html'));
});

test('Vercel product credentials are scoped only to the production deployment',async()=>{
  const calls=[];
  const platform=new VercelPlatform('fixture','fixture-team',async(url,options)=>{calls.push({url,options});return Response.json({created:true});});
  await platform.environment('fixture-project',{SUPABASE_SERVICE_ROLE_KEY:'fixture-server-only'});
  assert.equal(calls.length,1);
  const values=JSON.parse(calls[0].options.body);
  assert.deepEqual(values[0].target,['production']);
  assert.equal(values[0].type,'encrypted');
});
