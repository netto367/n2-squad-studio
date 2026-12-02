use egui::*;
use serde::{Serialize,Deserialize};
use serde_json::{json,Value};
use std::{path::{Path,PathBuf},io::{Write,BufRead,BufReader},process::{Command,Stdio},sync::mpsc::{self,Receiver},time::{Duration,Instant}};
use crate::model::{Library,Settings,private_dir,private_file};
#[derive(Clone,Serialize,Deserialize,Default)]
#[serde(default)]
pub struct Config {pub origin:String,pub provider:String,pub project:String,pub prepared:bool,pub verified:bool,pub owner:String,pub installation:String}
impl Config {
    pub fn load(root:&Path)->Result<Self,String>{let p=root.join("cloud.json");if !p.exists(){return Ok(Self{provider:"vercel".into(),installation:crate::model::id(),..Self::default()})}serde_json::from_slice(&std::fs::read(p).map_err(|e|e.to_string())?).map_err(|_|"Configuração de nuvem inválida. O arquivo foi preservado.".into())}
    pub fn save(&self,root:&Path)->Result<(),String>{std::fs::create_dir_all(root).map_err(|e|e.to_string())?;private_dir(root)?;let p=root.join("cloud.pending.json");std::fs::write(&p,serde_json::to_vec_pretty(self).unwrap()).map_err(|e|e.to_string())?;private_file(&p)?;std::fs::rename(p,root.join("cloud.json")).map_err(|e|e.to_string())}
    pub fn available(&self)->bool{self.verified&&!self.origin.is_empty()&&!self.owner.is_empty()}
}
const SETUP_TIMEOUT:Duration=Duration::from_secs(1800);
const LOGIN_TIMEOUT:Duration=Duration::from_secs(600);
const SYNC_DEBOUNCE:Duration=Duration::from_secs(2);
fn pair_expired(started:Instant,now:Instant,timeout:Duration)->bool{now>=started+timeout}
fn pair_poll_due(started:Instant,next:Instant,now:Instant,timeout:Duration)->bool{now>=next&&!pair_expired(started,now,timeout)}
#[derive(Default)]
struct SyncTracker {last:Option<String>,in_flight:Option<String>,failed:Option<String>,changed_at:Option<Instant>}
impl SyncTracker {
    fn observe(&mut self,signature:&str,now:Instant)->bool {
        if self.last.as_deref()==Some(signature)||self.in_flight.as_deref()==Some(signature)||self.failed.as_deref()==Some(signature){self.changed_at=None;return false}
        let due=*self.changed_at.get_or_insert(now+SYNC_DEBOUNCE);now>=due
    }
    fn start(&mut self,signature:String){self.in_flight=Some(signature);self.changed_at=None;}
    fn succeeded(&mut self){self.last=self.in_flight.take();self.failed=None;self.changed_at=None;}
    fn failed(&mut self){self.failed=self.in_flight.take();self.changed_at=None;}
    fn retry(&mut self){self.failed=None;self.changed_at=None;}
}
pub fn helper()->PathBuf {
    #[cfg(all(feature="distribution",target_os="windows"))]
    {
        return std::env::current_exe().expect("Cannot locate the installed Studio executable")
            .parent().and_then(Path::parent).expect("Invalid installed Studio layout")
            .join("Helpers/n2-cloud.exe");
    }
    #[cfg(all(feature="distribution",not(target_os="windows")))]
    {
        return std::env::current_exe().unwrap_or_else(|_|PathBuf::from("/dev/null"))
            .parent().and_then(Path::parent).unwrap_or(Path::new("/dev/null"))
            .join("Helpers/n2-cloud");
    }
    #[cfg(all(not(feature="distribution"),target_os="windows"))]
    { PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("native/bin/windows/n2-cloud.exe") }
    #[cfg(all(not(feature="distribution"),not(target_os="windows")))]
    {
        let bundled=std::env::current_exe().ok().and_then(|p|p.parent()?.parent().map(|p|p.join("Helpers/n2-cloud")));
        bundled.filter(|p|p.is_file()).unwrap_or_else(||PathBuf::from(env!("N2_CLOUD_HELPER")))
    }
}
pub fn media_request(data:Value)->Result<Value,String>{
    let mut child=Command::new(helper()).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(|_|"Helper nativo indisponível. Recompile o aplicativo.".to_string())?;
    child.stdin.take().unwrap().write_all(data.to_string().as_bytes()).map_err(|e|e.to_string())?;
    let out=child.wait_with_output().map_err(|e|e.to_string())?;
    let value:Value=String::from_utf8_lossy(&out.stdout).lines().last().and_then(|l|serde_json::from_str(l).ok()).ok_or("O helper nativo não respondeu.")?;
    if !out.status.success(){return Err(value["detail"].as_str().unwrap_or("Falha na operação nativa.").into())}Ok(value)
}
pub struct CloudUI {pub config:Config,pub result:Value,pub running:bool,job:Option<Receiver<Value>>,step:usize,error:Option<String>,pub recovered:Option<Value>,pub downloaded:Option<Value>,last_action:String,pair_started:Option<Instant>,poll_at:Option<Instant>,test_due:bool,test_failed:bool,sync_due:bool,sync_attempted:bool,sync_failed:bool,sync_catalog:Value,sync:SyncTracker,broker:String,setup_flow:bool}
const SETUP_BROKER:&str=match option_env!("N2_SETUP_BROKER"){Some(value)=>value,None=>""};
impl CloudUI {
    pub fn new(root:&Path)->Self {let(config,error)=match Config::load(root){Ok(c)=>(c,None),Err(e)=>(Config::default(),Some(e))};let step=if config.available(){2}else if config.origin.is_empty(){0}else{1};let sync_due=config.available();Self{config,result:json!({}),running:false,job:None,step,error,recovered:None,downloaded:None,last_action:String::new(),pair_started:None,poll_at:None,test_due:false,test_failed:false,sync_due,sync_attempted:false,sync_failed:false,sync_catalog:json!({}),sync:SyncTracker::default(),broker:SETUP_BROKER.into(),setup_flow:false}}
    pub fn start(&mut self,mut data:Value,root:&Path,ctx:&Context){
        if self.running{return}self.last_action=data["action"].as_str().unwrap_or("").into();if self.last_action=="setup_start"||self.last_action=="login_start"{self.pair_started=None;self.poll_at=None;self.test_due=false;self.test_failed=false;self.sync_due=false;self.sync_attempted=false;self.sync_failed=false;}if self.last_action=="setup_start"{self.setup_flow=true;}if self.last_action=="login_start"{self.setup_flow=false;}self.running=true;self.result=json!({"state":"working","detail":"Processando…"});let origin=if self.last_action.starts_with("setup_"){self.broker.trim().trim_end_matches('/')}else{self.config.origin.trim().trim_end_matches('/')};data["origin"]=json!(origin);if self.last_action.starts_with("setup_"){data["broker"]=json!(origin);}data["root"]=json!(root.join("cloud"));
        let(tx,rx)=mpsc::channel();self.job=Some(rx);let ctx=ctx.clone();std::thread::spawn(move||{
            let run=||->Result<(),String>{let mut child=Command::new(helper()).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(|_|"Helper nativo não encontrado.".to_string())?;
                child.stdin.take().unwrap().write_all(data.to_string().as_bytes()).map_err(|e|e.to_string())?;
                for line in BufReader::new(child.stdout.take().unwrap()).lines(){if let Ok(event)=serde_json::from_str::<Value>(&line.map_err(|e|e.to_string())?){let _=tx.send(event);ctx.request_repaint();}}let _=child.wait();Ok(())};
            if let Err(e)=run(){let _=tx.send(json!({"state":"failed","detail":e}));}let _=tx.send(json!({"worker_done":true}));ctx.request_repaint();});
    }
    pub fn poll(&mut self,root:&Path,ctx:&Context,lib:&Library,settings:&Settings){
        self.sync_catalog=serde_json::to_value(lib).unwrap_or(json!({}));
        if let Some(records)=self.sync_catalog["recordings"].as_array_mut(){records.retain(|r|r["sample"]!=true);for r in records{r["file"]=json!("");r["local_plays"]=json!(0);}}
        self.sync_catalog["settings"]=serde_json::to_value(settings).unwrap_or(json!({}));
        self.sync_catalog["settings"]["camera_device"]=json!("");self.sync_catalog["settings"]["microphone_device"]=json!("");
        let signature=self.sync_catalog.to_string();
        let mut done=false;let mut update=false;let mut events=Vec::new();
        if let Some(rx)=&self.job{while let Ok(value)=rx.try_recv(){if value["worker_done"]==true{done=true;continue}events.push(value)}}
        if done{self.running=false;self.job=None}
        for value in events{match value["state"].as_str(){
            Some("login_pending")=>{if value["open_url"].as_str().is_some(){self.pair_started=Some(Instant::now());}self.poll_at=Some(Instant::now()+Duration::from_secs(3));},
            Some("authorized")=>{if let Some(origin)=value["origin"].as_str(){self.config.origin=origin.trim_end_matches('/').into();self.config.verified=false;self.config.owner.clear();update=true;}self.setup_flow=false;self.step=2;self.pair_started=None;self.poll_at=None;self.test_due=true;},
            Some("verified")=>{self.config.verified=true;self.config.owner=value["owner"].as_str().unwrap_or("").into();update=true;self.test_due=false;self.test_failed=false;self.sync_due=true;self.sync_attempted=false;},
            Some("synced")=>{self.sync.succeeded();self.sync_due=false;self.sync_attempted=true;self.sync_failed=false;},
            Some("failed")=>{if self.last_action=="login_finish"||self.last_action=="setup_finish"||self.last_action=="setup_start"{self.pair_started=None;self.poll_at=None;self.setup_flow=false;}if self.last_action=="test"{self.test_failed=true;}if self.last_action=="sync"{self.sync.failed();self.sync_due=false;self.sync_failed=true;}},
            Some("disconnected")=>{self.config.verified=false;self.config.owner.clear();self.sync_due=false;self.sync_attempted=false;update=true;},
            Some("recovered")=>self.recovered=Some(value["catalog"].clone()),Some("downloaded")=>self.downloaded=Some(value.clone()),_=>{}
        }
            if let Some(url)=value["open_url"].as_str(){ctx.open_url(OpenUrl::new_tab(url));}self.result=value;
        }
        if update{if let Err(e)=self.config.save(root){self.error=Some(e)}}
        let now=Instant::now();
        let pair_timeout=if self.setup_flow{SETUP_TIMEOUT}else{LOGIN_TIMEOUT};
        if !self.running&&self.pair_started.is_some_and(|started|pair_expired(started,now,pair_timeout)){
            self.pair_started=None;self.poll_at=None;self.setup_flow=false;self.result=json!({"state":"failed","detail":"O pedido de autorização expirou. Inicie novamente."});
        }else if !self.running&&self.pair_started.zip(self.poll_at).is_some_and(|(started,next)|pair_poll_due(started,next,now,pair_timeout)){self.start(json!({"action":if self.setup_flow{"setup_finish"}else{"login_finish"}}),root,ctx);}
        if self.pair_started.is_some(){ctx.request_repaint_after(Duration::from_secs(1));}
        if self.config.available()&&self.sync.observe(&signature,now){self.sync_due=true;self.sync_attempted=false;self.sync_failed=false;}
        if self.sync.changed_at.is_some(){ctx.request_repaint_after(SYNC_DEBOUNCE);}
        if !self.running&&self.test_due{self.test_due=false;self.start(json!({"action":"test"}),root,ctx);}
        else if !self.running&&self.sync_due&&!self.sync_attempted{self.sync_due=false;self.sync_attempted=true;self.sync.start(signature);self.start(json!({"action":"sync","installation":self.config.installation,"catalog":self.sync_catalog.clone()}),root,ctx);}
    }
    pub fn ui(&mut self,ui:&mut Ui,ctx:&Context,root:&Path,_lib:&Library,_settings:&Settings){
        Frame::new().fill(crate::CARD).stroke(Stroke::new(1.0_f32,crate::LINE)).corner_radius(10.).inner_margin(18.).show(ui,|ui|{
            ui.set_width(ui.available_width());
            ui.horizontal(|ui|{ui.label(RichText::new("Sincronização").size(16.).strong());crate::pill(ui,if self.config.available(){"Conectada"}else{"Não configurada"},crate::MUTED);});
            ui.add_space(10.);
            if self.config.available(){
                crate::small(ui,"Catálogo e configurações sincronizam com sua instalação. Os vídeos originais permanecem neste computador.");
                if self.test_failed&&ui.button("Verificar conexão").clicked(){self.test_due=true;self.test_failed=false;}
                if self.sync_failed&&ui.button("Tentar sincronizar novamente").clicked(){self.sync.retry();self.sync_due=true;self.sync_attempted=false;self.sync_failed=false;}
            }else{
                crate::small(ui,"Configure com o agente que instalou o aplicativo. Para usar outro Mac, peça para sincronizar sua instalação existente.");
                ui.hyperlink_to("Abrir instruções de instalação","https://github.com/netto367/n2-squad-studio/blob/studio/INSTALAR-COM-IA.md");
            }
            if self.running{ui.spinner();ctx.request_repaint_after(std::time::Duration::from_millis(100));}
            if let Some(text)=self.result["detail"].as_str(){
                let state=self.result["state"].as_str().unwrap_or("");
                let friendly=match state{"login_pending"=>"Aguardando autorização no navegador…","authorized"=>"Autorização concluída; verificando a conexão…","verified"=>"Conexão verificada; sincronizando metadados…","synced"=>"Conexão e sincronização concluídas.","working"=>"Aguarde…",_=>""};
                if !friendly.is_empty(){ui.label(friendly);}else if !text.is_empty(){ui.label("Não foi possível concluir. Confira a ajuda abaixo.");}
            }
            if self.error.is_some(){ui.colored_label(crate::PURPLE,"As preferências de nuvem precisam de revisão.");}
        });
        ui.add_space(8.);
        ui.collapsing("Detalhes da conexão",|ui|{
            if !self.config.origin.is_empty(){ui.label(&self.config.origin);}
            if let Some(text)=self.result["detail"].as_str(){ui.label(text);}if let Some(error)=&self.error{ui.label(error);}
        });
        if self.config.available() {ui.add_space(14.);
        ui.add_enabled_ui(self.config.available()&&!self.running,|ui|{if ui.button("Recuperar catálogo de outra instalação").clicked(){self.start(json!({"action":"recover"}),root,ctx)}});
        if let Some(value)=&self.recovered{ui.label(format!("{} catálogos recuperados para revisão na pasta cloud. Biblioteca local preservada.",value["snapshots"].as_array().map(|a|a.len()).unwrap_or(0)));}
        let records=self.recovered.as_ref().and_then(|v|v["recordings"].as_array()).cloned().unwrap_or_default();
        for record in records {ui.horizontal(|ui|{ui.label(format!("{} · {}",record["title"].as_str().unwrap_or("Vídeo"),record["student"].as_str().unwrap_or("")));if ui.add_enabled(!self.running,Button::new("Recuperar este vídeo")).clicked(){self.start(json!({"action":"download","id":record["id"]}),root,ctx)}});}

        }
        if !self.config.origin.is_empty() { if ui.add_enabled(!self.running&&!self.config.origin.is_empty(),Button::new("Desconectar este Mac")).clicked(){self.start(json!({"action":"disconnect"}),root,ctx)}ui.label(RichText::new("Desconectar remove a sessão local. Vídeos, catálogo e links remotos permanecem; a integração pode ser revogada no provedor.").small()); }
    }
}
#[cfg(test)]mod tests {use super::*;#[test]fn plan_is_not_connection(){assert!(!Config{prepared:true,origin:"https://example.com".into(),..Config::default()}.available());}#[test]fn corrupt_config_preserved(){let p=std::env::temp_dir().join(format!("cloud-test-{}",crate::model::id()));std::fs::create_dir_all(&p).unwrap();std::fs::write(p.join("cloud.json"),"invalid").unwrap();assert!(Config::load(&p).is_err());assert_eq!(std::fs::read_to_string(p.join("cloud.json")).unwrap(),"invalid");std::fs::remove_dir_all(p).unwrap();}#[test]fn setup_pairing_uses_server_timeout_and_poll_cadence(){let start=Instant::now();let next=start+Duration::from_secs(3);assert!(!pair_poll_due(start,next,start+Duration::from_secs(2),SETUP_TIMEOUT));assert!(pair_poll_due(start,next,start+Duration::from_secs(3),SETUP_TIMEOUT));assert!(!pair_expired(start,start+Duration::from_secs(600),SETUP_TIMEOUT));assert!(pair_expired(start,start+SETUP_TIMEOUT,SETUP_TIMEOUT));assert!(pair_expired(start,start+LOGIN_TIMEOUT,LOGIN_TIMEOUT));}#[test]fn catalog_changes_debounce_and_success_deduplicates(){let start=Instant::now();let mut sync=SyncTracker::default();assert!(!sync.observe("first",start));assert!(!sync.observe("first",start+Duration::from_secs(1)));assert!(sync.observe("first",start+SYNC_DEBOUNCE));sync.start("first".into());assert!(!sync.observe("first",start+Duration::from_secs(3)));sync.succeeded();assert!(!sync.observe("first",start+Duration::from_secs(4)));assert!(!sync.observe("second",start+Duration::from_secs(4)));assert!(sync.observe("second",start+Duration::from_secs(6)));sync.start("second".into());sync.failed();assert!(!sync.observe("second",start+Duration::from_secs(7)));assert!(!sync.observe("third",start+Duration::from_secs(7)));assert!(sync.observe("third",start+Duration::from_secs(9)));}}
