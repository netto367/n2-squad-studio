"""Build a fresh bundle and verify it before replacing the previous delivery."""
from pathlib import Path
import os
import plistlib
import json
import zipfile
import shutil
import subprocess
import tempfile
import time
import struct

root = Path(__file__).resolve().parent
signing_identity = os.environ.get('N2_SIGNING_IDENTITY', '-').strip()
if not signing_identity or signing_identity == '-':
    raise SystemExit('Defina N2_SIGNING_IDENTITY com uma identidade de certificado Apple; assinatura ad hoc não preserva a autorização de captura entre builds.')
bundle = root / 'dist/N2 Squad Studio.app'
binary = root / 'target/debug/n2-studio'
helpers = sorted(
    (root / 'target/debug/build').glob('n2-studio/*/out/N2Capture.app'),
    key=lambda p: (p / 'Contents/MacOS/n2-capture').stat().st_mtime_ns,
)
if not helpers:
    raise SystemExit('Helper de captura não encontrado')
# A rebuilt executable does not update the bundle directory's modification time.
helper = helpers[-1]
if (helper / 'Contents/MacOS/n2-capture').stat().st_mtime_ns < (root / 'native/Recorder.swift').stat().st_mtime_ns:
    raise SystemExit('Helper desatualizado. Execute ./app/build.sh build antes de empacotar.')
if binary.stat().st_mtime_ns < max(p.stat().st_mtime_ns for p in [*(root / 'src').glob('*.rs'), root / 'native/Sidebar.m']):
    raise SystemExit('Aplicativo desatualizado. Execute ./app/build.sh build antes de empacotar.')

info = dict(
    CFBundleName='N2 Squad Studio', CFBundleDisplayName='N² Squad Studio',
    CFBundleIdentifier='app.n2squad.studio', CFBundleExecutable='n2-studio',
    CFBundlePackageType='APPL', CFBundleVersion='26', CFBundleShortVersionString='0.12.8',
    CFBundleIconFile='AppIcon.icns',
    LSMinimumSystemVersion='15.0', NSHighResolutionCapable=True,
    NSScreenCaptureUsageDescription='A tela e o áudio são usados somente na gravação que você iniciar.',
    NSCameraUsageDescription='A câmera aparece no vídeo que você escolheu gravar.',
    NSMicrophoneUsageDescription='O microfone registra sua explicação durante a gravação.',
)

def run(*args):
    subprocess.run(args, check=True)

def strip_finder_metadata(path):
    for name in ['com.apple.ResourceFork', 'com.apple.FinderInfo']:
        run('xattr', '-drs', name, str(path))

def sign(path, capture=False):
    args = ['codesign', '--force', '--sign', signing_identity]
    if signing_identity != '-':
        args += ['--options', 'runtime', '--timestamp' if signing_identity.startswith('Developer ID Application:') else '--timestamp=none']
        if capture:
            args += ['--entitlements', str(root / 'tools/Studio.entitlements')]
    run(*args, str(path))

