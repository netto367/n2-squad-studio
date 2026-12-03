"""Download only the official multilingual model; verify before replacing it."""
import hashlib
from pathlib import Path
import tempfile
import urllib.request
from transcribe import MODEL, executable

SHA256 = '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe'
URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin'

def checksum(path):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()

def setup():
    executable('whisper-cli', 'N2_WHISPER_CLI')
    executable('ffmpeg', 'N2_FFMPEG')
    MODEL.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    if MODEL.is_symlink():
        raise ValueError('Destino do modelo inválido.')
    if MODEL.is_file() and checksum(MODEL) == SHA256:
        print('Modelo local já verificado.')
        return
    with tempfile.NamedTemporaryFile(dir=MODEL.parent, delete=False) as stream:
        temp = Path(stream.name)
        try:
            with urllib.request.urlopen(URL, timeout=60) as response:
                size = 0
                while chunk := response.read(1024 * 1024):
                    size += len(chunk)
                    if size > 148000000:
                        raise ValueError('Tamanho do modelo inesperado.')
                    stream.write(chunk)
            stream.close()
            if checksum(temp) != SHA256:
                raise ValueError('O modelo baixado não passou na verificação SHA-256.')
            temp.replace(MODEL)
        finally:
            temp.unlink(missing_ok=True)
    print('Modelo local instalado e verificado. Áudios não foram enviados.')

if __name__ == '__main__':
    try:
        setup()
    except (ValueError, OSError) as error:
        raise SystemExit(str(error))
