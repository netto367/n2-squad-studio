use serde::{Deserialize, Serialize};
use std::{fs, io, path::{Path, PathBuf}, time::{SystemTime, UNIX_EPOCH}};

// File Provider can wait indefinitely while opening an iCloud placeholder.
// Keep startup bounded and return an error; never replace inaccessible data.
fn read_local(path: PathBuf) -> Result<Vec<u8>, String> {
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    std::thread::spawn(move || { let _ = tx.send(fs::read(path).map_err(|e| e.to_string())); });
    rx.recv_timeout(std::time::Duration::from_secs(3))
        .map_err(|_| "A leitura demorou. Confira se os arquivos estão disponíveis neste Mac e reabra o app. Os dados foram preservados.".to_string())?
}

pub const IDENTITY: &str = "N² Squad · Profissional";
pub const UNFILED: &str = "Sem pasta";
pub fn id() -> String { format!("{}", SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos()) }
pub fn now() -> u64 { SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs() }
pub fn clock(seconds: f64) -> String { let s = seconds.max(0.) as u64; format!("{:02}:{:02}", s / 60, s % 60) }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub profile_name: String,
    pub profession: String,
    pub camera: bool,
    pub microphone: bool,
    pub system_audio: bool,
    pub height: u32,
    pub camera_device: String,
    pub microphone_device: String,
}
impl Default for Settings {
    fn default()->Self { Self { profile_name:"Seu espaço".into(), profession:IDENTITY.into(), camera:true, microphone:true, system_audio:false, height:1080, camera_device:String::new(), microphone_device:String::new() } }
}
impl Settings {
    pub fn validate(&self)->Result<(),String> {
        if self.profile_name.trim().is_empty() { return Err("Preencha o nome do perfil.".into()) }
        if self.profile_name.chars().count()>60 || self.profession.chars().count()>80 { return Err("Use até 60 caracteres no nome e 80 na descrição.".into()) }
        if ![720,1080].contains(&self.height) { return Err("Selecione a qualidade 720p ou 1080p.".into()) }
        Ok(())
    }
    pub fn load(root:&Path)->Result<Self,String> {
        let path=root.join("settings.json");
        if !path.exists() { return Ok(Self::default()) }
        let mut settings:Self=serde_json::from_slice(&read_local(path)?).map_err(|e|format!("Configurações não puderam ser lidas. O arquivo foi preservado: {e}"))?;
        let changed=settings.profession!=IDENTITY;
        settings.profession=IDENTITY.into();
        settings.validate()?;
        if changed { settings.save(root)?; }
        Ok(settings)
    }
    pub fn save(&self,root:&Path)->Result<(),String> {
        let mut canonical=self.clone();canonical.profession=IDENTITY.into();
        canonical.validate()?;
        fs::create_dir_all(root).map_err(|e|e.to_string())?;private_dir(root)?;
        let temp=root.join(format!("settings-{}.pending.json",id()));
        let result=(||{
            let mut options=fs::OpenOptions::new();options.write(true).create_new(true);
            #[cfg(unix)] {use std::os::unix::fs::OpenOptionsExt;options.mode(0o600);}
            let mut file=options.open(&temp).map_err(|e|e.to_string())?;
            use std::io::Write;
            file.write_all(&serde_json::to_vec_pretty(&canonical).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
            file.sync_all().map_err(|e|e.to_string())?;
            fs::rename(&temp,root.join("settings.json")).map_err(|e|e.to_string())
        })();
        if result.is_err(){let _=fs::remove_file(temp);}
        result
    }
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all="lowercase")]
pub enum CameraShape { #[default] Square, Round }
impl CameraShape {
    pub fn argument(self)->&'static str {match self{Self::Square=>"square",Self::Round=>"round"}}
    pub fn load(root:&Path)->Result<Self,String>{
        let path=root.join("camera-shape.json");
        if !path.exists(){return Ok(Self::default())}
        serde_json::from_slice(&read_local(path)?).map_err(|e|format!("Formato da câmera não pôde ser lido: {e}"))
    }
    pub fn save(self,root:&Path)->Result<(),String>{
        fs::create_dir_all(root).map_err(|e|e.to_string())?;private_dir(root)?;
        let temp=root.join("camera-shape.pending.json");
        fs::write(&temp,serde_json::to_vec(&self).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
        private_file(&temp)?;fs::File::open(&temp).and_then(|f|f.sync_all()).map_err(|e|e.to_string())?;
        fs::rename(temp,root.join("camera-shape.json")).map_err(|e|e.to_string())
    }
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Student { pub id: String, pub name: String, pub focus: String }
#[derive(Clone, Serialize, Deserialize)]
pub struct Note { pub at: f64, pub text: String }
#[derive(Clone, Serialize, Deserialize)]
pub struct Recording {
    pub id: String, pub title: String, pub student_id: String, pub folder: String,
    pub file: String, pub duration: f64, pub bytes: u64, pub created: u64,
    pub favorite: bool, pub sample: bool, pub notes: Vec<Note>,
    pub local_plays: u32,
}
#[derive(Clone, Serialize, Deserialize, Default)]
pub struct Library { pub students: Vec<Student>, pub folders: Vec<String>, pub recordings: Vec<Recording> }
impl Library {
    pub fn examples() -> Self {
        let students = vec![Student{id:"ana".into(),name:"Ana Oliveira".into(),focus:"Força e mobilidade".into()},Student{id:"lucas".into(),name:"Lucas Santos".into(),focus:"Hipertrofia".into()},Student{id:"marina".into(),name:"Marina Costa".into(),focus:"Condicionamento".into()}];
        let titles = ["Agachamento: ajuste na amplitude", "Seu planejamento para a semana", "Avaliação de mobilidade", "Evolução: cada repetição conta", "Orientações do plano alimentar", "Remada: controle do movimento"];
        let folders: Vec<String> = vec!["Correções de exercícios".into(),"Planejamentos".into(),"Avaliações físicas".into(),"Evolução".into(),"Nutrição".into()];
        let recordings = titles.iter().enumerate().map(|(i,t)| Recording{id:format!("example-{i}"),title:(*t).into(),student_id:students[i%3].id.clone(),folder:folders[i%5].clone(),file:String::new(),duration:[142.,264.,186.,98.,213.,156.][i],bytes:0,created:now().saturating_sub(i as u64*86400),favorite:i==0,sample:true,notes:vec![],local_plays:0}).collect();
        Self {students,folders,recordings}
    }
    pub fn student(&self, id: &str) -> String { self.students.iter().find(|s|s.id==id).map(|s|s.name.clone()).unwrap_or_else(||"Aluno removido".into()) }
    pub fn student_directory(&self,id:&str)->String {
        let name=self.student(id);let normalized=path_name(&name,"Aluno").to_lowercase();
        if self.students.iter().filter(|s|path_name(&s.name,"Aluno").to_lowercase()==normalized).count()>1{format!("{} - {}",name.chars().take(36).collect::<String>(),path_name(id,"perfil").chars().take(36).collect::<String>())}else{name}
    }
    pub fn load(root:&Path) -> Result<Self,String> {
        let path=root.join("library.json");
        if !path.exists() { return Ok(Self::examples()); }
        serde_json::from_slice(&read_local(path)?).map_err(|e|format!("Biblioteca não pôde ser lida. O arquivo foi preservado: {e}"))
    }
    pub fn save(&self, root:&Path) -> Result<(),String> {
        fs::create_dir_all(root).map_err(|e|e.to_string())?;
        private_dir(root)?;
        let data=serde_json::to_vec_pretty(self).map_err(|e|e.to_string())?;
        let temp=root.join("library.pending.json");
        fs::write(&temp,data).map_err(|e|e.to_string())?;
        private_file(&temp)?;
        fs::File::open(&temp).and_then(|f|f.sync_all()).map_err(|e|e.to_string())?;
        let path=root.join("library.json");
        if path.exists() { fs::copy(&path,root.join("library.backup.json")).map_err(|e|e.to_string())?; private_file(&root.join("library.backup.json"))?; }
        fs::rename(temp,path).map_err(|e|e.to_string())
    }
    pub fn create_folder(&mut self,name:&str,root:&Path)->Result<(),String> {
        let name=name.trim();
        if name.is_empty()||name.chars().count()>60 {return Err("Use um nome de até 60 caracteres.".into());}
        if name==UNFILED||self.folders.iter().any(|f|f==name) {return Err("Esta pasta já existe.".into());}
        let mut next=self.clone();next.folders.push(name.into());next.save(root)?;*self=next;Ok(())
    }
    /// Only removes organization. Work on a clone and commit after durable save.
    pub fn delete_folder(&mut self, name:&str, root:&Path)->Result<usize,String> {
        if name==UNFILED || !self.folders.iter().any(|f|f==name) { return Err("Pasta não encontrada.".into()); }
        let mut next=self.clone();
        next.folders.retain(|f|f!=name);
        let mut moved=0;
        for r in &mut next.recordings { if r.folder==name { r.folder=UNFILED.into();moved+=1; } }
        next.save(root)?;
        *self=next;
        Ok(moved)
    }
    pub fn missing_files(&self)->Vec<(String,String)>{
        self.recordings.iter().filter(|r|!r.sample&&!r.file.is_empty()).filter_map(|r|{
            let path=Path::new(&r.file);
            match fs::symlink_metadata(path){
                Err(e) if e.kind()==io::ErrorKind::NotFound && path.parent().is_some_and(|p|p.is_dir())=>Some((r.id.clone(),r.file.clone())),
                _=>None,
            }
        }).collect()
    }
    pub fn total_bytes(&self) -> u64 { self.recordings.iter().filter(|r|!r.sample).map(|r|r.bytes).sum() }
}
pub fn private_file(p:&Path) -> Result<(),String> { #[cfg(unix)] {use std::os::unix::fs::PermissionsExt; fs::set_permissions(p,fs::Permissions::from_mode(0o600)).map_err(|e|e.to_string())?;} Ok(()) }
pub fn private_dir(p:&Path) -> Result<(),String> { #[cfg(unix)] {use std::os::unix::fs::PermissionsExt; fs::set_permissions(p,fs::Permissions::from_mode(0o700)).map_err(|e|e.to_string())?;} Ok(()) }
pub fn root() -> PathBuf {
    if let Some(path)=std::env::var_os("N2_STUDIO_TEST_ROOT") { return PathBuf::from(path); }
    #[cfg(all(feature="distribution",target_os="windows"))]
    {
        let local=std::env::var_os("LOCALAPPDATA").filter(|p|!p.is_empty()).map(PathBuf::from).or_else(||std::env::var_os("USERPROFILE").filter(|p|!p.is_empty()).map(|p|PathBuf::from(p).join("AppData/Local"))).expect("Windows user data directory is unavailable");
        return local.join("N2 Squad Studio");
    }
    #[cfg(not(all(feature="distribution",target_os="windows")))]
    {
        let bundled=std::env::current_exe().ok().map(|p|p.parent().and_then(|p|p.file_name()).map(|n|n=="MacOS").unwrap_or(false)).unwrap_or(false);
        if bundled {
            let local=PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join("Library/Application Support/N2 Squad Studio");
            if local.join("library.json").is_file(){return local;}
            #[cfg(not(feature="distribution"))]
            {
                let legacy=PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("data");
                if legacy.join("library.json").is_file(){return legacy;}
            }
            return PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join("Library/Application Support/N2 Squad Studio");
        }
        #[cfg(not(feature="distribution"))]
        { return PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("data"); }
        #[cfg(feature="distribution")]
        { PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join("Library/Application Support/N2 Squad Studio") }
    }
}
#[cfg(windows)]
fn system_videos() -> Result<PathBuf,String> {
    use std::os::windows::ffi::OsStringExt;
    #[repr(C)] struct Guid(u32,u16,u16,[u8;8]);
    #[link(name="shell32")] unsafe extern "system" {fn SHGetKnownFolderPath(id:*const Guid,flags:u32,token:*mut std::ffi::c_void,path:*mut *mut u16)->i32;}
    #[link(name="ole32")] unsafe extern "system" {fn CoTaskMemFree(path:*mut std::ffi::c_void);}
    let videos=Guid(0x18989b1d,0x99b5,0x455b,[0x84,0x1c,0xab,0x7c,0x74,0xe4,0xdd,0xfc]);
    let mut pointer=std::ptr::null_mut();
    unsafe {
        let status=SHGetKnownFolderPath(&videos,0,std::ptr::null_mut(),&mut pointer);
        if status<0||pointer.is_null(){if !pointer.is_null(){CoTaskMemFree(pointer.cast());}return Err("Não foi possível localizar a pasta Vídeos do Windows.".into());}
        let mut length=0;while *pointer.add(length)!=0{length+=1;}
        let path=PathBuf::from(std::ffi::OsString::from_wide(std::slice::from_raw_parts(pointer,length)));
        CoTaskMemFree(pointer.cast());Ok(path)
    }
}
#[cfg(not(windows))]
fn system_videos() -> Result<PathBuf,String> {
    let home=std::env::var_os("HOME").filter(|v|!v.is_empty()).ok_or("Pasta do usuário indisponível.")?;
    Ok(PathBuf::from(home).join(if cfg!(target_os="macos"){ "Movies" }else{ "Videos" }))
}
fn path_name(value:&str,fallback:&str)->String {
    let clean:String=value.chars().map(|c|if c.is_control()||"/\\:*?\"<>|".contains(c){'_'}else{c}).take(80).collect();
    let clean=clean.trim().trim_matches('.').trim();
    if clean.is_empty(){return fallback.into();}
    let base=clean.split('.').next().unwrap_or("").to_ascii_uppercase();
    if ["CON","PRN","AUX","NUL","COM1","COM2","COM3","COM4","COM5","COM6","COM7","COM8","COM9","LPT1","LPT2","LPT3","LPT4","LPT5","LPT6","LPT7","LPT8","LPT9"].contains(&base.as_str()){format!("_{clean}")}else{clean.into()}
}
pub fn video_path(root:&Path,student:&str,folder:&str,title:&str,extension:&str)->Result<PathBuf,String> {
    // UI fixtures never create files in the real user's Movies/Videos folder.
    let base=if cfg!(test)||std::env::var_os("N2_STUDIO_TEST_ROOT").is_some(){root.join("system-videos")}else{system_videos()?};
    let mut directory=base;
    for name in ["N2 Studio".into(),path_name(student,"Aluno"),path_name(folder,UNFILED)] {
        directory.push(name);
        if fs::symlink_metadata(&directory).is_ok_and(|m|m.file_type().is_symlink()){return Err("A pasta de vídeos contém um atalho. Escolha uma pasta local.".into());}
        fs::create_dir_all(&directory).map_err(|e|format!("Não foi possível criar a pasta de vídeos: {e}"))?;
        private_dir(&directory)?;
    }
    let extension=if !extension.is_empty()&&extension.len()<=10&&extension.bytes().all(|c|c.is_ascii_alphanumeric()){extension}else{"mp4"};
    loop {let target=directory.join(format!("{} - {}.{extension}",path_name(title,"Vídeo"),id()));if !target.try_exists().map_err(|e|e.to_string())?{return Ok(target);}}
}
pub fn copy_video(source:&Path,root:&Path,student:&str,folder:&str,title:&str)->Result<PathBuf,String> {
    let target=video_path(root,student,folder,title,source.extension().and_then(|s|s.to_str()).unwrap_or("mp4"))?;
    let result=(||->Result<(),String>{let mut input=fs::File::open(source).map_err(|e|e.to_string())?;let mut output=fs::OpenOptions::new().write(true).create_new(true).open(&target).map_err(|e|e.to_string())?;private_file(&target)?;io::copy(&mut input,&mut output).map_err(|e|e.to_string())?;output.sync_all().map_err(|e|e.to_string())})();
    result?;Ok(target)
}

#[cfg(test)]
mod tests {
    #[test] fn videos_are_grouped_and_imports_preserve_originals() {
        let root=std::env::temp_dir().join(format!("n2-video-layout-{}",id()));fs::create_dir_all(&root).unwrap();
        let source=root.join("original.mov");fs::write(&source,b"video fixture").unwrap();
        let first=copy_video(&source,&root,"Ana","Correções de exercícios","Agachamento").unwrap();
        let second=copy_video(&source,&root,"Ana","Correções de exercícios","Agachamento").unwrap();
        assert_eq!(first.parent().unwrap(),root.join("system-videos/N2 Studio/Ana/Correções de exercícios"));
        assert_ne!(first,second);assert_eq!(first.extension().unwrap(),"mov");assert!(first.file_name().unwrap().to_string_lossy().starts_with("Agachamento - "));
        assert_eq!(fs::read(&first).unwrap(),fs::read(&source).unwrap());
        let planned=video_path(&root,"Ana","Planejamentos","Semana 1","mp4").unwrap();assert!(planned.parent().unwrap().ends_with("Ana/Planejamentos"));
        let legacy=root.join("videos/old.mov");fs::create_dir_all(legacy.parent().unwrap()).unwrap();fs::write(&legacy,b"old").unwrap();
        let _=video_path(&root,"Bruno","Evolução","Semana 2","mov").unwrap();assert_eq!(fs::read(legacy).unwrap(),b"old");
        fs::remove_dir_all(root).unwrap();
    }
    #[test] fn video_paths_cannot_escape_and_duplicate_clients_stay_separate() {
        let root=std::env::temp_dir().join(format!("n2-video-safe-{}",id()));
        for name in ["../../Ana", "CON", "NUL.mp4", "", ".", "Ana/Bruno", "A\\B", "A:B", "Ana\n"] {
            let target=video_path(&root,name,"../Evolução","../../teste","../mp4").unwrap();
            assert!(target.starts_with(root.join("system-videos/N2 Studio")));assert_eq!(target.components().count(),root.components().count()+5);
            assert_eq!(target.extension().unwrap(),"mp4");
        }
        let mut lib=Library::examples();let first=lib.students[0].id.clone();lib.students[0].name="Ana".into();
        let mut other=lib.students[0].clone();other.id="another-client".into();other.name="ana".into();lib.students.push(other);
        assert_ne!(lib.student_directory(&first).to_lowercase(),lib.student_directory("another-client").to_lowercase());
        fs::remove_dir_all(root).unwrap();
    }
    #[cfg(unix)]
    #[test] fn video_paths_reject_linked_app_directories() {
        let root=std::env::temp_dir().join(format!("n2-video-link-{}",id()));let outside=root.join("outside");
        fs::create_dir_all(root.join("system-videos")).unwrap();fs::create_dir_all(&outside).unwrap();
        std::os::unix::fs::symlink(&outside,root.join("system-videos/N2 Studio")).unwrap();
        assert!(video_path(&root,"Ana","Evolução","Teste","mov").is_err());assert_eq!(fs::read_dir(outside).unwrap().count(),0);
        fs::remove_dir_all(root).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn unavailable_provider_file_has_deadline_and_preserves_bytes() {
        use std::os::unix::fs::FileTypeExt;
        let dir=std::env::temp_dir().join(format!("n2-read-deadline-{}",super::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let pipe=dir.join("library.json");
        assert!(std::process::Command::new("mkfifo").arg(&pipe).status().unwrap().success());
        assert!(std::fs::symlink_metadata(&pipe).unwrap().file_type().is_fifo());
        let start=std::time::Instant::now();
        assert!(super::Library::load(&dir).is_err());
        assert!(start.elapsed()<std::time::Duration::from_secs(5));
        // Unblock the worker, then remove only this temporary fixture.
        std::fs::write(&pipe,b"{}").unwrap();
        assert!(std::fs::symlink_metadata(&pipe).unwrap().file_type().is_fifo());
        std::fs::remove_dir_all(dir).unwrap();
    }
    use super::*;
    #[test] fn settings_survive_restart_and_preserve_existing_data() {
        let p=std::env::temp_dir().join(format!("n2-settings-{}",id()));
        assert_eq!(Settings::load(&p).unwrap(),Settings::default());
        Library::examples().save(&p).unwrap();CameraShape::Round.save(&p).unwrap();
        let original=fs::read(p.join("library.json")).unwrap();
        let settings=Settings{profile_name:"Nétto 🏋".into(),profession:IDENTITY.into(),height:720,camera:false,microphone:false,system_audio:true,camera_device:"camera-1".into(),microphone_device:"mic-1".into()};
        settings.save(&p).unwrap();assert_eq!(Settings::load(&p).unwrap(),settings);
        assert_eq!(fs::read(p.join("library.json")).unwrap(),original);assert_eq!(CameraShape::load(&p).unwrap(),CameraShape::Round);
        #[cfg(unix)] {use std::os::unix::fs::PermissionsExt;assert_eq!(fs::metadata(p.join("settings.json")).unwrap().permissions().mode()&0o777,0o600);}
        let bytes=fs::read(p.join("settings.json")).unwrap();
        let mut invalid=settings.clone();invalid.profile_name="  ".into();assert!(invalid.save(&p).is_err());
        invalid=settings;invalid.height=999;assert!(invalid.save(&p).is_err());
        assert_eq!(fs::read(p.join("settings.json")).unwrap(),bytes);
        fs::write(p.join("settings.json"),"broken").unwrap();assert!(Settings::load(&p).is_err());
        assert_eq!(fs::read_to_string(p.join("settings.json")).unwrap(),"broken");
        fs::write(p.join("settings.json"),r#"{"profile_name":"Perfil antigo"}"#).unwrap();
        assert_eq!(Settings::load(&p).unwrap(),Settings{profile_name:"Perfil antigo".into(),..Settings::default()});
        fs::remove_dir_all(p).unwrap();
    }
    #[test] fn legacy_identity_migrates_without_losing_preferences() {
        let p=std::env::temp_dir().join(format!("n2-migrate-{}",id()));fs::create_dir_all(&p).unwrap();
        fs::write(p.join("settings.json"),r#"{"profile_name":"Netto","profession":"Antiga","height":720,"camera":false}"#).unwrap();
        let settings=Settings::load(&p).unwrap();assert_eq!(settings.profession,IDENTITY);assert_eq!(settings.profile_name,"Netto");assert_eq!(settings.height,720);assert!(!settings.camera);
        assert_eq!(Settings::load(&p).unwrap(),settings);assert!(fs::read_to_string(p.join("settings.json")).unwrap().contains(IDENTITY));fs::remove_dir_all(p).unwrap();
    }
    #[test] fn folder_deletion_preserves_files_student_and_metadata_after_restart() {
        let p=std::env::temp_dir().join(format!("n2-folder-{}",id()));fs::create_dir_all(&p).unwrap();
        let video=p.join("fixture.mp4");fs::write(&video,b"fixture bytes").unwrap();
        let mut lib=Library::examples();lib.create_folder("  Vazia  ",&p).unwrap();assert!(lib.create_folder("Vazia",&p).is_err());assert!(lib.create_folder(UNFILED,&p).is_err());assert!(lib.create_folder(" ",&p).is_err());lib.recordings[0].file=video.to_string_lossy().into();lib.recordings[0].notes.push(Note{at:2.,text:"Observação".into()});
        let original=lib.recordings[0].clone();let name=original.folder.clone();let expected=lib.recordings.iter().filter(|r|r.folder==name).count();
        lib.save(&p).unwrap();assert_eq!(lib.delete_folder("Vazia",&p).unwrap(),0);assert_eq!(lib.delete_folder(&name,&p).unwrap(),expected);
        let loaded=Library::load(&p).unwrap();let after=loaded.recordings.iter().find(|r|r.id==original.id).unwrap();
        let mut canonical=original.clone();canonical.folder=UNFILED.into();assert_eq!(serde_json::to_value(after).unwrap(),serde_json::to_value(canonical).unwrap());
        assert_eq!(fs::read(&video).unwrap(),b"fixture bytes");assert!(!loaded.folders.contains(&name));assert_eq!(loaded.recordings.len(),6);assert_eq!(loaded.students.len(),3);
        let before=serde_json::to_value(&lib).unwrap();assert!(lib.delete_folder("Inexistente",&p).is_err());assert_eq!(serde_json::to_value(&lib).unwrap(),before);
        // A failed save leaves in-memory organization untouched.
        let blocked=p.join("file");fs::write(&blocked,b"block").unwrap();let name=lib.folders[0].clone();assert!(lib.delete_folder(&name,&blocked).is_err());assert_eq!(serde_json::to_value(&lib).unwrap(),before);
        fs::remove_dir_all(p).unwrap();
    }
    #[test] fn camera_shape_survives_restart_without_changing_library() {
        let p=std::env::temp_dir().join(format!("n2-shape-{}",id()));
        assert_eq!(CameraShape::load(&p).unwrap(),CameraShape::Square);
        Library::examples().save(&p).unwrap();let library=fs::read(p.join("library.json")).unwrap();
        for shape in [CameraShape::Round,CameraShape::Square] {
            shape.save(&p).unwrap();assert_eq!(CameraShape::load(&p).unwrap(),shape);
            assert_eq!(fs::read(p.join("library.json")).unwrap(),library);
            #[cfg(unix)] {use std::os::unix::fs::PermissionsExt;assert_eq!(fs::metadata(p.join("camera-shape.json")).unwrap().permissions().mode()&0o777,0o600);}
        }
        fs::write(p.join("camera-shape.json"),"broken").unwrap();
        assert!(CameraShape::load(&p).is_err());assert_eq!(fs::read_to_string(p.join("camera-shape.json")).unwrap(),"broken");
        fs::remove_dir_all(p).unwrap();
    }
    #[test] fn samples_never_inflate_storage() {let l=Library::examples();assert_eq!(l.total_bytes(),0);assert!(l.recordings.iter().all(|r|r.sample));}
    #[test] fn save_load_and_corruption_preservation() {let p=std::env::temp_dir().join(format!("n2-test-{}",id()));let l=Library::examples();l.save(&p).unwrap();assert_eq!(Library::load(&p).unwrap().students.len(),3);fs::write(p.join("library.json"),"broken").unwrap();assert!(Library::load(&p).is_err());assert_eq!(fs::read_to_string(p.join("library.json")).unwrap(),"broken");fs::remove_dir_all(p).unwrap();}
}

#[cfg(test)]
#[test]
fn missing_files_only_removes_confirmed_absent_local_files(){
    let root=std::env::temp_dir().join(format!("n2-missing-{}",id()));fs::create_dir(&root).unwrap();
    let mut lib=Library::examples();let mut recording=lib.recordings[0].clone();recording.sample=false;recording.file=root.join("video.mov").to_string_lossy().into();lib.recordings=vec![recording];
    fs::write(&lib.recordings[0].file,b"video").unwrap();assert!(lib.missing_files().is_empty());
    fs::remove_file(&lib.recordings[0].file).unwrap();assert_eq!(lib.missing_files().len(),1);
    lib.recordings[0].file=root.join("unavailable/video.mov").to_string_lossy().into();assert!(lib.missing_files().is_empty());
    lib.recordings[0].sample=true;lib.recordings[0].file=root.join("sample.mov").to_string_lossy().into();assert!(lib.missing_files().is_empty());fs::remove_dir_all(root).unwrap();
}
