import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {preview} from '../preview.mjs';

test('local viewer resolves relative assets and serves seekable media without exposing other files',async t=>{
  const server=http.createServer(preview);server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  const base='http://127.0.0.1:'+server.address().port;
  for(const resource of ['/','/demo.jpg','/web/brand.png'])assert.equal((await fetch(base+resource)).status,200,resource);
  const head=await fetch(base+'/demo.mp4',{method:'HEAD'});assert.equal(head.status,200);assert(Number(head.headers.get('content-length'))>32);assert.equal((await head.arrayBuffer()).byteLength,0);
  const original=await readFile(new URL('../../sharing/preview/demo.mp4',import.meta.url));
  const part=await fetch(base+'/demo.mp4',{headers:{Range:'bytes=0-31'}});assert.equal(part.status,206);assert.equal(part.headers.get('content-range'),`bytes 0-31/${original.length}`);assert.deepEqual(Buffer.from(await part.arrayBuffer()),original.subarray(0,32));
  const suffix=await fetch(base+'/demo.mp4',{headers:{Range:'bytes=-16'}});assert.equal(suffix.status,206);assert.deepEqual(Buffer.from(await suffix.arrayBuffer()),original.subarray(-16));
  for(const range of ['bytes=9000000000-','bytes=-0','bytes=31-0','bytes=0-1,4-5'])assert.equal((await fetch(base+'/demo.mp4',{headers:{Range:range}})).status,416,range);
  assert.equal((await fetch(base+'/cloud/backend.env.example')).status,404);
  assert.equal((await fetch(base+'/demo.mp4',{method:'POST'})).status,405);
});
