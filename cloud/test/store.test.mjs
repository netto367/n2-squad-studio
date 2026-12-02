import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../store.mjs';

test('user validation keeps the opaque publishable key separate from the Auth JWT',async()=>{
  const calls=[],store=new Store({SUPABASE_URL:'https://fixture.supabase.co',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture',SUPABASE_SERVICE_ROLE_KEY:'sb_secret_fixture'},async(url,options)=>{calls.push({url,options});return Response.json({id:'fixture-user'});});
  assert.deepEqual(await store.user('user-access-jwt'),{id:'fixture-user'});
  assert.equal(calls[0].url,'https://fixture.supabase.co/auth/v1/user');
  assert.equal(calls[0].options.headers.apikey,'sb_publishable_fixture');
  assert.equal(calls[0].options.headers.Authorization,'Bearer user-access-jwt');
});

test('server Storage calls use the opaque secret key and never a product-user JWT',async()=>{
  const calls=[],store=new Store({SUPABASE_URL:'https://fixture.supabase.co',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture',SUPABASE_SERVICE_ROLE_KEY:'sb_secret_fixture'},async(url,options)=>{calls.push({url,options});return Response.json({signedURL:'/object/sign/fixture'});});
  assert.equal(await store.sign('owner/recording/video.mp4',60),'https://fixture.supabase.co/storage/v1/object/sign/fixture');
  assert.equal(calls[0].url,'https://fixture.supabase.co/storage/v1/object/sign/n2-studio-v1/owner/recording/video.mp4');
  assert.equal(calls[0].options.headers.apikey,'sb_secret_fixture');
  assert.equal(calls[0].options.headers.Authorization,'Bearer sb_secret_fixture');
});
