use std::{io::{BufRead, BufReader, Write}, path::Path, process::{Child, Command, Stdio}, sync::mpsc::{self, Receiver, Sender}, time::{Duration, Instant}};
use serde::Deserialize;
#[derive(Clone,Debug,Deserialize)]
pub struct Source {pub id:u32,pub name:String,pub kind:String}
#[derive(Clone,Debug,Deserialize)]
pub struct Device {pub id:String,pub name:String,pub kind:String}
#[derive(Clone,Debug,Deserialize)]
pub struct Event {pub event:String,#[serde(default)]pub message:String,#[serde(default)]pub duration:f64}
impl Event {
    fn new(event:&str,message:impl Into<String>)->Self{Self{event:event.into(),message:message.into(),duration:0.}}
}
/// The worker owns and reaps the process, even if the UI closes or a pipe breaks.
pub struct Capture {commands:Sender<String>,pub events:Receiver<Event>,preview:Option<PreviewFeed>}
struct PreviewFeed {frames:Receiver<image::RgbaImage>,alive:std::sync::Arc<std::sync::atomic::AtomicBool>}
impl Drop for PreviewFeed {fn drop(&mut self){self.alive.store(false,std::sync::atomic::Ordering::Relaxed);}}
impl PreviewFeed {
    fn open(path:std::path::PathBuf)->Self {
        let(tx,frames)=mpsc::sync_channel(1);
        let alive=std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));let running=alive.clone();
        std::thread::spawn(move||{
            let mut previous=None;
            while running.load(std::sync::atomic::Ordering::Relaxed){
                let modified=std::fs::metadata(&path).and_then(|m|m.modified()).ok();
                if modified.is_some()&&modified!=previous {
                    if let Ok(bytes)=std::fs::read(&path){if let Ok(frame)=image::load_from_memory(&bytes){let _=tx.try_send(frame.into_rgba8());previous=modified;}}
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        });Self{frames,alive}
    }
}
#[derive(Clone,Copy)]
struct Limits {startup:Duration,command:Duration,finish:Duration,cancel:Duration}
impl Default for Limits {
    fn default()->Self{Self{startup:Duration::from_secs(60),command:Duration::from_secs(8),finish:Duration::from_secs(30),cancel:Duration::from_millis(750)}}
}
pub fn helper() -> std::path::PathBuf {
    #[cfg(all(feature="distribution",target_os="windows"))]
    {
        return std::env::current_exe().expect("Cannot locate the installed Studio executable")
            .parent().and_then(std::path::Path::parent).expect("Invalid installed Studio layout")
            .join("Helpers/n2-capture.exe");
    }
    #[cfg(all(feature="distribution",not(target_os="windows")))]
    {
        return std::env::current_exe().unwrap_or_else(|_|std::path::PathBuf::from("/dev/null"))
            .parent().and_then(std::path::Path::parent).unwrap_or(std::path::Path::new("/dev/null"))
            .join("Helpers/N2Capture.app/Contents/MacOS/n2-capture");
    }
    #[cfg(all(not(feature="distribution"),target_os="windows"))]
    { std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("native/bin/windows/n2-capture.exe") }
    #[cfg(all(not(feature="distribution"),not(target_os="windows")))]
    {
    if let Ok(exe)=std::env::current_exe(){if let Some(contents)=exe.parent().and_then(|p|p.parent()){let bundled=contents.join("Helpers/N2Capture.app/Contents/MacOS/n2-capture");if bundled.is_file(){return bundled}}}
    option_env!("N2_CAPTURE_HELPER").unwrap_or("native/bin/n2-capture").into()
    }
}
pub fn sources() -> Result<Vec<Source>,String> {
    query("--sources")
}
pub fn devices()->Result<Vec<Device>,String>{query("--devices")}
fn query<T:serde::de::DeserializeOwned>(argument:&str)->Result<T,String>{
    let mut child=Command::new(helper()).arg(argument).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e|format!("Captura nativa indisponível: {e}"))?;
    // Drain both pipes while waiting; a permission dialog cannot block this job forever.
    let out=child.stdout.take().ok_or("Canal de telas indisponível")?;
    let err=child.stderr.take().ok_or("Canal de diagnóstico indisponível")?;
    let read=|mut pipe:Box<dyn std::io::Read+Send>|std::thread::spawn(move||{let mut bytes=Vec::new();let _=pipe.read_to_end(&mut bytes);bytes});
    let stdout=read(Box::new(out));let stderr=read(Box::new(err));
    let deadline=Instant::now()+Duration::from_secs(45);
    loop{match child.try_wait(){Ok(Some(status))=>{let bytes=stdout.join().unwrap_or_default();let error=stderr.join().unwrap_or_default();if !status.success(){return Err(format!("Não foi possível listar as telas ({status}): {}",String::from_utf8_lossy(&error).trim()))}return serde_json::from_slice(&bytes).map_err(|e|format!("Não foi possível listar as telas: {e}"));},Ok(None)=>{},Err(e)=>{let _=child.kill();let _=child.wait();return Err(e.to_string())}}
        if Instant::now()>=deadline{let _=child.kill();let _=child.wait();return Err("A seleção de tela excedeu 45 segundos. Confira a permissão de gravação da tela e tente novamente.".into())}std::thread::sleep(Duration::from_millis(25));}
}
enum Pipe {Event(Event),Diagnostic(String),Closed,StderrClosed}
impl Capture {
    pub fn start(file:&Path,diagnostics:&Path,source:&Source,camera:bool,mic:bool,audio:bool,height:u32,camera_device:&str,microphone_device:&str,prepare:bool,shape:crate::model::CameraShape)->Result<Self,String>{
        let mut command=Command::new(helper());
        command.args(["--record",file.to_str().ok_or("Caminho inválido")?,"--kind",&source.kind,"--source",&source.id.to_string(),"--height",&height.to_string(),"--camera",if camera{"yes"}else{"no"},"--mic",if mic{"yes"}else{"no"},"--audio",if audio{"yes"}else{"no"}]);
        std::fs::create_dir_all(diagnostics).map_err(|e|e.to_string())?;crate::model::private_dir(diagnostics)?;
        let log=diagnostics.join(format!("{}.capture.log",file.file_stem().ok_or("Nome do vídeo inválido")?.to_string_lossy()));let preview=log.with_extension("preview.jpg");
        command.arg("--camera-device").arg(camera_device).arg("--microphone-device").arg(microphone_device).arg("--preview-file").arg(&preview);
        command.arg("--camera-shape").arg(shape.argument());
        if prepare{command.arg("--prepare");}
        let mut capture=Self::spawn(command,Limits::default(),Some(log))?;
        if camera{capture.preview=Some(PreviewFeed::open(preview));}Ok(capture)
    }
    pub fn frame(&self)->Option<image::RgbaImage>{self.preview.as_ref().and_then(|p|p.frames.try_iter().last())}
    fn spawn(mut command:Command,limits:Limits,log:Option<std::path::PathBuf>)->Result<Self,String>{
        let mut child=command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e|format!("Não foi possível abrir o gravador: {e}"))?;
        let stdout=child.stdout.take().ok_or("Canal de captura indisponível")?;
        let stderr=child.stderr.take().ok_or("Canal de diagnóstico indisponível")?;
        let(tx,pipe)=mpsc::channel();let err_tx=tx.clone();
        std::thread::spawn(move||{for line in BufReader::new(stdout).lines(){match line{Ok(line)=>{let item=match serde_json::from_str::<Event>(&line){Ok(e)=>Pipe::Event(e),Err(_)=>Pipe::Diagnostic(format!("stdout inesperado: {}",line.chars().take(2000).collect::<String>()))};if tx.send(item).is_err(){return}},Err(e)=>{let _=tx.send(Pipe::Diagnostic(format!("Falha ao ler stdout: {e}")));break}}}let _=tx.send(Pipe::Closed);});
        std::thread::spawn(move||{for line in BufReader::new(stderr).lines().map_while(Result::ok){if err_tx.send(Pipe::Diagnostic(line.chars().take(2000).collect())).is_err(){return}}let _=err_tx.send(Pipe::StderrClosed);});
        let(commands,control)=mpsc::channel();let(events_tx,events)=mpsc::channel();
        std::thread::spawn(move||supervise(child,pipe,control,events_tx,limits,log));
        Ok(Self{commands,events,preview:None})
    }
    pub fn send(&mut self,message:&str)->Result<(),String>{self.commands.send(message.into()).map_err(|_|"O gravador já encerrou.".into())}
}
// Losing the UI must finalize an active recording, rather than discard its writer.
impl Drop for Capture {fn drop(&mut self){let _=self.commands.send("stop".into());}}
fn supervise(mut child:Child,pipe:Receiver<Pipe>,control:Receiver<String>,events:Sender<Event>,limits:Limits,log:Option<std::path::PathBuf>){
    let preview_file=log.as_ref().map(|p|p.with_extension("preview.jpg"));
    let started=Instant::now();let mut deadline=started+limits.startup;let mut bounded=true;
    let mut phase="Inicializando o gravador".to_string();let mut diagnostics=String::new();let mut cancelled=false;let mut closed=false;let mut stderr_closed=false;let mut stdout_closed_at=None;let mut exited=None;
    let mut logfile=log.and_then(|path|{let mut options=std::fs::OpenOptions::new();options.write(true).create_new(true);#[cfg(unix)]{use std::os::unix::fs::OpenOptionsExt;options.mode(0o600);}options.open(path).ok()});
    let terminal='running:loop{
        for item in pipe.try_iter(){match item{
            Pipe::Closed=>{closed=true;stdout_closed_at=Some(Instant::now());},
            Pipe::StderrClosed=>stderr_closed=true,
            Pipe::Diagnostic(line)=>{if let Some(log)=logfile.as_mut(){let _=writeln!(log,"{:.3} stderr/protocol {line}",started.elapsed().as_secs_f64());}diagnostics=line;},
            Pipe::Event(e)=>{
                if let Some(log)=logfile.as_mut(){let _=writeln!(log,"{:.3} {} {} {}",started.elapsed().as_secs_f64(),e.event,e.message,e.duration);}
                // A cancel racing the first recorded frame becomes a graceful save.
                if cancelled&&e.event=="finishing"{cancelled=false;deadline=Instant::now()+limits.finish;bounded=true;}
                if cancelled&&!matches!(e.event.as_str(),"saved"|"cancelled"|"error"){continue}
                match e.event.as_str(){
                    "saved"|"error"|"cancelled"=>break 'running e,
                    "stage"|"authorization"=>{phase=e.message.clone();},
                    "recording"|"paused"|"restarted"|"preview"=>{bounded=false;},
                    "finishing"=>{phase="Salvando o vídeo".into();if !bounded{deadline=Instant::now()+limits.finish;}bounded=true;},
                    _=>{}
                }
                // Drop sends stop; keep supervising and saving even without a UI receiver.
                let _=events.send(e);
            }
        }}
        for command in control.try_iter(){
            if command=="cancel"{cancelled=true;deadline=Instant::now()+limits.cancel;bounded=true;}
            else if cancelled{continue}
            else if command=="stop"{if phase!="Salvando o vídeo"{deadline=Instant::now()+limits.finish;}bounded=true;phase="Salvando o vídeo".into();}
            else if command=="record"{deadline=Instant::now()+limits.startup;bounded=true;phase="Iniciando a gravação após a prévia".into();}
            else if matches!(command.as_str(),"pause"|"resume"|"restart"){if !bounded{deadline=Instant::now()+limits.command;}bounded=true;phase=format!("Aguardando resposta a {command}");}
            if let Err(e)=child.stdin.as_mut().ok_or_else(||"Canal de controle fechado".to_string()).and_then(|stdin|writeln!(stdin,"{command}").and_then(|_|stdin.flush()).map_err(|e|e.to_string())){if !cancelled{break 'running Event::new("error",format!("O gravador perdeu o canal de controle: {e}"));}}
        }
        if cancelled && (!bounded || Instant::now()>=deadline){break Event::new("cancelled","Gravação cancelada. Qualquer arquivo parcial foi preservado.")}
        match child.try_wait(){Ok(Some(status))=>{let (_,at)=exited.get_or_insert((status,Instant::now()));if (closed&&stderr_closed)||at.elapsed()>Duration::from_millis(250){if cancelled{break Event::new("cancelled","Gravação cancelada.")}break Event::new("error",format!("O gravador encerrou inesperadamente ({status}) durante: {phase}. {}",diagnostics));}},Ok(None)=>{},Err(e)=>break Event::new("error",format!("Falha ao acompanhar o gravador: {e}"))}
        if closed&&exited.is_none()&&!cancelled&&stdout_closed_at.is_some_and(|at|at.elapsed()>Duration::from_millis(100)){break Event::new("error",format!("O canal de eventos do gravador fechou durante: {phase}. {diagnostics}"))}
        if bounded&&Instant::now()>=deadline{break Event::new("error",format!("Tempo limite excedido: {phase}. O gravador foi encerrado; o arquivo parcial foi preservado. Confira as permissões do N² Squad Studio e tente novamente. {diagnostics}"))}
        std::thread::sleep(Duration::from_millis(10));
    };
    // No wait on the UI thread and no orphan helper after timeout, EOF or cancellation.
    if child.try_wait().ok().flatten().is_none(){let _=child.kill();}let _=child.wait();
    if let Some(path)=preview_file{let _=std::fs::remove_file(path);}
    if let Some(log)=logfile.as_mut(){let _=writeln!(log,"terminal {} {}",terminal.event,terminal.message);}
    let _=events.send(terminal);
}
pub fn probe(path:&Path)->Result<f64,String>{
    match crate::cloud::media_request(serde_json::json!({"action":"probe","file":path})) {Ok(v)=>v["duration"].as_f64().filter(|d|d.is_finite()&&*d>0.).ok_or("Duração inválida".into()),Err(_) if ffprobe().is_file()=>legacy_probe(path),Err(e)=>Err(e)}
}
pub fn thumbnail(path:&Path,at:f64)->Result<image::RgbaImage,String>{
    let output=std::env::temp_dir().join(format!("n2-frame-{}.png",crate::model::id()));
    let native=crate::cloud::media_request(serde_json::json!({"action":"thumbnail","file":path,"at":at,"output":output}));
    let result=match native {Ok(_)=>image::open(&output).map(|i|i.into_rgba8()).map_err(|e|e.to_string()),Err(_) if ffmpeg().is_file()=>legacy_thumbnail(path,at),Err(e)=>Err(e)};
    let _=std::fs::remove_file(output);result
}
pub fn export(input:&Path,output:&Path,start:f64,end:f64,duration:f64,remove:bool)->Result<(),String>{
    if !duration.is_finite()||duration<=0.||!start.is_finite()||!end.is_finite()||start<0.||end<=start||end>duration{return Err("Selecione um intervalo válido.".into())}
    if output.exists(){return Err("Já existe um arquivo no destino. O original foi preservado.".into())}
    // Developer fallback preserves the currently verified editing path. No external
    // binary is required by the native packaged implementation.
    if !is_packaged()&&ffmpeg().is_file(){return legacy_export(input,output,start,end,duration,remove)}
    crate::cloud::media_request(serde_json::json!({"action":"export","file":input,"output":output,"start":start,"end":end,"remove":remove})).map(|_|())
}
fn is_packaged()->bool{std::env::current_exe().ok().is_some_and(|p|p.parent().and_then(|p|p.file_name()).is_some_and(|n|n=="MacOS"))}

fn legacy_probe(path:&Path)->Result<f64,String>{
    let out=Command::new(ffprobe()).args(["-v","error","-show_entries","format=duration","-of","default=noprint_wrappers=1:nokey=1"]).arg(path).output().map_err(|e|e.to_string())?;
    if !out.status.success(){return Err("O arquivo não contém um vídeo válido.".into())}
    let d=String::from_utf8_lossy(&out.stdout).trim().parse::<f64>().map_err(|e|e.to_string())?;
    if !d.is_finite() || d<=0. {return Err("Duração de vídeo inválida".into())} Ok(d)
}
pub fn ffmpeg()->std::path::PathBuf {
    #[cfg(windows)]
    if let Some(path)=std::env::current_exe().ok().and_then(|p|p.parent().map(|d|d.join("ffmpeg.exe"))).filter(|p|p.is_file()){return path;}
    #[cfg(not(windows))]
    if Path::new("/opt/homebrew/bin/ffmpeg").exists(){return "/opt/homebrew/bin/ffmpeg".into();}
    "ffmpeg".into()
}
fn ffprobe()->std::path::PathBuf {
    #[cfg(windows)]
    if let Some(path)=std::env::current_exe().ok().and_then(|p|p.parent().map(|d|d.join("ffprobe.exe"))).filter(|p|p.is_file()){return path;}
    #[cfg(not(windows))]
    if Path::new("/opt/homebrew/bin/ffprobe").exists(){return "/opt/homebrew/bin/ffprobe".into();}
    "ffprobe".into()
}
fn legacy_thumbnail(path:&Path,at:f64)->Result<image::RgbaImage,String>{let out=Command::new(ffmpeg()).args(["-v","error","-ss",&format!("{at:.3}")]).arg("-i").arg(path).args(["-frames:v","1","-vf","scale=960:-1","-f","image2pipe","-vcodec","png","-"]).output().map_err(|e|e.to_string())?;image::load_from_memory(&out.stdout).map(|i|i.into_rgba8()).map_err(|e|e.to_string())}
/// Non-destructive export; timeline removal retains [0,start) and [end,duration].
fn legacy_export(input:&Path,output:&Path,start:f64,end:f64,duration:f64,remove:bool)->Result<(),String>{
    if !duration.is_finite()||duration<=0.||!start.is_finite()||!end.is_finite()||start<0.||end<=start||end>duration{return Err("Selecione um intervalo válido.".into())}
    if output.exists(){return Err("Já existe um arquivo no destino. Escolha outro nome para preservar o original.".into())}
    let mut cmd=Command::new(ffmpeg());cmd.args(["-v","error","-n","-i"]).arg(input);
    // Both audio tracks (microphone/system) are preserved and mixed on native exports.
    let audio_probe=Command::new(ffprobe()).args(["-v","error","-select_streams","a","-show_entries","stream=index","-of","csv=p=0"]).arg(input).output().map_err(|e|e.to_string())?;
    if !audio_probe.status.success(){return Err("Não foi possível ler as faixas do vídeo original.".into())}
    let audio_count=String::from_utf8_lossy(&audio_probe.stdout).lines().filter(|s|!s.trim().is_empty()).count();
    let mut filter=String::new();
    if audio_count>0 {let inputs=(0..audio_count).map(|i|format!("[0:a:{i}]")).collect::<String>();filter.push_str(&format!("{inputs}amix=inputs={audio_count}:normalize=0[audio];"));}
    let ranges:Vec<(f64,f64)>=if remove {vec![(0.,start),(end,duration)].into_iter().filter(|(a,b)|b-a>0.02).collect()}else{vec![(start,end)]};
    if ranges.is_empty(){return Err("O corte removeria o vídeo inteiro.".into())}
    if audio_count>0 && ranges.len()>1 {filter.push_str("[audio]asplit=2[a0][a1];");}
    for(i,(a,b))in ranges.iter().enumerate(){filter.push_str(&format!("[0:v]trim=start={a}:end={b},setpts=PTS-STARTPTS[v{i}];"));if audio_count>0 {let src=if ranges.len()>1{format!("a{i}")}else{"audio".into()};filter.push_str(&format!("[{src}]atrim=start={a}:end={b},asetpts=PTS-STARTPTS[aout{i}];"));}}
    let labels=(0..ranges.len()).map(|i|if audio_count>0{format!("[v{i}][aout{i}]")}else{format!("[v{i}]")}).collect::<String>();
    filter.push_str(&format!("{labels}concat=n={}:v=1:a={}[v]{}",ranges.len(),if audio_count>0{1}else{0},if audio_count>0{"[a]"}else{""}));
    cmd.args(["-filter_complex",&filter,"-map","[v]"]);if audio_count>0{cmd.args(["-map","[a]","-c:a","aac","-b:a","128k"]);}
    cmd.args(["-c:v","libx264","-preset","veryfast","-crf","23","-movflags","+faststart"]).arg(output);
    let out=cmd.output().map_err(|e|e.to_string())?;
    if !out.status.success(){return Err(String::from_utf8_lossy(&out.stderr).chars().take(500).collect())} Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    fn mock(script:&str)->Capture{
        let mut command=Command::new("/bin/sh");command.args(["-c",script]);
        Capture::spawn(command,Limits{startup:Duration::from_millis(200),command:Duration::from_millis(100),finish:Duration::from_millis(150),cancel:Duration::from_millis(40)},None).unwrap()
    }
    #[cfg(unix)]
    fn terminal(capture:&Capture)->Event{
        loop{let e=capture.events.recv_timeout(Duration::from_secs(3)).expect("supervisor must never wait forever");if matches!(e.event.as_str(),"saved"|"error"|"cancelled"){return e}}
    }
    #[test] #[cfg(unix)]
    fn startup_deadline_includes_last_stage_and_malformed_stdout(){
        let c=mock(r#"printf '%s\n' '{"event":"stage","message":"Conectando câmera"}' 'unexpected diagnostic'; while read cmd; do :; done"#);
        let event=terminal(&c);assert_eq!(event.event,"error");assert!(event.message.contains("Tempo limite"));assert!(event.message.contains("Conectando câmera"));assert!(event.message.contains("unexpected diagnostic"));
    }
    #[test] #[cfg(unix)]
    fn helper_exit_preserves_stderr_and_status(){
        let c=mock("echo 'camera service failed' >&2; exit 17");let event=terminal(&c);
        assert_eq!(event.event,"error");assert!(event.message.contains("17"));assert!(event.message.contains("camera service failed"));
    }
    #[test] #[cfg(unix)]
    fn cancellation_works_before_first_event_even_when_helper_ignores_it(){
        let mut c=mock("while read cmd; do :; done");c.send("cancel").unwrap();
        assert_eq!(terminal(&c).event,"cancelled");
    }
    #[test] #[cfg(unix)]
    fn closed_stdout_does_not_leave_recording_active(){
        let c=mock(r#"printf '%s\n' '{"event":"recording"}'; exec 1>&-; while read cmd; do :; done"#);
        let event=terminal(&c);assert_eq!(event.event,"error");assert!(event.message.contains("canal de eventos"));
    }
    #[test] #[cfg(unix)]
    fn finish_and_pause_commands_have_deadlines(){
        for command in ["stop","pause","resume"]{
            let mut c=mock(r#"printf '%s\n' '{"event":"recording"}'; while read cmd; do :; done"#);
            assert_eq!(c.events.recv_timeout(Duration::from_secs(2)).unwrap().event,"recording");c.send(command).unwrap();
            let event=terminal(&c);assert_eq!(event.event,"error");assert!(event.message.contains("Tempo limite"));
        }
    }
    #[test] #[cfg(unix)]
    fn saved_event_is_not_lost_when_helper_exits_immediately(){
        let c=mock(r#"printf '%s\n' '{"event":"finishing"}' '{"event":"saved","duration":2.5}'; exit 0"#);
        let event=terminal(&c);assert_eq!(event.event,"saved");assert_eq!(event.duration,2.5);
    }
    #[test] #[cfg(unix)]
    fn permission_denial_is_delivered_without_waiting_for_deadline(){
        let c=mock(r#"printf '%s\n' '{"event":"authorization","message":"Microfone: acesso negado"}' '{"event":"error","message":"Autorize o microfone nos Ajustes"}'; while read cmd; do :; done"#);
        let event=terminal(&c);assert_eq!(event.event,"error");assert_eq!(event.message,"Autorize o microfone nos Ajustes");
    }
    #[test] #[cfg(unix)]
    fn controls_accept_pause_resume_and_save(){
        let mut c=mock(r#"printf '%s\n' '{"event":"recording"}'; while read cmd; do case "$cmd" in pause) printf '%s\n' '{"event":"paused"}';; resume) printf '%s\n' '{"event":"recording","duration":1.5}';; stop) printf '%s\n' '{"event":"saved","duration":3}'; exit 0;; esac; done"#);
        for (command,ack) in [(None,"recording"),(Some("pause"),"paused"),(Some("resume"),"recording"),(Some("stop"),"saved")]{
            if let Some(command)=command{c.send(command).unwrap();}assert_eq!(c.events.recv_timeout(Duration::from_secs(2)).unwrap().event,ack);
        }
    }

    #[test] #[cfg(unix)]
    fn preview_can_wait_without_recording_and_record_has_a_new_deadline(){
        let mut c=mock(r#"printf '%s\n' '{"event":"preview"}'; while read cmd; do :; done"#);
        assert_eq!(c.events.recv_timeout(Duration::from_secs(2)).unwrap().event,"preview");
        // Readiness stops the startup deadline; preview is allowed to stay open.
        assert!(matches!(c.events.recv_timeout(Duration::from_millis(300)),Err(mpsc::RecvTimeoutError::Timeout)));
        c.send("record").unwrap();
        let event=terminal(&c);assert_eq!(event.event,"error");assert!(event.message.contains("após a prévia"));
    }

    #[test]
    fn preview_feed_delivers_changed_pixels_and_stops_on_drop(){
        let dir=std::env::temp_dir().join(format!("n2-preview-{}",crate::model::id()));
        std::fs::create_dir_all(&dir).unwrap();let file=dir.join("frame.png");
        let feed=PreviewFeed::open(file.clone());
        for color in [[220,10,20,255],[10,20,220,255]] {
            let staged=dir.join("next.png");
            image::RgbaImage::from_pixel(20,15,image::Rgba(color)).save(&staged).unwrap();std::fs::rename(staged,&file).unwrap();
            let received=feed.frames.recv_timeout(Duration::from_secs(2)).unwrap();
            assert_eq!(received.dimensions(),(20,15));assert_eq!(received.get_pixel(10,10).0,color);
        }
        let alive=feed.alive.clone();drop(feed);assert!(!alive.load(std::sync::atomic::Ordering::Relaxed));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test] #[cfg(unix)]
    fn cancel_racing_first_frame_preserves_saved_video(){
        // This race checks graceful finalization, not the separate hard-timeout
        // path. Use the production cancellation budget rather than 40 ms while
        // the parallel media integration test is encoding on the same machine.
        let mut command=Command::new("/bin/sh");command.args(["-c",r#"printf '%s\n' '{"event":"stage","message":"fixture-ready"}'; while read cmd; do case "$cmd" in cancel) printf '%s\n' '{"event":"finishing"}' '{"event":"saved","duration":1.5}'; exit 0;; esac; done"#]);
        let mut c=Capture::spawn(command,Limits{startup:Duration::from_secs(2),finish:Duration::from_secs(2),..Limits::default()},None).unwrap();
        assert_eq!(c.events.recv_timeout(Duration::from_secs(2)).unwrap().message,"fixture-ready");
        c.send("cancel").unwrap();let event=terminal(&c);assert_eq!(event.event,"saved");assert_eq!(event.duration,1.5);
    }

    #[test] #[cfg(unix)]
    fn dropping_ui_requests_finalization_instead_of_cancellation(){
        let dir=std::env::temp_dir().join(format!("n2-detach-{}",crate::model::id()));std::fs::create_dir_all(&dir).unwrap();
        let marker=dir.join("received");let mut command=Command::new("/bin/sh");
        command.env("N2_TEST_MARKER",&marker).args(["-c",r#"printf '%s\n' '{"event":"recording"}'; while read cmd; do printf '%s' "$cmd" > "$N2_TEST_MARKER"; printf '%s\n' '{"event":"saved","duration":2}'; exit 0; done"#]);
        let c=Capture::spawn(command,Limits::default(),None).unwrap();drop(c);
        let deadline=Instant::now()+Duration::from_secs(2);
        while std::fs::read(&marker).unwrap_or_default()!=b"stop"{assert!(Instant::now()<deadline);std::thread::sleep(Duration::from_millis(10));}
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn invalid_ranges_and_existing_destination_preserve_files() {
        let dir=std::env::temp_dir().join(format!("n2-export-{}",crate::model::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let input=dir.join("missing.mp4");let output=dir.join("existing.mp4");
        std::fs::write(&output,b"preserve this video").unwrap();
        assert!(export(&input,&output,0.,1.,2.,false).unwrap_err().contains("destino"));
        assert_eq!(std::fs::read(&output).unwrap(),b"preserve this video");
        for (start,end,duration) in [(0.,1.,f64::NAN),(0.,1.,f64::INFINITY),(-1.,1.,2.),(1.,1.,2.),(0.,2.01,2.)] {
            assert!(export(&input,&dir.join("new.mp4"),start,end,duration,false).is_err());
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Run explicitly with build.sh test -- --include-ignored when FFmpeg is available.
    #[test]
    #[ignore = "requires FFmpeg and ffprobe"]
    fn exports_keep_and_remove_with_and_without_audio() {
        let dir=std::env::temp_dir().join(format!("n2-media-{}",crate::model::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut measurements=vec![];
        for with_audio in [false,true] {
            let input=dir.join(format!("input-{with_audio}.mp4"));
            let mut cmd=Command::new(ffmpeg());
            cmd.args(["-v","error","-f","lavfi","-i","testsrc2=size=320x180:rate=30:duration=3"]);
            if with_audio {cmd.args(["-f","lavfi","-i","sine=frequency=440:sample_rate=48000:duration=3","-f","lavfi","-i","sine=frequency=880:sample_rate=48000:duration=3","-map","0:v","-map","1:a","-map","2:a","-c:a","aac"]);}
            assert!(cmd.args(["-c:v","libx264","-pix_fmt","yuv420p"]).arg(&input).status().unwrap().success());
            let original=std::fs::read(&input).unwrap();
            let duration=probe(&input).unwrap();
            let thumb=thumbnail(&input,0.5).unwrap();
            // Native AVFoundation preserves small-source dimensions; FFmpeg may upscale.
            assert!((320..=960).contains(&thumb.width()));
            assert!((thumb.width() as f64 / thumb.height() as f64 - 16.0/9.0).abs()<0.02);
            for remove in [false,true] {
                let output=dir.join(format!("export-{with_audio}-{remove}.mp4"));
                export(&input,&output,0.5,2.,duration,remove).unwrap();
                let observed=probe(&output).unwrap();
                assert!((observed-1.5).abs()<0.15);
                assert_eq!(std::fs::read(&input).unwrap(),original,"Export must preserve original bytes");
                measurements.push(serde_json::json!({"synthetic_input":true,"with_audio":with_audio,"remove_interval":remove,"input_duration":duration,"expected_duration":1.5,"observed_duration":observed,"original_bytes_preserved":true,"output_bytes":std::fs::metadata(&output).unwrap().len()}));
                let audio=Command::new(ffprobe()).args(["-v","error","-select_streams","a","-show_entries","stream=index","-of","csv=p=0"]).arg(&output).output().unwrap();
                assert_eq!(!audio.stdout.is_empty(),with_audio);
            }
            assert!(export(&input,&dir.join("empty.mp4"),0.,duration,duration,true).is_err());
        }
        let report=std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("validation/exports-measured.json");
        std::fs::write(report,serde_json::to_vec_pretty(&measurements).unwrap()).unwrap();
        std::fs::remove_dir_all(dir).unwrap();
    }
}

pub fn local_file_action(path:&Path,trash:bool)->Result<(),String>{
    let metadata=match std::fs::symlink_metadata(path){
        Err(e) if trash && e.kind()==std::io::ErrorKind::NotFound && path.parent().is_some_and(|p|p.is_dir())=>return Ok(()),
        value=>value.map_err(|e|e.to_string())?,
    };
    if !metadata.is_file()||metadata.file_type().is_symlink(){return Err("Arquivo local inválido.".into())}
    let output=Command::new(helper()).arg(if trash{"--trash"}else{"--reveal"}).arg(path).output().map_err(|e|e.to_string())?;
    if !output.status.success(){return Err(String::from_utf8_lossy(&output.stderr).trim().to_string())}Ok(())
}

#[cfg(test)]
#[test]
fn local_actions_reject_directories_and_links_without_touching_files(){
    let root=std::env::temp_dir().join(format!("n2-file-actions-{}",crate::model::id()));
    std::fs::create_dir(&root).unwrap();
    assert!(local_file_action(&root,true).is_err());
    let file=root.join("original.mov");std::fs::write(&file,b"preserve").unwrap();
    #[cfg(unix)] {
        let link=root.join("linked.mov");std::os::unix::fs::symlink(&file,&link).unwrap();
        assert!(local_file_action(&link,true).is_err());assert!(local_file_action(&link,false).is_err());
    }
    assert_eq!(std::fs::read(&file).unwrap(),b"preserve");std::fs::remove_dir_all(root).unwrap();
}