# Assemble outside the synced directory. copyfile intentionally excludes Finder
# metadata and stale signature resources; only generated bundle files are copied.
with tempfile.TemporaryDirectory(prefix='n2-studio-package-') as directory:
    staged = Path(directory) / bundle.name
    contents = staged / 'Contents'
    (contents / 'MacOS').mkdir(parents=True)
    (contents / 'Resources').mkdir()
    # Read the optically scaled, transparent macOS densities, not the scene artwork.
    iconset = Path(directory) / 'AppIcon.iconset'
    shutil.copytree(root / 'assets/AppIcon.iconset', iconset)
    # Modern ICNS elements contain PNGs directly. Avoid iconutil's conversion,
    # which rejects an otherwise valid iconset in this build environment.
    elements = [
        ('icp4', 16, 1), ('icp5', 32, 1), ('icp6', 32, 2),
        ('ic07', 128, 1), ('ic08', 256, 1), ('ic09', 512, 1),
        ('ic10', 512, 2), ('ic11', 16, 2), ('ic12', 32, 2),
        ('ic13', 128, 2), ('ic14', 256, 2),
    ]
    chunks = []
    for kind, size, scale in elements:
        suffix = '@2x' if scale == 2 else ''
        png = (iconset / f'icon_{size}x{size}{suffix}.png').read_bytes()
        if png[:16] != b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR' or struct.unpack('>II', png[16:24]) != (size * scale, size * scale):
            raise RuntimeError(f'Imagem do ícone inválida: {kind}')
        chunks.append(kind.encode('ascii') + struct.pack('>I', len(png) + 8) + png)
    payload = b''.join(chunks)
    icon = contents / 'Resources/AppIcon.icns'
    icon.write_bytes(b'icns' + struct.pack('>I', len(payload) + 8) + payload)
    # Ask the macOS image decoder to read the generated container before signing.
    decoded = subprocess.run(['sips', '-g', 'pixelWidth', '-g', 'pixelHeight', str(icon)],
                             capture_output=True, text=True, check=True)
    if 'pixelWidth: 1024' not in decoded.stdout or 'pixelHeight: 1024' not in decoded.stdout:
        raise RuntimeError('O macOS não conseguiu ler o ícone gerado.')
    shutil.rmtree(iconset)
    shutil.copytree(root / 'sharing', contents / 'Resources/sharing', ignore=shutil.ignore_patterns('__pycache__', '*.sqlite', '.env*', '*.py', '*.example'))
    # These are runtime dependencies, including the corrected upload reader.
    # Keep tests/build scripts out of the bundle, but never omit the adapter.
    for script in ['client.py', 'server.py']:
        shutil.copyfile(root / 'sharing' / script, contents / 'Resources/sharing' / script)
    shutil.copyfile(root / 'tools/transcribe.py', contents / 'Resources/transcribe.py')
    shutil.copyfile(root / 'docs/LEGENDAS.md', contents / 'Resources/LEGENDAS.md')
    cloud_helpers = sorted((root / 'target/debug/build').glob('n2-studio/*/out/n2-cloud'), key=lambda p:p.stat().st_mtime_ns)
    if not cloud_helpers or cloud_helpers[-1].stat().st_mtime_ns < (root / 'native/CloudBridge.swift').stat().st_mtime_ns:
        raise RuntimeError('Helper de nuvem desatualizado. Recompile antes de empacotar.')
    (contents / 'Helpers').mkdir(exist_ok=True)
    shutil.copyfile(cloud_helpers[-1], contents / 'Helpers/n2-cloud')
    os.chmod(contents / 'Helpers/n2-cloud', 0o755)
    shutil.copyfile(root / 'docs/NUVEM.md', contents / 'Resources/NUVEM.md')
    shutil.copyfile(root / 'DESIGN-SYSTEM.md', contents / 'Resources/DESIGN-SYSTEM.md')
    shutil.copyfile(root / 'docs/DISTRIBUICAO.md', contents / 'Resources/DISTRIBUICAO.md')
    if not (root / 'licenses/NOTICE.md').is_file():
        raise RuntimeError('Colete os avisos de licença antes de empacotar (tools/collect-licenses.py).')
    shutil.copytree(root / 'licenses', contents / 'Resources/licenses')
    shutil.copyfile(binary, contents / 'MacOS/n2-studio')
    os.chmod(contents / 'MacOS/n2-studio', 0o755)
    capture = contents / 'Helpers/N2Capture.app/Contents'
    (capture / 'MacOS').mkdir(parents=True)
    shutil.copyfile(helper / 'Contents/Info.plist', capture / 'Info.plist')
    shutil.copyfile(helper / 'Contents/MacOS/n2-capture', capture / 'MacOS/n2-capture')
    os.chmod(capture / 'MacOS/n2-capture', 0o755)
    with (contents / 'Info.plist').open('wb') as stream:
        plistlib.dump(info, stream)
    for executable in [contents / 'MacOS/n2-studio', contents / 'Helpers/n2-cloud', capture / 'MacOS/n2-capture']:
        run('xcrun', 'strip', '-S', str(executable))
    run('python3', str(root / 'tools/check-distribution-assets.py'), str(staged))
    sign(contents / 'Helpers/n2-cloud')
    sign(capture.parent, capture=True)
    sign(staged, capture=True)
    run('codesign', '--verify', '--deep', '--strict', str(staged))
    # ZIP does not carry the File Provider's extended attributes. Keep a
    # transportable copy whose extracted bytes can be verified independently.
    bundle.parent.mkdir(parents=True, exist_ok=True)
    installer = Path(directory) / 'Instalar N2 Squad Studio.command'
    shutil.copyfile(root / 'tools/install-studio.command', installer)
    installer.chmod(0o755)
    archive = Path(shutil.make_archive(str(bundle.parent / 'N2-Squad-Studio'), 'zip', directory))
    with zipfile.ZipFile(archive) as package:
        if package.testzip() is not None:
            raise RuntimeError('O arquivo ZIP falhou na verificação de integridade.')
        if package.read(f'{staged.name}/Contents/Resources/transcribe.py') != (root / 'tools/transcribe.py').read_bytes():
            raise RuntimeError('Transcritor ausente ou desatualizado no pacote.')
        for script in ['client.py', 'server.py']:
            if package.read(f'{staged.name}/Contents/Resources/sharing/{script}') != (root / 'sharing' / script).read_bytes():
                raise RuntimeError(f'Adapter ausente ou desatualizado no ZIP: {script}')
        with tempfile.TemporaryDirectory(prefix='n2-package-check-') as check:
            package.extractall(check)
            for entry in package.infolist():
                mode = (entry.external_attr >> 16) & 0o777
                if mode:
                    os.chmod(Path(check) / entry.filename, mode)
            run('codesign', '--verify', '--deep', '--strict', str(Path(check) / staged.name))
    previous = bundle.parent / '.N2 Squad Studio.previous'
    if bundle.is_symlink():
        bundle.unlink()
    elif bundle.exists():
        if previous.exists():
            shutil.rmtree(previous)
        bundle.rename(previous)
    try:
        shutil.move(str(staged), str(bundle))
        strip_finder_metadata(bundle)
        # Also check after the destination has had time to reapply metadata.
        time.sleep(2)
        verified = subprocess.run(['codesign', '--verify', '--deep', '--strict', str(bundle)], capture_output=True, text=True)
        metadata_only = 'resource fork, Finder information, or similar detritus' in verified.stderr
        if verified.returncode and not metadata_only:
            raise RuntimeError(verified.stderr.strip())
        result = dict(archive=str(archive), archive_signature_verified=True,
                      signing_mode='ad-hoc' if signing_identity == '-' else 'certificate',
                      notarized=False, install_path=str(Path.home() / 'Applications/N2 Squad Studio.app'),
                      directory_signature_verified=verified.returncode == 0,
                      directory_verification=verified.stderr.strip())
        report = root / 'validation/packaging-result.json'
        report.parent.mkdir(exist_ok=True)
        report.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
        if metadata_only:
            print('AVISO: File Provider reaplicou metadados no diretório .app. O ZIP foi extraído e sua assinatura estrita foi validada; consulte validation/packaging-result.json.')
    except Exception:
        if bundle.exists():
            shutil.rmtree(bundle)
        if previous.exists():
            previous.rename(bundle)
        raise
print(bundle)
print(archive)
