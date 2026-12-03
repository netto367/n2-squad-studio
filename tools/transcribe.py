"""Transcribe locally with whisper.cpp; never sends audio to a service."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

MODEL = Path.home() / 'Library/Application Support/N2 Squad Studio/models/ggml-base.bin'

def executable(name, variable):
    configured = os.environ.get(variable)
    candidates = [configured] if configured else [shutil.which(name), '/opt/homebrew/bin/' + name, '/usr/local/bin/' + name]
    for candidate in candidates:
        if candidate and Path(candidate).is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    raise ValueError('Transcrição local indisponível: instale whisper-cpp e ffmpeg seguindo docs/LEGENDAS.md.')

def file_hash(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()

def cues_from_whisper(value, duration):
    if not isinstance(value, dict) or not isinstance(value.get('transcription'), list):
        raise ValueError('Resposta do transcritor inválida.')
    cues = []
    for segment in value['transcription']:
        start, end = segment['offsets']['from'] / 1000, segment['offsets']['to'] / 1000
        text = segment['text'].strip()
        if not all(math.isfinite(n) for n in [start, end]) or start < 0 or end <= start:
            raise ValueError('A transcrição retornou tempos inválidos.')
        start = max(start, cues[-1]['end'] if cues else 0)
        end = min(end, duration)
        if end <= start or not text:
            continue
        if len(text) > 1000 or len(cues) >= 6000:
            raise ValueError('A transcrição excedeu o limite de legendas.')
        cues.append(dict(start=start, end=end, text=text))
    return dict(language='pt', cues=cues)

def run(args, timeout):
    # Audio and model diagnostics can contain speech; never copy them to logs/chat.
    try:
        return subprocess.run(args, check=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=timeout).stdout
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
        raise ValueError('Não foi possível transcrever neste Mac. O original foi preservado; confira as dependências e tente novamente.') from error

def transcribe(source, output):
    source, output = Path(source), Path(output)
    if not source.is_file() or source.is_symlink():
        raise ValueError('Vídeo local inválido.')
    ffmpeg = executable('ffmpeg', 'N2_FFMPEG')
    probe = str(Path(ffmpeg).with_name('ffprobe'))
    if not Path(probe).is_file():
        probe = executable('ffprobe', 'N2_FFPROBE')
    info = json.loads(run([probe, '-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', str(source)], 60))
    duration = float(info['format']['duration'])
    if not math.isfinite(duration) or not 0 < duration < 86400:
        raise ValueError('Duração do vídeo inválida.')
    model = Path(os.environ.get('N2_WHISPER_MODEL', str(MODEL)))
    fingerprint = dict(size=source.stat().st_size, modified=source.stat().st_mtime_ns, sha256=file_hash(source), model=file_hash(model) if model.is_file() else None, language='pt', version=1)
    if output.is_file() and not output.is_symlink():
        try:
            cached = json.loads(output.read_text())
            if cached.get('source') == fingerprint:
                return cached
        except (ValueError, OSError):
            pass
    if not any(s['codec_type'] == 'audio' for s in info.get('streams', [])):
        result = dict(language='pt', cues=[])
    else:
        whisper = executable('whisper-cli', 'N2_WHISPER_CLI')
        if not model.is_file():
            raise ValueError('Modelo de legendas ausente. Execute python3 tools/setup-transcription.py no repositório antes de compartilhar.')
        with tempfile.TemporaryDirectory(prefix='n2-transcription-') as work:
            wav, prefix = Path(work) / 'audio.wav', Path(work) / 'speech'
            run([ffmpeg, '-nostdin', '-v', 'error', '-i', str(source), '-vn', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', str(wav)], 3600)
            run([whisper, '-m', str(model), '-f', str(wav), '-l', 'pt', '-oj', '-of', str(prefix), '-ml', '84', '-sow', '-t', str(min(8, os.cpu_count() or 4))], 21600)
            result = cues_from_whisper(json.loads(prefix.with_suffix('.json').read_text()), duration)
    result['source'] = fingerprint
    output.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    if output.is_symlink():
        raise ValueError('Destino das legendas inválido.')
    with tempfile.NamedTemporaryFile(mode='w', dir=output.parent, delete=False, encoding='utf-8') as stream:
        temp = Path(stream.name)
        try:
            json.dump(result, stream, ensure_ascii=False, allow_nan=False)
            stream.flush()
            os.fsync(stream.fileno())
            os.replace(temp, output)
        finally:
            temp.unlink(missing_ok=True)
    return result

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--input', required=True)
    parser.add_argument('--output', required=True)
    args = parser.parse_args()
    try:
        result = transcribe(args.input, args.output)
        print(json.dumps(dict(ok=True, cues=len(result['cues']))))
    except (ValueError, OSError, KeyError, TypeError):
        print('Não foi possível gerar as legendas locais. Confira whisper-cpp, ffmpeg e o modelo em docs/LEGENDAS.md. O original foi preservado.', file=__import__('sys').stderr)
        raise SystemExit(1)
