"""Stop only our local development server, after checking its process command."""
import json
import os
from pathlib import Path
import signal
import subprocess
root=Path(__file__).resolve().parents[1]/'data/sharing'
runtime=root/'runtime.json'
if not runtime.exists():
    print('Nenhum servidor local registrado.')
else:
    data=json.loads(runtime.read_text());pid=int(data['pid'])
    result=subprocess.run(['ps','-p',str(pid),'-o','command='],capture_output=True,text=True)
    if result.returncode==0 and str(Path(__file__).with_name('server.py')) in result.stdout and str(root) in result.stdout:
        os.kill(pid,signal.SIGTERM);print('Servidor local encerrado. Dados preservados.')
    else:
        print('Processo não corresponde a este servidor. Nenhum processo encerrado.')
