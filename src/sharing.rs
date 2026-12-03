use eframe::egui::*;
use serde_json::{json, Value};
use std::{io::{BufRead,BufReader,Write},path::{Path,PathBuf},process::{Command,Stdio},sync::mpsc::{self,Receiver}};
use crate::model::{Library,Recording,Settings,clock};

pub struct Sharing {
    pub wants_cloud:bool,
    selected:String, title:String, student:String, message:String, password:String, days:u32,
    result:Value, job:Option<Receiver<Value>>, running:bool,
}
impl Default for Sharing {
    fn default()->Self { Self{wants_cloud:false,selected:"demo".into(),title:"Seu próximo passo no agachamento".into(),student:"ana".into(),message:String::new(),password:String::new(),days:7,result:json!({}),job:None,running:false} }
}
impl Sharing {
    pub fn select(&mut self, record:&Recording) {
        if self.running{return}
        self.selected=if record.sample{"demo".into()}else{record.id.clone()};
        self.title=record.title.clone();self.student=record.student_id.clone();self.result=json!({});
    }
    fn script()->PathBuf {
        #[cfg(feature="distribution")]
        {
            return std::env::current_exe().unwrap_or_else(|_|PathBuf::from("/dev/null"))
                .parent().and_then(Path::parent).unwrap_or(Path::new("/dev/null"))
                .join("Resources/sharing/client.py");
        }
        #[cfg(not(feature="distribution"))]
        {
        let bundled=std::env::current_exe().ok().and_then(|p|p.parent()?.parent().map(|p|p.join("Resources/sharing/client.py")));
        bundled.filter(|p|p.parent().is_some_and(|dir|dir.is_dir())).unwrap_or_else(||PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("sharing/client.py"))
        }
    }
    fn start(&mut self, data:Value, ctx:&Context) {
        if self.running{return}
        self.running=true;self.result=json!({"state":"preparing","detail":"Conectando ao servidor deste Mac…"});
        let(tx,rx)=mpsc::channel();self.job=Some(rx);let ctx=ctx.clone();let script=Self::script();
        std::thread::spawn(move||{
            let run=||->Result<(),String>{
                let mut child=Command::new("python3").arg(script).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(|_|"Python 3 não encontrado. Consulte app/sharing/README.md.".to_string())?;
                if let Some(mut input)=child.stdin.take(){input.write_all(data.to_string().as_bytes()).map_err(|e|e.to_string())?;}
                let stdout=child.stdout.take().ok_or("Servidor sem saída")?;
                for line in BufReader::new(stdout).lines(){let line=line.map_err(|e|e.to_string())?;if let Ok(event)=serde_json::from_str::<Value>(&line){let _=tx.send(event);ctx.request_repaint();}}
                if !child.wait().map_err(|e|e.to_string())?.success(){return Err("Operação interrompida. O original foi preservado; tente novamente.".into())}Ok(())
            };
            if let Err(e)=run(){let _=tx.send(json!({"worker_error":e}));}
            let _=tx.send(json!({"worker_done":true}));ctx.request_repaint();
        });
    }
    pub fn poll(&mut self) {
        let mut done=false;
        if let Some(rx)=&self.job{while let Ok(event)=rx.try_recv(){
            if event["worker_done"]==true{done=true;self.running=false;}
            else if let Some(error)=event["worker_error"].as_str(){if self.result["state"]!="failed"{self.result=json!({"state":"failed","detail":error});}}
            else{self.result=event;}
        }}
        if done{self.job=None;}
    }
    fn cloud_panel(&mut self,ui:&mut Ui,ctx:&Context,lib:&Library,settings:&Settings,root:&Path,locked:bool,cloud:&mut crate::cloud::CloudUI) {
        ComboBox::from_id_salt("remote-video").width(450.).selected_text(lib.recordings.iter().find(|r|r.id==self.selected).map(|r|r.title.as_str()).unwrap_or("Selecione uma gravação local")).show_ui(ui,|ui|{for r in lib.recordings.iter().filter(|r|!r.sample&&!r.file.is_empty()){if ui.selectable_value(&mut self.selected,r.id.clone(),&r.title).clicked(){self.title=r.title.clone();self.student=r.student_id.clone();cloud.result=json!({});}}});
        ui.label("Título");ui.text_edit_singleline(&mut self.title);
        ComboBox::from_id_salt("remote-student").selected_text(lib.student(&self.student)).show_ui(ui,|ui|{for s in &lib.students{ui.selectable_value(&mut self.student,s.id.clone(),&s.name);}});
        ui.label("Mensagem");ui.add(TextEdit::multiline(&mut self.message).desired_rows(2).desired_width(650.));
        ui.horizontal(|ui|{ui.label("Expiração em dias");ui.add(DragValue::new(&mut self.days).range(1..=90));ui.label("Senha opcional");ui.add(TextEdit::singleline(&mut self.password).password(true));});
        let valid=!locked&&!self.title.trim().is_empty()&&lib.students.iter().any(|s|s.id==self.student)&&lib.recordings.iter().any(|r|r.id==self.selected&&!r.sample&&!r.file.is_empty());
        crate::small(ui,"Legendas em português geradas neste Mac ao compartilhar. O aluno pode desligá-las.");
        if ui.add_enabled(valid&&!cloud.running,Button::new("Enviar vídeo")).clicked(){let file=lib.recordings.iter().find(|r|r.id==self.selected).unwrap().file.clone();cloud.start(json!({"action":"upload","file":file,"recording":self.selected,"title":self.title,"student_id":self.student,"student":lib.student(&self.student),"professional":settings.profile_name,"message":self.message,"days":self.days,"password":self.password}),root,ctx);self.password.clear();}
        if cloud.running {ui.spinner();if ui.button("Pausar envio · preservar posição").clicked(){let dir=root.join("cloud");let _=std::fs::create_dir_all(&dir);let _=std::fs::write(dir.join("cancel"),"pause");}ctx.request_repaint_after(std::time::Duration::from_millis(100));}
        if cloud.result["state"]=="failed"&&!cloud.running&&ui.button("Cancelar envio pausado · manter original").clicked(){cloud.start(json!({"action":"cancel_upload","recording":self.selected}),root,ctx)}
        if cloud.result["state"]=="uploading"{let sent=cloud.result["sent"].as_f64().unwrap_or(0.);let total=cloud.result["total"].as_f64().unwrap_or(1.).max(1.);ui.add(ProgressBar::new((sent/total)as f32).text(format!("{:.1} / {:.1} MB confirmados",sent/1e6,total/1e6)));}
        if let Some(detail)=cloud.result["detail"].as_str(){ui.label(detail);}
        if cloud.result["state"]=="ready"{if let Some(url)=cloud.result["url"].as_str().map(str::to_owned){ui.label(&url);ui.horizontal(|ui|{if ui.button("Copiar link").clicked(){ctx.copy_text(url.clone());}if ui.button("Ver página").clicked(){ctx.open_url(OpenUrl::new_tab(url));}if ui.button("Revogar link").clicked(){cloud.start(json!({"action":"revoke","hash":cloud.result["hash"]}),root,ctx);}});}}
    }
    pub fn ui(&mut self, ui:&mut Ui,ctx:&Context,lib:&Library,settings:&Settings,root:&Path,locked:bool,cloud:&mut crate::cloud::CloudUI) {
        ui.heading("Compartilhar");
        ui.label(RichText::new("Prepare o vídeo para seu aluno.").color(Color32::from_gray(105)));
        ui.add_space(14.);
        if cloud.config.available() {
            ui.label(RichText::new("Sua nuvem").strong());
            self.cloud_panel(ui,ctx,lib,settings,root,locked,cloud);
            ui.separator();
        } else {
            Frame::new().fill(crate::CARD).stroke(Stroke::new(1.0_f32,crate::LINE)).corner_radius(10.).inner_margin(20.).show(ui,|ui|{
                ui.set_width(ui.available_width());
                ui.label(RichText::new("Envie um vídeo para seu aluno").size(16.).strong());
                crate::small(ui,"O envio online depende da conexão da nuvem.");ui.add_space(14.);
                let videos:Vec<_>=lib.recordings.iter().filter(|r|!r.sample&&!r.file.is_empty()).collect();
                if videos.is_empty(){ui.label("Grave ou importe um vídeo para começar.");}
                else {ui.label("Vídeo");ComboBox::from_id_salt("share-pick-offline").width(ui.available_width().min(480.)).selected_text(videos.iter().find(|r|r.id==self.selected).map(|r|r.title.as_str()).unwrap_or("Selecione um vídeo")).show_ui(ui,|ui|{for r in videos{if ui.selectable_label(self.selected==r.id,&r.title).clicked(){self.select(r);}}});}
                ui.add_space(12.);if crate::button(ui,"Ver sincronização",160.,true){self.wants_cloud=true;}
            });
            ui.add_space(16.);
        }
        Frame::new().fill(crate::PANEL).stroke(Stroke::new(1.0_f32,crate::LINE)).corner_radius(12.).inner_margin(20.).show(ui,|ui|{
            ui.label(RichText::new("Prévia no seu Mac").strong());
            ui.label("Veja como o aluno recebe um vídeo. Esta prévia usa dados fictícios.");
        });
        ui.add_space(12.);
        if ui.button("Ver página de exemplo").clicked(){
            let preview=Self::script().parent().unwrap().join("preview/index.html");
            let _=Command::new("open").arg(preview).spawn();
        }
        ui.label(RichText::new("Respostas simuladas · nada é enviado.").small());
        let packaged=std::env::current_exe().ok().is_some_and(|p|p.parent().and_then(|p|p.file_name()).is_some_and(|n|n=="MacOS"));
        if packaged {ui.add_space(12.);ui.label("O compartilhamento online depende da configuração da nuvem.");return}

        ui.add_space(20.);
        ui.collapsing("Diagnóstico · compartilhamento local",|ui|{
        let previous=self.selected.clone();
        ui.add_enabled_ui(!self.running,|ui|{
            ComboBox::from_id_salt("sharing-video").width(420.).selected_text(if self.selected=="demo"{"Demonstração · vídeo e pessoas fictícios".into()}else{lib.recordings.iter().find(|r|r.id==self.selected).map(|r|r.title.clone()).unwrap_or("Selecione um vídeo".into())}).show_ui(ui,|ui|{
                ui.selectable_value(&mut self.selected,"demo".into(),"Demonstração · vídeo e pessoas fictícios");
                for record in lib.recordings.iter().filter(|r|!r.sample){ui.selectable_value(&mut self.selected,record.id.clone(),&record.title);}
            });
        });
        if previous!=self.selected{self.result=json!({});if let Some(r)=lib.recordings.iter().find(|r|r.id==self.selected){self.title=r.title.clone();self.student=r.student_id.clone();}else{self.title="Seu próximo passo no agachamento".into();}self.password.clear();}
        let demo=self.selected=="demo";
        ui.add_space(10.);
        ui.add_enabled_ui(!self.running,|ui|{
            if !demo {
                ui.label("Título da página");ui.add(TextEdit::singleline(&mut self.title).desired_width(500.));
                ui.label("Aluno");ComboBox::from_id_salt("sharing-student").selected_text(lib.student(&self.student)).show_ui(ui,|ui|{for s in &lib.students{ui.selectable_value(&mut self.student,s.id.clone(),&s.name);}});
                ui.label(format!("Profissional: {}",settings.profile_name));
                ui.label("Mensagem de feedback");ui.add(TextEdit::multiline(&mut self.message).desired_rows(3).desired_width(650.));
            }else{ui.label("Ana Oliveira e Rafael Costa · perfis fictícios. O vídeo de 12 segundos será gerado localmente para a demonstração.");}
            ui.horizontal(|ui|{
                ui.label("Expira em");ComboBox::from_id_salt("sharing-expiry").selected_text(format!("{} dias",self.days)).show_ui(ui,|ui|{for d in [1,7,30]{ui.selectable_value(&mut self.days,d,format!("{d} dias"));}});
                ui.label("Senha opcional");ui.add(TextEdit::singleline(&mut self.password).password(true).hint_text("8 a 128 caracteres").desired_width(220.));
            });
        });
        ui.add_space(12.);
        let state=self.result["state"].as_str().unwrap_or("").to_string();
        let valid_password=self.password.is_empty()||(8..=128).contains(&self.password.chars().count());
        let valid_record=demo||(!locked&&!self.title.trim().is_empty()&&lib.students.iter().any(|s|s.id==self.student)&&lib.recordings.iter().any(|r|r.id==self.selected&&!r.sample));
        let share_root=root.join("sharing");
        ui.horizontal(|ui|{
            let label=if state=="failed"{"Repetir envio local"}else if demo{"Preparar demonstração local"}else{"Enviar vídeo para prévia local"};
            if ui.add_enabled(!self.running&&valid_password&&valid_record&&state!="ready",Button::new(label).min_size(vec2(250.,38.))).clicked(){
                let file=lib.recordings.iter().find(|r|r.id==self.selected).map(|r|r.file.clone()).unwrap_or_default();
                let request=json!({"root":share_root,"action":"upload","recording":self.selected,"demo":demo,"file":file,"title":self.title,"student":lib.student(&self.student),"student_id":self.student,"recording_id":self.selected,"professional":settings.profile_name,"message":self.message,"days":self.days,"password":self.password});
                self.password.clear();self.start(request,ctx);
            }
            if ui.add_enabled(!self.running,Button::new("Recuperar link / atualizar respostas")).clicked(){self.start(json!({"root":share_root,"recording":self.selected,"action":"status"}),ctx);}
        });
        if !valid_password{ui.colored_label(Color32::from_rgb(173,23,65),"Use de 8 a 128 caracteres para proteger o vídeo.");}
        ui.add_space(14.);
        if self.running{ui.horizontal(|ui|{ui.spinner();ui.label(match state.as_str(){"uploading"=>"Enviando arquivo…","processing"=>"Preparando vídeo e capa…",_=>"Preparando…"});});ctx.request_repaint_after(std::time::Duration::from_millis(100));}
        if state=="uploading" {
            let sent=self.result["sent"].as_u64().unwrap_or(0);let total=self.result["total"].as_u64().unwrap_or(1).max(1);
            ui.add(ProgressBar::new(sent as f32/total as f32).text(format!("{:.1} / {:.1} MB transferidos",sent as f64/1e6,total as f64/1e6)));
        }
        if let Some(detail)=self.result["detail"].as_str(){ui.label(detail);}
        if state=="failed"{ui.colored_label(Color32::from_rgb(173,23,65),"O link não foi liberado. O original local permanece disponível para repetir o envio.");}
        if ["revoked","expired"].contains(&state.as_str()){ui.label(if state=="revoked"{"Link revogado. Envie novamente para criar outro."}else{"Link expirado. Envie novamente para criar outro."});}
        if state=="ready" {
            if let Some(url)=self.result["url"].as_str().map(str::to_owned){
                ui.add_space(8.);ui.label(RichText::new("Página pronta neste Mac").strong());
                ui.label(if self.result["protected"]==true{"Protegida por senha · acesso com expiração"}else{"Acesso com expiração · qualquer pessoa com o link poderá abrir quando online"});
                ui.add(TextEdit::singleline(&mut url.clone()).desired_width(700.).interactive(false));
                ui.horizontal(|ui|{
                    if ui.button("Abrir página do aluno ↗").clicked(){ctx.open_url(OpenUrl::new_tab(&url));}
                    if ui.button("Copiar link local").clicked(){ctx.copy_text(url.clone());}
                    if ui.button("Revogar link").clicked(){self.start(json!({"root":share_root,"recording":self.selected,"action":"revoke"}),ctx);}
                });
            }
            ui.add_space(14.);
            if let Some(plays)=self.result["anonymous_play_sessions"].as_u64(){ui.label(format!("{plays} sessões anônimas com evento de reprodução consentido nos últimos 30 dias. Isso não confirma quem assistiu."));}
            if let Some(comments)=self.result["comments"].as_array(){
                ui.label(RichText::new("Respostas recebidas").strong());
                if comments.is_empty(){ui.label("Nenhuma resposta recebida.");}
                for comment in comments{ui.label(format!("{} · {} (nome informado)",clock(comment["at"].as_f64().unwrap_or(0.)),comment["author"].as_str().unwrap_or("")));ui.label(comment["text"].as_str().unwrap_or(""));ui.separator();}
            }
        }
        ui.add_space(20.);ui.separator();
        ui.label("A conexão online precisa estar configurada e verificada para enviar aos alunos.");
        });
    }
}
