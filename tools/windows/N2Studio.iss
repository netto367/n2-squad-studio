#define StageDir GetEnv("N2_STUDIO_STAGE")
#define OutputDir GetEnv("N2_STUDIO_OUTPUT")
#define AppVersion GetEnv("N2_STUDIO_VERSION")

[Setup]
AppId={{75F18BD1-87D4-4D75-A41B-2A334B010C83}
AppName=N2 Squad Studio
AppVersion={#AppVersion}
DefaultDirName={localappdata}\Programs\N2 Squad Studio
DefaultGroupName=N2 Squad Studio
PrivilegesRequired=lowest
ArchitecturesInstallIn64BitMode=x64
OutputDir={#OutputDir}
OutputBaseFilename=N2-Squad-Studio-Setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayIcon={app}\App\N2 Squad Studio.exe

[Files]
Source: "{#StageDir}\App\*"; DestDir: "{app}\App"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#StageDir}\Helpers\*"; DestDir: "{app}\Helpers"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#StageDir}\FFmpeg-LICENSE.txt"; DestDir: "{app}"

[Icons]
Name: "{autoprograms}\N2 Squad Studio"; Filename: "{app}\App\N2 Squad Studio.exe"; WorkingDir: "{app}\App"
Name: "{autodesktop}\N2 Squad Studio"; Filename: "{app}\App\N2 Squad Studio.exe"; WorkingDir: "{app}\App"; Tasks: desktopicon

[Tasks]
Name: "desktopicon"; Description: "Criar atalho na área de trabalho"; GroupDescription: "Atalhos:"

[UninstallDelete]
Type: filesandordirs; Name: "{app}\Helpers"
