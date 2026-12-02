#!/usr/bin/env python3
"""Studio bridge: JSON via stdin, progress via stdout. No remote URLs accepted."""
import fcntl
import http.client
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import time
from urllib.parse import urlparse
from server import digest, tool

def emit(**value):
    print(json.dumps(value,ensure_ascii=False),flush=True)

def write_private(path, value):
    pending=path.with_suffix('.pending.json')
    with pending.open('w') as f:
        os.chmod(pending,0o600);json.dump(value,f,ensure_ascii=False);f.flush();os.fsync(f.fileno())
    pending.replace(path)

def connect(origin):
    parsed=urlparse(origin)
    if parsed.scheme!='http' or parsed.hostname!='127.0.0.1' or not parsed.port or parsed.path or parsed.username or parsed.password:
        raise ValueError('Somente o servidor local é permitido.')
    return http.client.HTTPConnection('127.0.0.1',parsed.port,timeout=30)

def request(origin,key,method,path,data=None):
    connection=connect(origin)
    body=json.dumps(data or {}).encode() if method=='POST' else None
    connection.request(method,path,body,{'Authorization':'Bearer '+key,'Content-Type':'application/json'})
    response=connection.getresponse();value=json.loads(response.read());connection.close()
    if response.status>=400:raise ValueError(value.get('error','Falha no servidor local'))
    return value

def ensure(root):
    root.mkdir(parents=True,exist_ok=True,mode=0o700);os.chmod(root,0o700)
    lock=root/'startup.lock'
    with lock.open('a') as f:
        os.chmod(lock,0o600);fcntl.flock(f,fcntl.LOCK_EX)
        runtime=root/'runtime.json';keyfile=root/'admin.key';port=0
        if runtime.exists() and keyfile.exists():
            state=json.loads(runtime.read_text());origin=state['origin'];parsed=urlparse(origin)
            connect(origin).close();port=parsed.port
            try:
                if request(origin,keyfile.read_text().strip(),'GET','/api/health')['mode']=='local':return origin,keyfile.read_text().strip()
            except (OSError,ValueError):pass
        process=subprocess.Popen([sys.executable,str(Path(__file__).with_name('server.py')),'--root',str(root),'--port',str(port)],stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True)
        for _ in range(100):
            if process.poll() is not None:raise ValueError('Servidor local não iniciou. Verifique a porta e a configuração privada.')
            if runtime.exists() and keyfile.exists():
                state=json.loads(runtime.read_text())
                if state['pid']==process.pid:
                    try:
                        key=keyfile.read_text().strip();request(state['origin'],key,'GET','/api/health');return state['origin'],key
                    except OSError:pass
            time.sleep(.05)
        raise ValueError('Servidor local não respondeu.')

def main(data):
    root=Path(data['root']);root.mkdir(parents=True,exist_ok=True,mode=0o700)
    jobs=root/'jobs';jobs.mkdir(exist_ok=True,mode=0o700)
    job=jobs/(digest(data.get('recording','demo'))+'.json')
    origin,key=ensure(root)
    previous=json.loads(job.read_text()) if job.exists() else {}
    action=data.get('action','upload')
    if action=='revoke':
        if not previous.get('id'):raise ValueError('Nenhum link para revogar.')
        request(origin,key,'POST','/api/shares/'+previous['id']+'/revoke')
        previous.update(state='revoked',url='');write_private(job,previous);emit(**previous);return
    if action=='status':
        if not previous.get('id'):raise ValueError('Nenhum link concluído para este vídeo.')
        result=request(origin,key,'GET','/api/shares/'+previous['id'])
        previous.update(result)
        if previous['state']!='ready':previous['url']=''
        write_private(job,previous);emit(**previous);return
    if previous.get('id'):
        result=request(origin,key,'GET','/api/shares/'+previous['id'])
        if result['state']=='ready':previous.update(result);emit(**previous);return
    demo=bool(data.get('demo'))
    if demo:
        emit(state='preparing',detail='Preparando vídeo fictício…')
        source=Path(__file__).parent/'preview/demo.mp4'
        if not source.is_file():raise ValueError('Vídeo fictício não encontrado no pacote.')
        data.update(title='Seu próximo passo no agachamento',student='Ana Oliveira · fictícia',professional='Rafael Costa · profissional fictício',message='Ana, observe o ritmo da descida e mantenha o apoio dos pés. Me conte em qual momento ficou com dúvida.')
    else:
        source=Path(data['file'])
    if not source.is_file():raise ValueError('Arquivo local não encontrado. Nada foi enviado.')
    size=source.stat().st_size
    if not 0<size<=2*1024**3:raise ValueError('O preview local aceita arquivos de até 2 GiB.')
    meta={k:data.get(k,'') for k in ['title','student','professional','message','student_id','recording_id']}
    upload=request(origin,key,'POST','/api/uploads',dict(meta,size=size,demo=demo))
    uid=upload['id'];write_private(job,dict(upload,recording=data.get('recording','demo')))
    connection=connect(origin);connection.putrequest('PUT','/api/uploads/'+uid+'/content')
    connection.putheader('Authorization','Bearer '+key);connection.putheader('Content-Length',str(size));connection.endheaders()
    sent=0
    with source.open('rb') as f:
        while True:
            chunk=f.read(1024*1024)
            if not chunk:break
            connection.send(chunk);sent+=len(chunk);emit(state='uploading',sent=sent,total=size,detail='Transferindo para o servidor neste Mac')
    response=connection.getresponse();result=json.loads(response.read());connection.close()
    if response.status!=202:raise ValueError(result.get('error','Upload não confirmado'))
    emit(state='processing',sent=size,total=size,detail='Upload confirmado. Preparando player e capa…')
    deadline=time.monotonic()+3700
    while time.monotonic()<deadline:
        result=request(origin,key,'GET','/api/uploads/'+uid)
        if result['state']=='failed':raise ValueError(result['error'])
        if result['state']=='ready':break
        time.sleep(.5)
    else:raise ValueError('Processamento demorou além do limite. Original preservado; repita o envio.')
    result=request(origin,key,'POST','/api/uploads/'+uid+'/share',{'days':int(data.get('days',7)),'password':data.get('password','')})
    result.update(recording=data.get('recording','demo'),upload_id=uid,detail='Pronto neste Mac · integração online pendente')
    write_private(job,result);emit(**result)

if __name__=='__main__':
    os.umask(0o077)
    try:main(json.load(sys.stdin))
    except Exception as e:
        emit(state='failed',detail=str(e)+' O arquivo original permanece neste Mac.');sys.exit(1)
