"""Collect notices from the exact cached Cargo sources; no network or tokens."""
import json, shutil
from pathlib import Path
root=Path(__file__).resolve().parents[1]
metadata=json.loads((root/'validation/dependencies-cloud.json').read_text())
target=root/'licenses';target.mkdir(exist_ok=True)
index=['# Third party notices','', 'Rust dependencies used by the build. System frameworks are supplied by macOS. No Python or FFmpeg runtime is redistributed.','']
for package in sorted(metadata['packages'],key=lambda p:(p['name'],p['version'])):
    if package['name']=='n2-studio':continue
    directory=Path(package['manifest_path']).parent
    files=[p for p in directory.iterdir() if p.is_file() and p.name.upper().startswith(('LICENSE','LICENCE','COPYING','NOTICE','COPYRIGHT','UNLICENSE'))]
    identifier=package['name']+'-'+package['version'];index.append('- '+identifier+' — '+(package.get('license') or 'see source')+' — '+(package.get('repository') or 'https://crates.io/crates/'+package['name']))
    if files:
        out=target/identifier;out.mkdir(exist_ok=True)
        for source in files:shutil.copyfile(source,out/source.name)
(target/'NOTICE.md').write_text('\n'.join(index)+'\n')
print(str(len(metadata['packages'])-1)+' dependency records collected')
