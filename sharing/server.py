#!/usr/bin/env python3
"""Reviewable local adapter. NEVER bind this development server to a public interface."""
import argparse
import hashlib
import hmac
import http.cookies
import json
import math
import os
from pathlib import Path
import re
import secrets
import shutil
import sqlite3
import socket
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

MAX_FILE = 2 * 1024**3
WEB = Path(__file__).parent / 'web'

def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()

def tool(name):
    found = shutil.which(name) or '/opt/homebrew/bin/' + name
    if not Path(found).is_file():
        raise ValueError(name + ' não encontrado; o original foi preservado.')
    return found

def password_hash(password, salt):
    return hashlib.pbkdf2_hmac('sha256', password.encode(), bytes.fromhex(salt), 600000).hex()

class Store:
    def __init__(self, root):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(self.root, 0o700)
        with self.db() as db:
            db.executescript('''
            CREATE TABLE IF NOT EXISTS uploads (
              id TEXT PRIMARY KEY, meta TEXT NOT NULL, size INTEGER NOT NULL,
              state TEXT NOT NULL, duration REAL, error TEXT, created REAL NOT NULL);
            CREATE TABLE IF NOT EXISTS shares (
              id TEXT PRIMARY KEY, upload_id TEXT NOT NULL UNIQUE, token_hash TEXT NOT NULL UNIQUE,
              expires REAL NOT NULL, revoked INTEGER NOT NULL DEFAULT 0, salt TEXT, password TEXT);
            CREATE TABLE IF NOT EXISTS comments (
              id TEXT PRIMARY KEY, share_id TEXT NOT NULL, author TEXT NOT NULL,
              text TEXT NOT NULL, at REAL NOT NULL, created REAL NOT NULL);
            CREATE TABLE IF NOT EXISTS events (
              share_id TEXT NOT NULL, session TEXT NOT NULL, seq INTEGER NOT NULL,
              kind TEXT NOT NULL, at REAL NOT NULL, created REAL NOT NULL,
              PRIMARY KEY(share_id,session,seq));
            ''')
            # A crash never converts a partial transfer or transcode into a ready video.
            db.execute("UPDATE uploads SET state='failed', error='Interrompido. Repita o envio; original preservado.' WHERE state IN ('uploading','processing')")
        os.chmod(self.root / 'sharing.sqlite', 0o600)
        self.sessions = {}
        self.attempts = {}
        self.lock = threading.Lock()
        self.process_slots = threading.Semaphore(1)
        self.purge_events()

    def purge_events(self):
        with self.db() as db:
            db.execute('DELETE FROM events WHERE created<?',(time.time()-30*86400,))


    def db(self):
        db = sqlite3.connect(str(self.root / 'sharing.sqlite'), timeout=15)
        db.row_factory = sqlite3.Row
        return db

    def folder(self, uid):
        if not re.fullmatch(r'[0-9a-f]{32}', uid):
            raise ValueError('ID inválido')
        return self.root / uid

    def process(self, uid):
        with self.process_slots:
            folder = self.folder(uid)
            try:
                probe = subprocess.run([tool('ffprobe'), '-v', 'error', '-show_format', '-show_streams', '-of', 'json', str(folder/'original')], capture_output=True, timeout=60, check=True)
                info = json.loads(probe.stdout)
                duration = float(info['format']['duration'])
                if not math.isfinite(duration) or duration <= 0 or duration > 3600 or not any(s['codec_type']=='video' for s in info['streams']):
                    raise ValueError('Vídeo inválido ou acima de 60 minutos')
                subprocess.run([tool('ffmpeg'), '-v', 'error', '-nostdin', '-y', '-i', str(folder/'original'), '-map', '0:v:0', '-map', '0:a:0?', '-vf', "scale=w='min(1280,iw)':h=-2", '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', str(folder/'video.mp4')], capture_output=True, check=True, timeout=3600)
                subprocess.run([tool('ffmpeg'), '-v', 'error', '-nostdin', '-y', '-i', str(folder/'video.mp4'), '-frames:v', '1', '-update', '1', str(folder/'cover.jpg')], capture_output=True, check=True, timeout=60)
                for name in ['original','video.mp4','cover.jpg']:
                    os.chmod(folder/name, 0o600)
                with self.db() as db:
                    db.execute("UPDATE uploads SET state='ready',duration=?,error=NULL WHERE id=?", (duration, uid))
            except Exception:
                with self.db() as db:
                    db.execute("UPDATE uploads SET state='failed',error=? WHERE id=?", ('Não foi possível preparar o vídeo. Verifique FFmpeg e formato; repita o envio. Original local preservado.', uid))

