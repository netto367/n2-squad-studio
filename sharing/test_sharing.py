import hashlib
import io
from types import SimpleNamespace
import http.client
import json
import os
import socket
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from http.cookies import SimpleCookie
sys.path.insert(0,str(Path(__file__).parent))
from server import LocalServer, Store, Handler, tool

class MemorySocket:
    def __init__(self, incoming):
        self.incoming=io.BytesIO(incoming);self.outgoing=io.BytesIO()
    def makefile(self, *args):return self.incoming
    def sendall(self, data):self.outgoing.write(data)
    def settimeout(self, timeout):pass


class BodyDeadlineTest(unittest.TestCase):
    def handler(self, body):
        handler=Handler.__new__(Handler)
        handler.rfile=io.BytesIO(body)
        handler.connection=MemorySocket(b'')
        handler.server=SimpleNamespace(read_timeout=30)
        return handler

    def test_eof_is_malformed_body(self):
        with self.assertRaises(ValueError):
            list(self.handler(b'bad').body_chunks(8,30))

    def test_deadline_is_not_reset_by_progress(self):
        handler=self.handler(b'abc')
        handler.rfile=SimpleNamespace(read1=lambda size:b'a')
        with patch('server.time.monotonic',side_effect=[0,.1,.6]):
            chunks=handler.body_chunks(3,.5)
            self.assertEqual(next(chunks),b'a')
            with self.assertRaises(TimeoutError):next(chunks)

    def test_socket_idle_timeout_propagates(self):
        handler=self.handler(b'')
        with patch.object(handler.rfile,'read1',side_effect=TimeoutError):
            with self.assertRaises(TimeoutError):list(handler.body_chunks(8,30))

    def test_python39_socket_timeout_is_normalized(self):
        handler=self.handler(b'')
        with patch.object(handler.rfile,'read1',side_effect=socket.timeout('timed out')):
            with self.assertRaises(TimeoutError):list(handler.body_chunks(8,30))

class SharingTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp=tempfile.TemporaryDirectory(prefix='n2-share-tests-');cls.root=Path(cls.temp.name)
        cls.http=os.environ.get('N2_SHARING_TEST_HTTP')=='1'
        if cls.http:
            cls.server=LocalServer(cls.root/'private','test-admin-only')
            cls.thread=threading.Thread(target=cls.server.serve_forever,daemon=True);cls.thread.start()
            cls.port=cls.server.server_port
        else:
            # Run the actual HTTP handlers on byte streams when a sandbox forbids bind().
            # This validates protocol/application logic, not an OS TCP connection.
            cls.port=13219
            cls.server=SimpleNamespace(store=Store(cls.root/'private'),key='test-admin-only',origin='http://127.0.0.1:13219',read_timeout=30,body_timeout=300)
        cls.source=cls.root/'source.mov'
        subprocess.run([tool('ffmpeg'),'-v','error','-f','lavfi','-i','color=c=0x341727:s=320x180:r=12','-t','1','-c:v','libx264','-pix_fmt','yuv420p',str(cls.source)],check=True)
        cls.source_hash=hashlib.sha256(cls.source.read_bytes()).hexdigest()

    @classmethod
    def tearDownClass(cls):
        if cls.http:cls.server.shutdown();cls.server.server_close()
        cls.temp.cleanup()

    def call(self,method,path,data=None,admin=False,cookie=None,raw=None,headers=None,half_close=False):
        c=http.client.HTTPConnection('127.0.0.1',self.port,timeout=30)
        h={'Content-Type':'application/json',**(headers or {})}
        if admin:h['Authorization']='Bearer test-admin-only'
        if cookie:h['Cookie']=cookie
        body=raw if raw is not None else json.dumps(data).encode() if data is not None else None
        if self.http:
            c.request(method,path,body,h)
            # EOF tests opt in; incomplete Content-Length alone must leave the
            # write side open so an idle client can really time out.
            if half_close:c.sock.shutdown(socket.SHUT_WR)
            r=c.getresponse()
        else:
            h.setdefault('Host',self.server.origin.split('//')[1])
            if body is not None:h.setdefault('Content-Length',str(len(body)))
            wire=(method+' '+path+' HTTP/1.0\r\n'+''.join(k+': '+v+'\r\n' for k,v in h.items())+'\r\n').encode()+(body or b'')
            sock=MemorySocket(wire);Handler(sock,('127.0.0.1',0),self.server)
            r=http.client.HTTPResponse(MemorySocket(sock.outgoing.getvalue()));r.begin()
        status=r.status;hdr=dict(r.getheaders());body=r.read();c.close()
        return status,hdr,body

    def value(self,*args,**kw):
        status,hdr,body=self.call(*args,**kw);return status,hdr,json.loads(body)

    def upload(self):
        size=self.source.stat().st_size
        status,_,v=self.value('POST','/api/uploads',{'size':size,'title':'Título fictício','student':'Ana fictícia','professional':'Rafael fictício','message':'Feedback de demonstração','demo':True},admin=True)
        self.assertEqual(status,201);uid=v['id']
        status,_,_=self.value('POST',f'/api/uploads/{uid}/share',{'days':1},admin=True)
        self.assertEqual(status,409)
        status,_,v=self.value('PUT',f'/api/uploads/{uid}/content',raw=self.source.read_bytes(),admin=True)
        self.assertEqual(status,202);self.assertEqual(v['received'],size)
        for _ in range(100):
            _,_,v=self.value('GET',f'/api/uploads/{uid}',admin=True)
            if v['state']!='processing':break
            time.sleep(.05)
        self.assertEqual(v['state'],'ready');self.assertGreater(v['duration'],0)
        self.assertEqual(hashlib.sha256(self.source.read_bytes()).hexdigest(),self.source_hash)
        return uid

    def test_lifecycle_protection_comments_privacy_revocation(self):
        uid=self.upload()
        status,_,share=self.value('POST',f'/api/uploads/{uid}/share',{'days':7,'password':'test-pass-123'},admin=True)
        self.assertEqual(status,201);token=share['url'].rsplit('/',1)[1];self.assertEqual(len(token),43)
        base='/api/view/'+token
        self.assertEqual(self.value('GET',base)[0],401)
        self.assertEqual(self.value('GET',base+'/cover')[0],401)
        self.assertEqual(self.value('GET',base+'/video')[0],401)
        self.assertEqual(self.value('POST',base+'/unlock',{'password':'wrong'})[0],401)
        status,hdr,_=self.value('POST',base+'/unlock',{'password':'test-pass-123'})
        self.assertEqual(status,200);cookie=hdr['Set-Cookie'].split(';')[0]
        self.assertIn('HttpOnly',hdr['Set-Cookie']);self.assertIn('SameSite=Strict',hdr['Set-Cookie'])
        status,hdr,meta=self.value('GET',base,cookie=cookie)
        self.assertEqual(status,200);self.assertEqual(meta['comments'],[])
        self.assertEqual(hdr['Cache-Control'],'no-store');self.assertEqual(hdr['Referrer-Policy'],'no-referrer')
        self.assertEqual(self.call('GET',base+'/cover',cookie=cookie)[0],200)
        status,hdr,body=self.call('GET',base+'/video',cookie=cookie,headers={'Range':'bytes=0-31'})
        self.assertEqual(status,206);self.assertEqual(len(body),32);self.assertTrue(hdr['Content-Range'].startswith('bytes 0-31/'))
        self.assertEqual(self.call('GET',base+'/video',cookie=cookie,headers={'Range':'bytes=999999999-'})[0],416)
        self.assertEqual(self.value('POST',base+'/comments',{'author':'Ana','text':'Olá','at':0})[0],401)
        self.assertEqual(self.value('POST',base+'/comments',{'author':'Ana','text':'Dúvida','at':999},cookie=cookie)[0],400)
        self.assertEqual(self.value('POST',base+'/comments',{'author':'Ana <script>','text':'Dúvida aos 0,5s','at':.5},cookie=cookie)[0],201)
        self.assertEqual(self.value('POST',base+'/events',{'consent':False,'seq':0,'kind':'play','at':0},cookie=cookie)[0],400)
        event={'consent':True,'seq':0,'kind':'play','at':.1}
        for _ in range(2):self.assertEqual(self.value('POST',base+'/events',event,cookie=cookie)[0],200)
        _,_,stats=self.value('GET','/api/shares/'+share['id'],admin=True)
        self.assertEqual(stats['anonymous_play_sessions'],1);self.assertEqual(len(stats['comments']),1)
        with self.server.store.db() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM events WHERE share_id=?',(share['id'],)).fetchone()[0],1)
            saved=db.execute('SELECT * FROM shares WHERE id=?',(share['id'],)).fetchone()
            self.assertNotEqual(saved['token_hash'],token);self.assertNotEqual(saved['password'],'test-pass-123')
        self.assertEqual(self.value('POST','/api/shares/'+share['id']+'/revoke',{},admin=True)[0],200)
        for suffix in ['', '/cover','/video']:
            self.assertEqual(self.value('GET',base+suffix,cookie=cookie)[0],404)
        self.assertEqual(self.value('POST',base+'/comments',{'author':'Ana','text':'Dúvida','at':0},cookie=cookie)[0],404)

    def test_auth_host_origin_expiry_and_malformed_inputs(self):
        data={'size':10,'title':'X','student':'Y','professional':'Z'}
        self.assertEqual(self.value('POST','/api/uploads',data)[0],401)
        self.assertEqual(self.value('POST','/api/uploads',data,admin=True,headers={'Origin':'https://example.invalid'})[0],403)
        self.assertEqual(self.value('GET','/api/health',admin=True,headers={'Host':'evil.invalid'})[0],403)
        self.assertEqual(self.value('POST','/api/uploads',dict(data,size=2**32),admin=True)[0],400)
        uid=self.upload();_,_,share=self.value('POST',f'/api/uploads/{uid}/share',{'days':1},admin=True)
        base='/api/view/'+share['url'].rsplit('/',1)[1]
        status,hdr,_=self.value('GET',base);self.assertEqual(status,200)
        cookie=hdr['Set-Cookie'].split(';')[0]
        with self.server.store.db() as db:db.execute('UPDATE shares SET expires=? WHERE id=?',(time.time()-1,share['id']))
        self.assertEqual(self.value('GET',base,cookie=cookie)[0],404)
        self.assertEqual(self.value('GET',base+'/video',cookie=cookie)[0],404)
        self.assertEqual(self.value('GET','/api/view/'+'a'*43)[0],404)
        _,_,partial=self.value('POST','/api/uploads',dict(data,size=8),admin=True)
        self.assertEqual(self.value('PUT','/api/uploads/'+partial['id']+'/content',raw=b'bad',admin=True,headers={'Content-Length':'8'},half_close=True)[0],400)
        self.assertFalse((self.server.store.folder(partial['id'])/'partial').exists())
        self.assertEqual(self.value('GET','/api/uploads/'+partial['id'],admin=True)[2]['state'],'failed')
        self.assertEqual(self.value('POST','/api/uploads',raw=b'{',admin=True,headers={'Content-Length':'8'},half_close=True)[0],400)
        self.assertEqual(self.value('PUT','/api/uploads/'+partial['id']+'/content',raw=b'',admin=True,headers={'Content-Length':'bad'})[0],400)
        self.assertEqual(self.value('POST','/api/uploads',raw=b'broken',admin=True)[0],400)

    def test_timeout_responses_cleanup_and_no_share(self):
        _,_,upload=self.value('POST','/api/uploads',{'size':8,'title':'X','student':'Y','professional':'Z'},admin=True)
        uid=upload['id']
        with patch.object(Handler,'body_chunks',side_effect=TimeoutError):
            status,headers,_=self.value('PUT',f'/api/uploads/{uid}/content',raw=b'notvideo',admin=True)
            self.assertEqual(status,408);self.assertEqual(headers['Connection'],'close')
            self.assertEqual(self.value('POST','/api/uploads',raw=b'{}',admin=True)[0],408)
        folder=self.server.store.folder(uid)
        self.assertFalse((folder/'partial').exists());self.assertFalse((folder/'original').exists())
        self.assertEqual(self.value('GET',f'/api/uploads/{uid}',admin=True)[2]['state'],'failed')
        self.assertEqual(self.value('POST',f'/api/uploads/{uid}/share',{'days':1},admin=True)[0],409)

    @unittest.skipUnless(os.environ.get('N2_SHARING_TEST_HTTP')=='1', 'Requires real TCP sockets')
    def test_body_idle_timeout_and_total_deadline(self):
        server=self.server
        original=(server.read_timeout,server.body_timeout)
        try:
            server.read_timeout=.2;server.body_timeout=.5
            started=time.monotonic()
            status,headers,_=self.value('POST','/api/uploads',raw=b'{',admin=True,headers={'Content-Length':'8'},half_close=False)
            self.assertEqual(status,408);self.assertEqual(headers['Connection'],'close')
            self.assertGreater(time.monotonic()-started,.15)
            self.assertLess(time.monotonic()-started,2)
            for trickle in [False, True]:
                with self.subTest(trickle=trickle):
                    _,_,upload=self.value('POST','/api/uploads',{'size':128,'title':'X','student':'Y','professional':'Z'},admin=True)
                    uid=upload['id'];stop=threading.Event()
                    with socket.create_connection(('127.0.0.1',self.port),timeout=2) as client:
                        client.sendall((f'PUT /api/uploads/{uid}/content HTTP/1.0\r\nHost: 127.0.0.1:{self.port}\r\nAuthorization: Bearer test-admin-only\r\nContent-Length: 128\r\n\r\na').encode())
                        def drip():
                            while not stop.wait(.04):
                                try:client.sendall(b'a')
                                except OSError:return
                        sender=threading.Thread(target=drip,daemon=True) if trickle else None
                        if sender:sender.start()
                        started=time.monotonic()
                        try:
                            response=http.client.HTTPResponse(client);response.begin()
                            self.assertEqual(response.status,408);response.read()
                            elapsed=time.monotonic()-started
                            self.assertLess(elapsed,2)
                            if trickle:self.assertGreater(elapsed,.35)
                        finally:
                            stop.set()
                            if sender:sender.join(1)
                    folder=server.store.folder(uid)
                    self.assertFalse((folder/'partial').exists());self.assertFalse((folder/'original').exists())
                    self.assertEqual(self.value('GET',f'/api/uploads/{uid}',admin=True)[2]['state'],'failed')
                    self.assertEqual(self.value('POST',f'/api/uploads/{uid}/share',{'days':1},admin=True)[0],409)
            self.assertEqual(self.value('GET','/api/health',admin=True)[0],200)
        finally:server.read_timeout,server.body_timeout=original

    def test_failed_processing_never_releases_link_and_permissions(self):
        status,_,v=self.value('POST','/api/uploads',{'size':8,'title':'X','student':'Y','professional':'Z'},admin=True)
        uid=v['id'];self.assertEqual(status,201)
        self.assertEqual(self.value('PUT',f'/api/uploads/{uid}/content',raw=b'bad',admin=True)[0],409)
        self.assertEqual(self.value('PUT',f'/api/uploads/{uid}/content',raw=b'notvideo',admin=True)[0],202)
        for _ in range(100):
            _,_,v=self.value('GET',f'/api/uploads/{uid}',admin=True)
            if v['state']=='failed':break
            time.sleep(.05)
        self.assertEqual(v['state'],'failed');self.assertEqual(self.value('POST',f'/api/uploads/{uid}/share',{'days':7},admin=True)[0],409)
        self.assertEqual((self.server.store.root/'sharing.sqlite').stat().st_mode&0o777,0o600)
        self.assertEqual(self.server.store.root.stat().st_mode&0o777,0o700)
        self.assertEqual((self.server.store.folder(uid)/'original').stat().st_mode&0o777,0o600)
        self.assertEqual(hashlib.sha256(self.source.read_bytes()).hexdigest(),self.source_hash)

if __name__=='__main__':unittest.main(verbosity=2)
