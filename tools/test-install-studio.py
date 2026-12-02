"""Exercise installer replacement and signature refusal with disposable bundles."""
from pathlib import Path
import os, plistlib, shutil, subprocess, tempfile
installer = Path(__file__).with_name('install-studio.command')
with tempfile.TemporaryDirectory(prefix='n2-installer-test-') as temporary:
    root=Path(temporary);source=root/'package';source.mkdir()
    app=source/'N2 Squad Studio.app';contents=app/'Contents'
    (contents/'MacOS').mkdir(parents=True);(contents/'Resources').mkdir()
    shutil.copyfile('/usr/bin/true',contents/'MacOS/n2-studio');os.chmod(contents/'MacOS/n2-studio',0o755)
    with (contents/'Info.plist').open('wb') as stream:
        plistlib.dump({'CFBundleIdentifier':'app.n2squad.studio','CFBundleExecutable':'n2-studio','CFBundlePackageType':'APPL'},stream)
    marker=contents/'Resources/version';marker.write_text('one')
    runner=source/'Instalar.command';shutil.copyfile(installer,runner);runner.chmod(0o755)
    destination=root/'Applications/N2 Squad Studio.app';sentinel=root/'personal-library';sentinel.write_bytes(b'preserve')
    def sign():subprocess.run(['codesign','--force','--sign','-',str(app)],check=True,capture_output=True)
    def install():return subprocess.run([str(runner),'--destination',str(destination)],capture_output=True,text=True)
    sign()
    quarantine='0081;692e0000;N2InstallerTest;'
    subprocess.run(['xattr','-w','com.apple.quarantine',quarantine,str(app)],check=True)
    subprocess.run(['xattr','-w','com.n2.installer-test','preserve-security-metadata',str(marker)],check=True)
    subprocess.run(['xattr','-wx','com.apple.FinderInfo',('TEST'.encode()+bytes(28)).hex(),str(app)],check=True)
    assert install().returncode==0
    observed_quarantine=subprocess.check_output(['xattr','-p','com.apple.quarantine',str(destination)],text=True).strip()
    # macOS may normalize quarantine provenance while keeping enforcement flags.
    assert int(observed_quarantine.split(';')[0],16)&int(quarantine.split(';')[0],16)==int(quarantine.split(';')[0],16)
    assert subprocess.check_output(['xattr','-p','com.n2.installer-test',str(destination/'Contents/Resources/version')],text=True).strip()=='preserve-security-metadata'
    assert 'com.apple.FinderInfo' not in subprocess.check_output(['xattr',str(destination)],text=True)
    subprocess.run(['xattr','-d','com.apple.FinderInfo',str(app)],check=True)
    marker.write_text('two');sign();assert install().returncode==0
    assert (destination/'Contents/Resources/version').read_text()=='two'
    backups=list(destination.parent.glob('*.previous-*'));assert len(backups)==1
    assert (backups[0]/'Contents/Resources/version').read_text()=='one'
    marker.write_text('tampered');assert install().returncode!=0
    assert (destination/'Contents/Resources/version').read_text()=='two'
    assert sentinel.read_bytes()==b'preserve'
    print('PASS: install/update/backup, tamper refusal, personal data and quarantine/security attributes preserved, Finder metadata removed')