class LocalServer(ThreadingHTTPServer):
    daemon_threads = True
    def __init__(self, root, key, port=0, *, read_timeout=30, body_timeout=300):
        self.store = Store(root)
        self.key = key
        self.read_timeout = read_timeout
        self.body_timeout = body_timeout
        super().__init__(('127.0.0.1', port), Handler)
        self.origin = 'http://127.0.0.1:' + str(self.server_port)

class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.0'
    timeout = 30  # Also bound the wait for the request line and headers.
    def log_message(self, *args):
        pass  # Capability URLs, names and payloads never go to access logs.

    def headers_safe(self, code, mime, length, extra=None):
        self.send_response(code)
        for k,v in {'Content-Type':mime,'Content-Length':str(length),'Cache-Control':'no-store', 'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','X-Robots-Tag':'noindex, nofollow, noarchive','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; media-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'", **(extra or {})}.items():
            self.send_header(k,v)
        self.end_headers()

    def reply(self, code, data, extra=None):
        body = json.dumps(data,ensure_ascii=False).encode()
        self.headers_safe(code,'application/json; charset=utf-8',len(body),extra)
        self.wfile.write(body)

    def body(self):
        size = int(self.headers.get('Content-Length',0))
        if not 0 < size <= 16384:
            raise ValueError('Pedido inválido')
        return json.loads(b''.join(self.body_chunks(size, min(30, self.server.body_timeout))))

    def body_chunks(self, size, seconds):
        # read1 returns available bytes after at most one socket read. Buffered
        # read(n) can keep waiting as a trickling peer resets the idle timeout.
        deadline = time.monotonic() + seconds
        while size:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError('Prazo de envio excedido')
            self.connection.settimeout(min(self.server.read_timeout, remaining))
            try:
                chunk = self.rfile.read1(min(65536, size))
            except socket.timeout as error:
                # socket.timeout is separate from TimeoutError on Python 3.9.
                raise TimeoutError('Tempo de leitura excedido') from error
            if not chunk:
                raise ValueError('Corpo incompleto')
            size -= len(chunk)
            yield chunk

    def request_timeout(self):
        self.close_connection = True
        self.reply(408, {'error':'Tempo de envio excedido. Repita o envio; original local preservado.'}, {'Connection':'close'})

    def guard(self, write=False):
        if self.headers.get('Host') != self.server.origin.split('//')[1]:
            self.reply(403,{'error':'Host recusado'}); return False
        origin = self.headers.get('Origin')
        if origin and origin != self.server.origin:
            self.reply(403,{'error':'Origem recusada'}); return False
        if write and self.headers.get('Sec-Fetch-Site') == 'cross-site':
            self.reply(403,{'error':'Origem recusada'}); return False
        return True

    def admin(self):
        if not hmac.compare_digest(self.headers.get('Authorization',''), 'Bearer '+self.server.key):
            self.reply(401,{'error':'Autenticação profissional necessária'}); return False
        return True

    def limited(self, key, maximum, window):
        now = time.time()
        with self.server.store.lock:
            attempts = self.server.store.attempts
            if len(attempts) > 1000:
                for k in list(attempts):
                    if now-attempts[k][0] > 3600: attempts.pop(k,None)
            start,count = attempts.get(key,(now,0))
            if now-start > window: start,count = now,0
            attempts[key]=(start,count+1)
            return count >= maximum

    def shared(self, token):
        with self.server.store.db() as db:
            row = db.execute('SELECT shares.*, uploads.meta, uploads.duration, uploads.state FROM shares JOIN uploads ON uploads.id=shares.upload_id WHERE token_hash=?', (digest(token),)).fetchone()
        if not row or row['revoked'] or row['expires'] <= time.time() or row['state'] != 'ready':
            self.reply(404,{'error':'Este link expirou, foi revogado ou não está disponível.'}); return None
        return row

    def session(self, row):
        cookies = http.cookies.SimpleCookie()
        try: cookies.load(self.headers.get('Cookie',''))
        except http.cookies.CookieError: return None
        value = cookies.get('n2_'+row['id'])
        if not value: return None
        session = self.server.store.sessions.get(digest(value.value))
        if session and session['share'] == row['id'] and session['expires'] > time.time():
            return session
        return None

    def do_GET(self):
        try: self.get()
        except (BrokenPipeError,ConnectionResetError): pass
        except Exception: self.reply(400,{'error':'Pedido inválido'})

    def get(self):
        if not self.guard(): return
        path = urlparse(self.path).path
        if path == '/api/health':
            if self.admin(): self.reply(200,{'mode':'local','version':1})
            return
        if path == '/brand.png':
            body=(WEB/'brand.png').read_bytes();self.headers_safe(200,'image/png',len(body));self.wfile.write(body);return
        if path in ['/viewer.css','/viewer.js'] or path.startswith('/v/') and len(path.split('/')) == 3:
            name = path[1:] if path.startswith('/viewer') else 'index.html'
            body = (WEB/name).read_bytes()
            self.headers_safe(200, {'index.html':'text/html; charset=utf-8','viewer.css':'text/css','viewer.js':'text/javascript'}[name],len(body))
            self.wfile.write(body); return
        share_match = re.fullmatch(r'/api/shares/([0-9a-f]{32})',path)
        if share_match:
            if not self.admin(): return
            with self.server.store.db() as db:
                row=db.execute('SELECT * FROM shares WHERE id=?',(share_match[1],)).fetchone()
                if not row: self.reply(404,{'error':'Link não encontrado'});return
                comments=[dict(c) for c in db.execute('SELECT author,text,at FROM comments WHERE share_id=? ORDER BY created LIMIT 200',(row['id'],))]
                plays=db.execute("SELECT count(DISTINCT session) FROM events WHERE share_id=? AND kind='play' AND created>=?",(row['id'],time.time()-30*86400)).fetchone()[0]
            state='revoked' if row['revoked'] else 'expired' if row['expires']<=time.time() else 'ready'
            self.reply(200,{'state':state,'comments':comments,'anonymous_play_sessions':plays,'expires':row['expires']});return
        match = re.fullmatch(r'/api/uploads/([0-9a-f]{32})',path)
        if match:
            if not self.admin(): return
            with self.server.store.db() as db:
                row = db.execute('SELECT id,state,duration,error,size FROM uploads WHERE id=?', (match[1],)).fetchone()
            self.reply(200 if row else 404,dict(row) if row else {'error':'Não encontrado'}); return
        match = re.fullmatch(r'/api/view/([A-Za-z0-9_-]{43})(?:/(video|cover))?',path)
        if match:
            row = self.shared(match[1])
            if not row: return
            session = self.session(row)
            if row['password'] and not session:
                self.reply(401,{'error':'Informe a senha para abrir este vídeo.','protected':True}); return
            if match[2]:
                if not session:
                    self.reply(401,{'error':'Abra a página do vídeo primeiro.'}); return
                self.media(self.server.store.folder(row['upload_id']) / ('video.mp4' if match[2]=='video' else 'cover.jpg'),match[2]); return
            extra = {}
            if not session:
                session,extra = self.new_session(row)
            meta = json.loads(row['meta'])
            with self.server.store.db() as db:
                comments = [dict(c) for c in db.execute('SELECT id,author,text,at FROM comments WHERE share_id=? ORDER BY created LIMIT 200',(row['id'],))]
            self.reply(200,dict(meta, duration=row['duration'], expires=row['expires'], comments=comments, session=session['id'], mode='local'),extra); return
        self.reply(404,{'error':'Não encontrado'})

    def new_session(self, row):
        token = secrets.token_urlsafe(32)
        session = {'share':row['id'], 'expires':min(time.time()+3600,row['expires']), 'id':secrets.token_hex(16)}
        with self.server.store.lock:
            sessions = self.server.store.sessions
            for k in list(sessions):
                if sessions[k]['expires'] <= time.time(): sessions.pop(k,None)
            if len(sessions) >= 1000: sessions.pop(next(iter(sessions)))
            sessions[digest(token)] = session
        # HTTP loopback only. Production requires HTTPS and Secure cookies.
        return session, {'Set-Cookie':f'n2_{row["id"]}={token}; HttpOnly; SameSite=Strict; Path=/api/view/; Max-Age=3600'}

    def media(self, file, kind):
        size = file.stat().st_size
        start,end,code = 0,size-1,200
        byte_range = self.headers.get('Range')
        if byte_range:
            match = re.fullmatch(r'bytes=(\d*)-(\d*)',byte_range)
            if not match or not any(match.groups()):
                self.reply(416,{'error':'Intervalo inválido'}); return
            if not match[1]: start=max(0,size-int(match[2]))
            else:
                start=int(match[1]);end=min(end,int(match[2])) if match[2] else end
            if start>end or start>=size:
                self.reply(416,{'error':'Intervalo inválido'}, {'Content-Range':f'bytes */{size}'}); return
            code=206
        extra={'Accept-Ranges':'bytes'}
        if code==206: extra['Content-Range']=f'bytes {start}-{end}/{size}'
        self.headers_safe(code,'video/mp4' if kind=='video' else 'image/jpeg',end-start+1,extra)
        with file.open('rb') as stream:
            stream.seek(start);remaining=end-start+1
            while remaining:
                chunk=stream.read(min(65536,remaining))
                if not chunk: break
                self.wfile.write(chunk);remaining-=len(chunk)

    def do_POST(self):
        try: self.post()
        except (BrokenPipeError,ConnectionResetError): pass
        except TimeoutError: self.request_timeout()
        except Exception: self.reply(400,{'error':'Pedido inválido; o arquivo original foi preservado.'})

    def post(self):
        if not self.guard(True): return
        path=urlparse(self.path).path
        store=self.server.store
        if path=='/api/uploads':
            if not self.admin(): return
            data=self.body();size=int(data.get('size',0))
            if not 0<size<=MAX_FILE: raise ValueError('Limite 2 GiB')
            meta={k:str(data.get(k,'')).strip() for k in ['title','student','professional','message','student_id','recording_id']}
            if any(not meta[k] or len(meta[k])>200 for k in ['title','student','professional']) or len(meta['message'])>2000 or any(len(meta[k])>200 for k in ['student_id','recording_id']): raise ValueError('Metadados inválidos')
            meta['demo']=bool(data.get('demo',False))
            uid=secrets.token_hex(16);store.folder(uid).mkdir(mode=0o700)
            with store.db() as db:
                db.execute('INSERT INTO uploads(id,meta,size,state,created) VALUES(?,?,?,?,?)',(uid,json.dumps(meta),size,'created',time.time()))
            self.reply(201,{'id':uid,'state':'created'});return
        match=re.fullmatch(r'/api/uploads/([0-9a-f]{32})/share',path)
        if match:
            if not self.admin(): return
            data=self.body();days=int(data.get('days',7));password=str(data.get('password',''))
            if days not in [1,7,30] or password and not 8<=len(password)<=128: raise ValueError('Proteção inválida')
            salt=secrets.token_hex(16) if password else None
            hashed=password_hash(password,salt) if salt else None
            with store.db() as db:
                row=db.execute('SELECT state FROM uploads WHERE id=?',(match[1],)).fetchone()
                if not row or row['state']!='ready': self.reply(409,{'error':'Aguarde a confirmação e o processamento.'});return
                if db.execute('SELECT id FROM shares WHERE upload_id=?',(match[1],)).fetchone(): self.reply(409,{'error':'Link já criado. Use o link salvo ou envie novamente.'});return
                token=secrets.token_urlsafe(32);sid=secrets.token_hex(16);expires=time.time()+days*86400
                db.execute('INSERT INTO shares(id,upload_id,token_hash,expires,salt,password) VALUES(?,?,?,?,?,?)',(sid,match[1],digest(token),expires,salt,hashed))
            self.reply(201,{'id':sid,'url':self.server.origin+'/v/'+token,'state':'ready','expires':expires,'protected':bool(password),'mode':'local'});return
        match=re.fullmatch(r'/api/shares/([0-9a-f]{32})/revoke',path)
        if match:
            if not self.admin(): return
            with store.db() as db: db.execute('UPDATE shares SET revoked=1 WHERE id=?',(match[1],))
            self.reply(200,{'state':'revoked'});return
        match=re.fullmatch(r'/api/view/([A-Za-z0-9_-]{43})/(unlock|comments|events)',path)
        if match:
            row=self.shared(match[1])
            if not row:return
            action=match[2]
            if self.limited(row['id']+action, 10 if action=='unlock' else 120,60): self.reply(429,{'error':'Aguarde um minuto e tente novamente.'});return
            data=self.body()
            if action=='unlock':
                supplied=str(data.get('password',''))
                if len(supplied)>128 or row['password'] and not hmac.compare_digest(row['password'],password_hash(supplied,row['salt'])):
                    self.reply(401,{'error':'Senha incorreta.'});return
                _,extra=self.new_session(row);self.reply(200,{'ok':True},extra);return
            session=self.session(row)
            if not session: self.reply(401,{'error':'Abra o vídeo novamente.'});return
            at=float(data.get('at',0))
            if not math.isfinite(at) or not 0<=at<=row['duration']+0.1:raise ValueError('Instante inválido')
            if action=='comments':
                author=str(data.get('author','')).strip();text=str(data.get('text','')).strip()
                if not 1<=len(author)<=80 or not 1<=len(text)<=2000:raise ValueError('Comentário inválido')
                cid=secrets.token_hex(16)
                with store.db() as db:
                    if db.execute('SELECT count(*) FROM comments WHERE share_id=?',(row['id'],)).fetchone()[0]>=200: self.reply(429,{'error':'Limite local de comentários atingido.'});return
                    db.execute('INSERT INTO comments VALUES(?,?,?,?,?,?)',(cid,row['id'],author,text,at,time.time()))
                self.reply(201,{'id':cid,'author':author,'text':text,'at':at});return
            if data.get('consent') is not True or data.get('kind') not in ['play','progress','ended']:
                raise ValueError('Consentimento e evento necessários')
            seq=int(data.get('seq',-1))
            if not 0<=seq<=100000:raise ValueError('Sequência inválida')
            with store.db() as db:
                db.execute('DELETE FROM events WHERE created<?',(time.time()-30*86400,))
                db.execute('INSERT OR IGNORE INTO events VALUES(?,?,?,?,?,?)',(row['id'],session['id'],seq,data['kind'],at,time.time()))
            self.reply(200,{'accepted':True});return
        self.reply(404,{'error':'Não encontrado'})

    def do_PUT(self):
        if not self.guard(True) or not self.admin():return
        match=re.fullmatch(r'/api/uploads/([0-9a-f]{32})/content',urlparse(self.path).path)
        if not match:self.reply(404,{'error':'Não encontrado'});return
        uid=match[1];store=self.server.store
        try: size=int(self.headers.get('Content-Length',0))
        except ValueError:
            self.reply(400,{'error':'Tamanho inválido'});return
        with store.db() as db:
            row=db.execute('SELECT * FROM uploads WHERE id=?',(uid,)).fetchone()
            if not row or size!=row['size'] or row['state']!='created':self.reply(409,{'error':'Tamanho ou estado inválido'});return
            db.execute("UPDATE uploads SET state='uploading' WHERE id=?",(uid,))
        partial=store.folder(uid)/'partial'
        try:
            with partial.open('xb') as stream:
                os.chmod(partial,0o600)
                for chunk in self.body_chunks(size, self.server.body_timeout):
                    stream.write(chunk)
                stream.flush();os.fsync(stream.fileno())
            partial.rename(store.folder(uid)/'original')
            with store.db() as db:db.execute("UPDATE uploads SET state='processing' WHERE id=?",(uid,))
            threading.Thread(target=store.process,args=(uid,),daemon=True).start()
            self.reply(202,{'id':uid,'state':'processing','received':size})
        except Exception as error:
            with store.db() as db:db.execute("UPDATE uploads SET state='failed',error='Envio interrompido. Repita; original preservado.' WHERE id=?",(uid,))
            partial.unlink(missing_ok=True)
            if isinstance(error, TimeoutError): self.request_timeout()
            else: self.reply(400,{'error':'Envio interrompido. Original local preservado.'})

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--root',required=True);parser.add_argument('--port',type=int,default=0)
    args=parser.parse_args();os.umask(0o077)
    root=Path(args.root);root.mkdir(parents=True,exist_ok=True,mode=0o700)
    keyfile=root/'admin.key'
    if not keyfile.exists():keyfile.write_text(secrets.token_urlsafe(32));os.chmod(keyfile,0o600)
    server=LocalServer(root,keyfile.read_text().strip(),args.port)
    runtime=root/'runtime.json';pending=root/'runtime.pending.json'
    pending.write_text(json.dumps({'origin':server.origin,'pid':os.getpid()}));os.chmod(pending,0o600);pending.replace(runtime)
    def retention():
        while True:
            time.sleep(60)
            server.store.purge_events()
    threading.Thread(target=retention,daemon=True).start()
    server.serve_forever()
