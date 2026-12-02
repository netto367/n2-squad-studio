mod model;
mod media;
mod sharing;
mod cloud;
mod design;
use eframe::egui::*;
use model::*;
use std::{path::PathBuf, sync::mpsc::{self,Receiver}, time::{Duration,Instant}};

use design::{BG,PANEL,CARD,LINE,TEXT,MUTED,ACCENT as PURPLE};
const GREEN:Color32=MUTED;
#[derive(Clone,PartialEq)] enum Page{Library,Students,Student(String),Storage,Settings,Sharing,Player(String)}
enum Job{Imported(Result<Recording,String>),Exported(Result<Recording,String>),Frame(Result<image::RgbaImage,String>)}
struct Studio {
    cloud:cloud::CloudUI,
    sharing:sharing::Sharing,
    settings:Settings,settings_draft:Settings,settings_error:Option<String>,settings_message:String,avatar:TextureHandle,native_material:bool,
    file_scan:Option<Receiver<Vec<(String,String)>>>,file_scan_at:Instant,
    lib:Library,root:PathBuf,locked:bool,page:Page,query:String,filter:String,folder:String,sort:usize,
    student:String,title:String,category:String,camera:bool,camera_shape:CameraShape,mic:bool,audio:bool,height:u32,
    sources:Vec<media::Source>,source_index:usize,source_job:Option<Receiver<Result<Vec<media::Source>,String>>>,
    devices:Vec<media::Device>,device_job:Option<Receiver<Result<Vec<media::Device>,String>>>,camera_device:String,microphone_device:String,
    camera_texture:Option<TextureHandle>,camera_frame_at:Option<Instant>,
    capture:Option<media::Capture>,capture_file:PathBuf,capture_state:String,capture_detail:String,elapsed:f64,tick:Instant,
    pending:Option<Recording>,job:Option<Receiver<Job>>,texture:Option<TextureHandle>,
    seek:f64,speed:f32,trim_start:f64,trim_end:f64,remove:bool,note:String,
    edit_title:String,edit_student:String,edit_folder:String,toast:String,new_student:bool,new_folder:bool,name:String,focus:String,
    shot:Option<PathBuf>,frame_count:u32,shot_requested:bool,confirm_delete:Option<String>,confirm_folder:Option<String>,show_recorder:bool,thumbs:std::collections::HashMap<String,TextureHandle>,thumb_job:Option<Receiver<(String,Result<image::RgbaImage,String>)>>,
}
fn button(ui:&mut Ui,label:impl Into<WidgetText>,width:f32,primary:bool)->bool {
    let response=ui.add_sized([width,34.],Button::new(label.into().color(if primary{Color32::WHITE}else{TEXT})).fill(if primary{PURPLE}else{CARD}).stroke(Stroke::new(1.0_f32,if primary{PURPLE}else{LINE})).corner_radius(7.));
    if response.hovered()||response.has_focus(){ui.painter().rect_stroke(response.rect.expand(if response.has_focus(){2.}else{0.}),7.,Stroke::new(1.3_f32,PURPLE),StrokeKind::Inside);}
    response.clicked()
}
fn full_button(ui:&mut Ui,label:impl Into<WidgetText>,primary:bool)->bool {let width=ui.available_width();button(ui,label,width,primary)}
fn small(ui:&mut Ui,text:&str){ui.label(RichText::new(text).size(12.).color(MUTED));}
fn pill(ui:&mut Ui,text:&str,color:Color32){Frame::new().fill(if color==PURPLE{design::ACCENT_SOFT}else{PANEL}).corner_radius(5.).inner_margin(Margin::symmetric(8,4)).show(ui,|ui|{ui.label(RichText::new(text).size(11.).color(color));});}
fn tile(ui:&mut Ui,w:f32,n:&str,label:&str,color:Color32){Frame::new().fill(PANEL).stroke(Stroke::new(1.0_f32,LINE)).corner_radius(10.).inner_margin(16.).show(ui,|ui|{ui.set_width((w-34.).max(50.));ui.label(RichText::new(n).size(25.).strong().color(color));small(ui,label);});}
fn device_row(ui:&mut Ui,label:&str,description:&str,value:&mut bool){
    ui.horizontal(|ui|{ui.vertical(|ui|{ui.label(RichText::new(label).size(14.).strong());small(ui,description);});ui.with_layout(Layout::right_to_left(Align::Center),|ui|{ui.checkbox(value,"").on_hover_text(label);});});
}
fn camera_uv(size:Vec2)->Rect {
    let side=size.x.min(size.y);let span=vec2(side/size.x,side/size.y);
    Rect::from_center_size(pos2(0.5,0.5),span)
}
fn camera_image(texture:(TextureId,Vec2),side:f32,shape:CameraShape)->Image<'static> {
    let radius=if shape==CameraShape::Round{side/2.}else{side*0.05};
    // UVs already select a square. Size that crop, rather than fitting the
    // original rectangular texture, which would squash it into an oval.
    Image::new(texture).uv(camera_uv(texture.1)).maintain_aspect_ratio(false)
        .fit_to_exact_size(vec2(side,side)).corner_radius(radius)
}
#[cfg(test)]
mod camera_tests {
    use super::*;
    #[test] fn camera_crop_is_centered_without_stretching_landscape_or_portrait() {
        for size in [vec2(640.,480.),vec2(480.,640.),vec2(1920.,1080.),vec2(360.,360.)] {
            let uv=camera_uv(size);
            assert_eq!(uv.center(),pos2(0.5,0.5));
            assert!((uv.width()*size.x-uv.height()*size.y).abs()<0.01);
            assert!((uv.width()*size.x-size.x.min(size.y)).abs()<0.01);
            for shape in [CameraShape::Square,CameraShape::Round] {
                let image=camera_image((TextureId::User(0),size),234.,shape);
                assert_eq!(image.calc_size(vec2(400.,400.),Some(size)),vec2(234.,234.));
                assert_eq!(image.image_options().uv,uv);
            }
        }
    }
}
impl Studio {
    fn new(cc:&eframe::CreationContext<'_>,shot:Option<PathBuf>)->Self {
        Self::with_context(&cc.egui_ctx,root(),shot,design::material(cc))
    }
    fn with_context(ctx:&Context,root:PathBuf,shot:Option<PathBuf>,native_material:bool)->Self {
        design::setup(ctx);
        let (lib,locked,mut toast)=match Library::load(&root){Ok(l)=>(l,false,String::new()),Err(e)=>(Library::default(),true,e)};
        let camera_shape=CameraShape::load(&root).unwrap_or_else(|e|{toast=e;CameraShape::default()});
        let (settings,settings_error)=match Settings::load(&root){Ok(s)=>(s,None),Err(e)=>{toast=e.clone();(Settings::default(),Some(e))}};
        let avatar_image=image::load_from_memory(include_bytes!("../assets/AppIcon.png")).unwrap().to_rgba8();
        let avatar=ctx.load_texture("avatar",ColorImage::from_rgba_unmultiplied([avatar_image.width()as usize,avatar_image.height()as usize],avatar_image.as_raw()),TextureOptions::LINEAR);
        let student=lib.students.first().map(|s|s.id.clone()).unwrap_or_default();
        let category=lib.folders.first().cloned().unwrap_or("Correções de exercícios".into());
        Self{cloud:cloud::CloudUI::new(&root),sharing:sharing::Sharing::default(),camera:settings.camera,mic:settings.microphone,audio:settings.system_audio,height:settings.height,camera_device:settings.camera_device.clone(),microphone_device:settings.microphone_device.clone(),settings_draft:settings.clone(),settings,settings_error,settings_message:String::new(),avatar,native_material,file_scan:None,file_scan_at:Instant::now(),lib,root,locked,page:if std::env::args().any(|a|a=="--sharing"){Page::Sharing}else if std::env::args().any(|a|a=="--settings"){Page::Settings}else{Page::Library},query:String::new(),filter:if std::env::args().any(|a|a=="--preview"){ "Exemplos".into() }else{"Todas".into()},folder:String::new(),sort:0,student,title:"".into(),category,camera_shape,sources:vec![],source_index:0,source_job:None,devices:vec![],device_job:None,camera_texture:None,camera_frame_at:None,capture:None,capture_file:PathBuf::new(),capture_state:"idle".into(),capture_detail:String::new(),elapsed:0.,tick:Instant::now(),pending:None,job:None,texture:None,seek:0.,speed:1.,trim_start:0.,trim_end:0.,remove:false,note:String::new(),edit_title:String::new(),edit_student:String::new(),edit_folder:String::new(),toast,new_student:false,new_folder:false,name:String::new(),focus:String::new(),shot,frame_count:0,shot_requested:false,confirm_delete:None,confirm_folder:None,show_recorder:std::env::args().any(|a|a=="--recorder"),thumbs:Default::default(),thumb_job:None}
    }
    fn save(&mut self)->bool{if self.locked{self.toast="Biblioteca bloqueada para preservar o arquivo original.".into();return false} if let Err(e)=self.lib.save(&self.root){self.toast=format!("Não foi possível salvar: {e}");return false}true}
    fn select(&mut self,r:&Recording,ctx:&Context){self.edit_title=r.title.clone();self.edit_student=r.student_id.clone();self.edit_folder=r.folder.clone();self.page=Page::Player(r.id.clone());self.seek=0.;self.trim_start=0.;self.trim_end=r.duration;self.texture=None;if !r.sample{self.load_frame(r.file.clone(),ctx);} }
    fn load_frame(&mut self,file:String,ctx:&Context){if self.job.is_some(){return}let(tx,rx)=mpsc::channel();let ctx=ctx.clone();self.job=Some(rx);std::thread::spawn(move||{let _=tx.send(Job::Frame(media::thumbnail(&PathBuf::from(file),0.)));ctx.request_repaint();});}
    fn refresh_sources(&mut self,ctx:&Context){if self.source_job.is_some(){return}let(tx,rx)=mpsc::channel();self.source_job=Some(rx);let c=ctx.clone();std::thread::spawn(move||{let _=tx.send(media::sources());c.request_repaint();});}
    fn refresh_devices(&mut self,ctx:&Context){if self.device_job.is_some(){return}let(tx,rx)=mpsc::channel();self.device_job=Some(rx);let ctx=ctx.clone();std::thread::spawn(move||{let _=tx.send(media::devices());ctx.request_repaint();});}
    fn start(&mut self){
        if self.locked{self.toast="Biblioteca bloqueada para preservar os dados. Consulte a análise.".into();return}
        if self.student.is_empty(){self.toast="Cadastre e selecione um aluno antes de gravar.".into();return}
        let Some(source)=self.sources.get(self.source_index)else{self.toast="Selecione e autorize uma tela ou janela.".into();return};
        let file=match video_path(&self.root,&self.lib.student_directory(&self.student),&self.category,&self.title,"mov"){Ok(file)=>file,Err(e)=>{self.toast=e;return}};
        self.camera_texture=None;self.camera_frame_at=None;
        match media::Capture::start(&file,&self.root.join("capture-logs"),source,self.camera,self.mic,self.audio,self.height,&self.camera_device,&self.microphone_device,self.camera,self.camera_shape){Ok(c)=>{self.capture=Some(c);self.capture_file=file.clone();self.capture_state="starting".into();self.elapsed=0.;self.tick=Instant::now();self.pending=Some(Recording{id:id(),title:if self.title.trim().is_empty(){"Novo feedback".into()}else{self.title.trim().into()},student_id:self.student.clone(),folder:self.category.clone(),file:file.to_string_lossy().into(),duration:0.,bytes:0,created:now(),favorite:false,sample:false,notes:vec![],local_plays:0});self.capture_detail="Inicializando o gravador…".into();self.toast=self.capture_detail.clone();},Err(e)=>self.toast=e}
    }
    fn control(&mut self,cmd:&str){
        let result=self.capture.as_mut().map(|c|c.send(cmd));
        if let Some(Err(e))=result{self.toast=e;self.capture_state="error".into();self.capture=None;self.pending=None;return}
        if self.capture.is_some(){match cmd{
            "pause"=>{self.capture_state="pausing".into();self.capture_detail="Pausando…".into();},
            "resume"=>{self.capture_state="resuming".into();self.capture_detail="Retomando…".into();},_=>{}
        }}
    }
    fn import(&mut self,ctx:&Context){
        if self.locked||self.job.is_some(){return}
        if self.student.is_empty(){self.toast="Cadastre um aluno antes de importar.".into();return}
        if let Some(file)=rfd::FileDialog::new().add_filter("Vídeos",&["mp4","mov","m4v","webm"]).pick_file(){
            let root=self.root.clone();let student=self.student.clone();let student_name=self.lib.student_directory(&student);let folder=self.category.clone();let(tx,rx)=mpsc::channel();self.job=Some(rx);let ctx=ctx.clone();
            std::thread::spawn(move||{let result=(||{let duration=media::probe(&file)?;let dest=copy_video(&file,&root,&student_name,&folder,file.file_stem().and_then(|s|s.to_str()).unwrap_or("Vídeo"))?;Ok(Recording{id:id(),title:file.file_stem().unwrap_or_default().to_string_lossy().into(),student_id:student,folder,file:dest.to_string_lossy().into(),duration,bytes:std::fs::metadata(&dest).map_err(|e|e.to_string())?.len(),created:now(),favorite:false,sample:false,notes:vec![],local_plays:0})})();let _=tx.send(Job::Imported(result));ctx.request_repaint();});
        }
    }
    fn poll(&mut self,ctx:&Context){
        if let Some(frame)=self.capture.as_ref().and_then(|c|c.frame()) {
            let size=[frame.width()as usize,frame.height()as usize];
            let image=ColorImage::from_rgba_unmultiplied(size,frame.as_raw());
            if let Some(texture)=self.camera_texture.as_mut(){texture.set(image,TextureOptions::LINEAR);}else{self.camera_texture=Some(ctx.load_texture("live-camera",image,TextureOptions::LINEAR));}
            self.camera_frame_at=Some(Instant::now());
        }
        if let Some(result)=self.device_job.as_ref().and_then(|r|r.try_recv().ok()){self.device_job=None;match result{Ok(devices)=>self.devices=devices,Err(e)=>self.toast=e}}
        if let Some((id,result))=self.thumb_job.as_ref().and_then(|rx|rx.try_recv().ok()) {self.thumb_job=None;if let Ok(img)=result {let size=[img.width()as usize,img.height()as usize];self.thumbs.insert(id.clone(),ctx.load_texture(id,ColorImage::from_rgba_unmultiplied(size,img.as_raw()),TextureOptions::LINEAR));}}
        self.tick=Instant::now();
        let events:Vec<_>=self.capture.as_ref().map(|c|c.events.try_iter().collect()).unwrap_or_default();
        for e in events{if self.capture_state=="cancelling"&&!matches!(e.event.as_str(),"saved"|"error"|"cancelled"){continue}match e.event.as_str(){
            "stage"|"authorization"=>{self.capture_detail=e.message;},
            "preview"=>{self.capture_state="preview".into();self.capture_detail="Confira sua imagem e clique em Iniciar gravação.".into();self.toast="Câmera ligada para prévia. A gravação ainda não começou.".into();},
            "recording"=>{design::recording_visibility(true);self.capture_state="recording".into();self.elapsed=e.duration;self.capture_detail="Gravando".into();self.toast="Gravação iniciada.".into();},
            "progress"=>{if e.duration.is_finite(){self.elapsed=e.duration;}},
            "restarted"=>{self.elapsed=0.;self.capture_state="starting".into();self.capture_detail="Reiniciando a captura…".into();},
            "paused"=>{self.capture_state="paused".into();self.capture_detail="Pausado".into();},
            "finishing"=>{self.capture_state="finishing".into();self.capture_detail="Salvando vídeo…".into();},
            "saved"=>{
                design::recording_visibility(false);
                if let Some(mut r)=self.pending.take(){r.duration=e.duration;r.bytes=std::fs::metadata(&r.file).map(|m|m.len()).unwrap_or(0);
                    if r.bytes>0&&r.duration.is_finite()&&r.duration>0.{let _=private_file(&PathBuf::from(&r.file));self.lib.recordings.insert(0,r);if self.save(){self.toast="Gravação salva no histórico do aluno.".into();}self.capture_state="idle".into();}
                    else{self.toast="O gravador não gerou um vídeo com duração válida. O arquivo parcial foi preservado.".into();self.capture_state="error".into();}
                }self.capture=None;
            },
            "error"|"cancelled"=>{design::recording_visibility(false);self.capture_state=if e.event=="error"{"error"}else{"idle"}.into();self.toast=e.message;self.capture_detail=self.toast.clone();self.capture=None;self.pending=None;},_=>{}
        }}
        if let Some(result)=self.source_job.as_ref().and_then(|r|r.try_recv().ok()){self.source_job=None;match result{Ok(s)=>{self.sources=s;self.source_index=0;self.toast=if self.sources.is_empty(){"Nenhuma fonte disponível. Confira as permissões do macOS.".into()}else{"Escolha o conteúdo que será gravado.".into()};},Err(e)=>self.toast=e}}
        if let Some(result)=self.job.as_ref().and_then(|r|r.try_recv().ok()){self.job=None;match result{Job::Imported(r)|Job::Exported(r)=>match r{Ok(r)=>{self.lib.recordings.insert(0,r);if self.save(){self.toast="Vídeo salvo na biblioteca e vinculado ao aluno.".into();}},Err(e)=>self.toast=e},Job::Frame(r)=>match r{Ok(img)=>{let size=[img.width()as usize,img.height()as usize];self.texture=Some(ctx.load_texture("preview",ColorImage::from_rgba_unmultiplied(size,img.as_raw()),TextureOptions::LINEAR));},Err(e)=>self.toast=format!("Prévia indisponível: {e}")}}}
    }
    fn close_recorder(&mut self){
        self.show_recorder=false;
        if self.capture_state=="preview" {self.control("cancel");self.capture_state="cancelling".into();}
    }
    fn open_space(&mut self) { self.close_recorder();self.page=Page::Settings;self.settings_draft=self.settings.clone();self.settings_message.clear(); }
    fn remove_folder(&mut self,name:&str) {
        if self.locked { self.toast="Biblioteca bloqueada. A pasta foi preservada.".into();return; }
        match self.lib.delete_folder(name,&self.root) {
            Ok(n)=>{if self.folder==name {self.folder=UNFILED.into();self.page=Page::Library;}if self.category==name {self.category=UNFILED.into();}if self.edit_folder==name {self.edit_folder=UNFILED.into();}if let Some(p)=&mut self.pending {if p.folder==name {p.folder=UNFILED.into();}}self.toast=format!("Pasta excluída. {n} vídeos em Sem pasta.");},
            Err(e)=>self.toast=e,
        }
    }
    fn sidebar(&mut self,ctx:&Context){
        SidePanel::left("navigation").exact_width(design::SIDEBAR).frame(Frame::new().fill(design::sidebar_fill(self.native_material,self.shot.is_some())).inner_margin(Margin::symmetric(16,16))).show(ctx,|ui|{
            ui.horizontal(|ui|{ui.add(Image::new(&self.avatar).fit_to_exact_size(vec2(38.,38.)));ui.vertical(|ui|{ui.label(RichText::new("N² Squad").size(16.).strong());small(ui,"STUDIO");});});
            ui.add_space(18.);if full_button(ui,"+  Novo vídeo",true){self.show_recorder=true;self.refresh_devices(ctx);}ui.add_space(16.);
            for (kind,label,page) in [(0,"Biblioteca",Page::Library),(1,"Alunos",Page::Students),(2,"Compartilhar",Page::Sharing),(3,"Armazenamento",Page::Storage)] {
                let selected=std::mem::discriminant(&self.page)==std::mem::discriminant(&page);
                if design::nav(ui,label,kind,selected).clicked(){self.close_recorder();self.page=page;self.folder.clear();self.query.clear();}
            }
            ui.add_space(24.);ui.horizontal(|ui|{small(ui,"Pastas");ui.with_layout(Layout::right_to_left(Align::Center),|ui|{if ui.small_button("+").on_hover_text("Criar pasta").clicked(){self.new_folder=true;self.name.clear();}});});
            ui.add_space(4.);
            let space=(ui.available_height()-120.).max(60.);
            ScrollArea::vertical().id_salt("folder-list").max_height(space).show(ui,|ui|{
                if design::nav(ui,UNFILED,4,self.folder==UNFILED).clicked(){self.close_recorder();self.folder=UNFILED.into();self.page=Page::Library;}
                for f in self.lib.folders.clone(){if f==UNFILED{continue}
                    let response=design::nav(ui,&f,4,self.folder==f);
                    if response.clicked(){self.close_recorder();self.folder=if self.folder==f{String::new()}else{f.clone()};self.page=Page::Library;}
                    let r=response.rect;response.context_menu(|ui|{if ui.button("Excluir pasta…").clicked(){self.confirm_folder=Some(f.clone());ui.close_menu();}});
                    let mut menu=ui.new_child(UiBuilder::new().id_salt(("folder-menu",&f)).max_rect(Rect::from_min_size(pos2(r.right()-32.,r.center().y-14.),vec2(28.,28.))).layout(Layout::left_to_right(Align::Center)));
                    menu.spacing_mut().button_padding=vec2(6.,0.);
                    menu.spacing_mut().interact_size=vec2(28.,28.);
                    menu.style_mut().visuals.widgets.inactive.bg_fill=Color32::TRANSPARENT;
                    menu.style_mut().visuals.widgets.inactive.weak_bg_fill=Color32::TRANSPARENT;
                    menu.style_mut().visuals.widgets.inactive.bg_stroke=Stroke::NONE;
                    menu.menu_button("…",|ui|{if ui.button("Excluir pasta…").clicked(){self.confirm_folder=Some(f.clone());ui.close_menu();}});

                }
            });
            ui.with_layout(Layout::bottom_up(Align::LEFT),|ui|{
                let (r,response)=ui.allocate_exact_size(vec2(ui.available_width(),66.),Sense::click());
                let on=response.hovered()||response.has_focus()||self.page==Page::Settings;
                ui.painter().rect_filled(r,9.,if on{Color32::from_black_alpha(15)}else{Color32::from_black_alpha(5)});
                ui.painter().rect_stroke(r,9.,Stroke::new(if response.has_focus(){1.5_f32}else{0.7_f32},if response.has_focus(){PURPLE}else{LINE}),StrokeKind::Inside);
                let image_rect=Rect::from_min_size(r.min+vec2(8.,14.),vec2(36.,36.));
                ui.painter().image(self.avatar.id(),image_rect,Rect::from_min_max(pos2(0.06,0.06),pos2(0.94,0.94)),Color32::WHITE);
                ui.painter().text(r.min+vec2(52.,24.),Align2::LEFT_CENTER,"Seu espaço",FontId::proportional(13.),TEXT);
                ui.painter().text(r.min+vec2(52.,43.),Align2::LEFT_CENTER,IDENTITY,FontId::proportional(11.),MUTED);
                response.widget_info(||WidgetInfo::labeled(WidgetType::Button,true,"Seu espaço · Configurações"));
                if response.on_hover_cursor(CursorIcon::PointingHand).on_hover_text("Abrir configurações").clicked(){self.open_space();}
            });
        });
    }
    fn recorder(&mut self,ctx:&Context){
        Window::new("Gravar vídeo").title_bar(false).id(Id::new("recorder")).collapsible(false).resizable(false).vscroll(false).default_width(340.).anchor(Align2::RIGHT_TOP,vec2(-18.,18.)).frame(Frame::window(&ctx.style()).fill(CARD).inner_margin(18.)).show(ctx,|ui|{
            ui.add_space(10.);
            ui.horizontal(|ui|{ui.label(RichText::new("Novo vídeo").size(22.).strong());ui.with_layout(Layout::right_to_left(Align::Center),|ui|{if ui.button("Fechar").clicked(){self.close_recorder();}});});
            small(ui,"Tela, câmera e áudio.");ui.add_space(12.);ui.separator();ui.add_space(12.);
            ui.spacing_mut().scroll.floating=false;
            ScrollArea::vertical().id_salt("recorder-fields").max_height((ctx.screen_rect().height()-200.).max(160.)).auto_shrink([false,true]).show(ui,|ui|{
                if self.capture.is_none(){
                    ui.spacing_mut().interact_size.y=36.;
                    ui.label(RichText::new("Conteúdo da gravação").strong());ui.add_space(4.);
                    if self.sources.is_empty(){if ui.add_enabled(self.source_job.is_none(),Button::new(if self.source_job.is_some(){"Buscando telas…"}else{"Selecionar tela ou janela"}).min_size(vec2(ui.available_width(),40.))).clicked(){self.refresh_sources(ctx);}}
                    else {let name=self.sources.get(self.source_index).map(|s|s.name.as_str()).unwrap_or("Selecionar");ComboBox::from_id_salt("source").width(ui.available_width()).selected_text(name).show_ui(ui,|ui|{for(i,s)in self.sources.iter().enumerate(){ui.selectable_value(&mut self.source_index,i,&s.name);}});if ui.add_enabled(self.source_job.is_none(),Button::new(if self.source_job.is_some(){"Atualizando…"}else{"Trocar tela ou janela"}).frame(false)).clicked(){self.refresh_sources(ctx);}}
                    ui.add_space(14.);
                    Frame::new().fill(PANEL).corner_radius(10.).inner_margin(12.).show(ui,|ui|{
                        device_row(ui,"Câmera","Sua imagem no vídeo",&mut self.camera);ui.separator();
                        device_row(ui,"Microfone","Sua explicação em áudio",&mut self.mic);ui.separator();
                        device_row(ui,"Áudio do sistema","Som dos aplicativos",&mut self.audio);
                    });
                    for (kind,label,selected) in [("camera","Câmera",&mut self.camera_device),("microphone","Microfone",&mut self.microphone_device)]{
                        ui.add_space(6.);small(ui,label);
                        let name=self.devices.iter().find(|d|d.id==*selected).map(|d|d.name.as_str()).unwrap_or("Automático");
                        ComboBox::from_id_salt(kind).width(ui.available_width()).selected_text(name).show_ui(ui,|ui|{
                            ui.selectable_value(selected,String::new(),"Automático");
                            for device in self.devices.iter().filter(|d|d.kind==kind){ui.selectable_value(selected,device.id.clone(),&device.name);}
                        });
                    }
                    if ui.add_enabled(self.device_job.is_none(),Button::new("Atualizar dispositivos").frame(false)).clicked(){
                        self.refresh_devices(ctx);
                    }
                    small(ui,"O áudio do sistema acompanha a tela ou janela escolhida.");
                    ui.add_space(12.);ui.horizontal(|ui|{ui.label("Qualidade");ui.with_layout(Layout::right_to_left(Align::Center),|ui|{ComboBox::from_id_salt("quality").width(115.).selected_text(format!("{}p",self.height)).show_ui(ui,|ui|{ui.selectable_value(&mut self.height,720,"720p");ui.selectable_value(&mut self.height,1080,"1080p");});});});
                    ui.add_space(18.);ui.separator();ui.add_space(18.);
                    ui.label(RichText::new("Detalhes do feedback").strong());ui.add_space(6.);
                    small(ui,"Aluno");ComboBox::from_id_salt("record-student").width(ui.available_width()).selected_text(self.lib.student(&self.student)).show_ui(ui,|ui|{for s in &self.lib.students{ui.selectable_value(&mut self.student,s.id.clone(),&s.name);}});
                    ui.add_space(8.);small(ui,"Título");ui.add_sized([ui.available_width(),36.],TextEdit::singleline(&mut self.title).hint_text("Ex.: Ajuste no agachamento"));
                    ui.add_space(8.);small(ui,"Pasta");ComboBox::from_id_salt("record-folder").width(ui.available_width()).selected_text(&self.category).show_ui(ui,|ui|{ui.selectable_value(&mut self.category,UNFILED.into(),UNFILED);for f in &self.lib.folders{ui.selectable_value(&mut self.category,f.clone(),f);}});
                }
                if self.camera {
                    ui.add_space(10.);small(ui,"Formato da câmera");
                    let mut shape=self.camera_shape;
                    ui.horizontal(|ui|{
                        ui.selectable_value(&mut shape,CameraShape::Square,"Quadrada");
                        ui.selectable_value(&mut shape,CameraShape::Round,"Redonda");
                    });
                    if shape!=self.camera_shape {
                        match shape.save(&self.root){
                            Ok(())=>{self.camera_shape=shape;self.control(&format!("camera-shape:{}",shape.argument()));},
                            Err(e)=>self.toast=format!("Não foi possível salvar o formato: {e}"),
                        }
                    }
                }
                if self.capture.is_some()&&self.camera {
                    ui.label(RichText::new("Sua câmera ao vivo").strong());
                    if let Some(texture)=&self.camera_texture {
                        let side=(ui.available_width().min(234.)/2.).floor()*2.;
                        ui.add(camera_image((texture.id(),texture.size_vec2()),side,self.camera_shape));
                        let fresh=self.camera_frame_at.is_some_and(|at|at.elapsed()<Duration::from_secs(2));
                        small(ui,if fresh{"Imagem ao vivo · bolha externa movível e redimensionável"}else{"Câmera sem atualização recente — confira o dispositivo"});
                    }else{ui.spinner();small(ui,"Aguardando a primeira imagem da câmera…");}
                    if full_button(ui,"Mostrar bolha da câmera",false){self.control("show-camera");}
                }
                ui.add_space(24.);
                if self.capture.is_none(){
                    if self.capture_state=="error"{Frame::new().fill(Color32::from_rgb(255,242,242)).corner_radius(8.).inner_margin(12.).show(ui,|ui|{ui.label(RichText::new(&self.toast).size(12.).color(Color32::from_rgb(167,39,47)));});ui.add_space(12.);}
                    if ui.add_enabled(!self.sources.is_empty()&&self.source_job.is_none(),Button::new(RichText::new(if self.camera{"Ver câmera antes de gravar"}else{"Iniciar gravação"}).color(Color32::WHITE)).fill(PURPLE).corner_radius(8.).min_size(vec2(ui.available_width(),44.))).clicked(){self.start();}
                    ui.add_space(8.);small(ui,"Seus vídeos ficam salvos neste Mac.");
                }else{
                    Frame::new().fill(PANEL).corner_radius(10.).inner_margin(16.).show(ui,|ui|{
                        ui.set_width(ui.available_width());ui.horizontal(|ui|{if matches!(self.capture_state.as_str(),"starting"|"finishing"|"cancelling"|"pausing"|"resuming"){ui.spinner();}ui.label(RichText::new(clock(self.elapsed)).size(32.).monospace().color(if self.capture_state=="recording"{GREEN}else{TEXT}));});
                        ui.label(RichText::new(&self.capture_detail).size(12.).color(MUTED));
                        if self.capture_state=="starting"{small(ui,"A inicialização pode levar até 60 segundos.");}
                    });ui.add_space(12.);
                    if self.capture_state=="preview"{let ready=!self.camera||self.camera_frame_at.is_some_and(|at|at.elapsed()<Duration::from_secs(2));ui.add_enabled_ui(ready,|ui|{if full_button(ui,"Iniciar gravação",true){self.control("record");self.capture_state="starting".into();self.capture_detail="Iniciando a gravação…".into();}});}
                    if matches!(self.capture_state.as_str(),"recording"|"paused"){
                        ui.columns(2,|cols|{if full_button(&mut cols[0],if self.capture_state=="paused"{"Retomar"}else{"Pausar"},false){self.control(if self.capture_state=="paused"{"resume"}else{"pause"});}if full_button(&mut cols[1],"Finalizar",true){self.control("stop");self.capture_state="finishing".into();self.capture_detail="Salvando vídeo…".into();}});
                        if full_button(ui,"Mostrar controles flutuantes",false){self.control("show-controls");}
                    }
                    if matches!(self.capture_state.as_str(),"preview"|"starting")&&full_button(ui,"Desligar câmera e voltar",false){self.control("cancel");self.capture_state="cancelling".into();self.capture_detail="Encerrando a prévia…".into();}
                }
                ui.add_space(20.);
            });
        });
    }
    fn library(&mut self,ui:&mut Ui,ctx:&Context,student:Option<String>){
        if self.locked { ui.heading("Biblioteca indisponível"); ui.label("Os arquivos foram preservados. Confira se estão disponíveis neste Mac e reabra o app."); return; }

        let heading=student.as_ref().map(|s|self.lib.student(s)).unwrap_or("Minha biblioteca".into());
        ui.horizontal(|ui|{ui.vertical(|ui|{ui.label(RichText::new(if student.is_some(){"ACOMPANHAMENTO INDIVIDUAL"}else{"BIBLIOTECA"}).size(10.).color(PURPLE));ui.add_space(4.);ui.label(RichText::new(heading).size(24.).strong());});ui.with_layout(Layout::right_to_left(Align::Center),|ui|{if button(ui,"Importar vídeo",143.,false){self.import(ctx);}});});
        ui.add_space(16.);
        small(ui,"Vídeos e acompanhamento dos alunos");
        ui.add_space(14.);
        ui.horizontal(|ui|{for f in ["Todas","Favoritas","Exemplos"]{if ui.selectable_label(self.filter==f,f).clicked(){self.filter=f.into();}}});ui.add_space(10.);
        ui.horizontal(|ui|{ui.add_sized([ui.available_width()-150.,34.],TextEdit::singleline(&mut self.query).hint_text("Buscar por título, aluno ou pasta…"));ComboBox::from_id_salt("sort").width(125.).selected_text(if self.sort==0{"Mais recentes"}else{"Título A–Z"}).show_ui(ui,|ui|{ui.selectable_value(&mut self.sort,0,"Mais recentes");ui.selectable_value(&mut self.sort,1,"Título A–Z");});});
        if !self.folder.is_empty(){ui.horizontal(|ui|{pill(ui,&self.folder.clone(),PURPLE);if ui.small_button("Limpar filtro").clicked(){self.folder.clear();}});}
        ui.add_space(14.);let q=self.query.to_lowercase();let mut items:Vec<_>=self.lib.recordings.iter().filter(|r|student.as_ref().map(|s|s==&r.student_id).unwrap_or(true)&&(self.folder.is_empty()||self.folder==r.folder||(self.folder==UNFILED&&r.folder.is_empty()))&&(self.filter!="Favoritas"||r.favorite)&&(if self.filter=="Exemplos"{r.sample}else{!r.sample})&&format!("{} {} {}",r.title,self.lib.student(&r.student_id),r.folder).to_lowercase().contains(&q)).cloned().collect();
        if self.sort==0{items.sort_by_key(|r|std::cmp::Reverse(r.created));}else{items.sort_by_key(|r|r.title.to_lowercase());}
        if items.is_empty(){ui.add_space(32.);Frame::new().stroke(Stroke::new(1.0_f32,LINE)).corner_radius(16.).inner_margin(24.).show(ui,|ui|{ui.set_width((ui.available_width()-2.).max(100.));ui.vertical_centered(|ui|{ui.add_space(32.);let(r,_)=ui.allocate_exact_size(vec2(64.,56.),Sense::hover());ui.painter().rect_filled(r,16.,design::ACCENT_SOFT);let c=r.center();ui.painter().rect_stroke(Rect::from_center_size(c-vec2(4.,0.),vec2(25.,20.)),4.,Stroke::new(2.0_f32,PURPLE),StrokeKind::Inside);ui.painter().line_segment([c+vec2(10.,-5.),c+vec2(19.,-10.)],Stroke::new(2.0_f32,PURPLE));ui.painter().line_segment([c+vec2(19.,-10.),c+vec2(19.,10.)],Stroke::new(2.0_f32,PURPLE));ui.painter().line_segment([c+vec2(19.,10.),c+vec2(10.,5.)],Stroke::new(2.0_f32,PURPLE));ui.add_space(20.);ui.label(RichText::new("Sua biblioteca está pronta").size(22.).strong());small(ui,"Grave ou importe seu primeiro vídeo.");ui.add_space(20.);if button(ui,"Gravar vídeo",224.,true){self.show_recorder=true;self.refresh_devices(ctx);}ui.add_space(36.);});});return}
        if self.thumb_job.is_none(){if let Some(r)=items.iter().find(|r|!r.sample&&!self.thumbs.contains_key(&r.id)){let id=r.id.clone();let file=r.file.clone();let(tx,rx)=mpsc::channel();self.thumb_job=Some(rx);let ctx=ctx.clone();std::thread::spawn(move||{let _=tx.send((id,media::thumbnail(&PathBuf::from(file),0.)));ctx.request_repaint();});}}
        let cols=if ui.available_width()>1250.{4}else if ui.available_width()>780.{3}else if ui.available_width()>520.{2}else{1};let card_w=(ui.available_width().min(1140.)-(cols-1)as f32*14.)/cols as f32;
        ScrollArea::vertical().id_salt("videos").show(ui,|ui|{for row in items.chunks(cols){ui.horizontal_top(|ui|{for (j,r)in row.iter().enumerate(){ui.vertical(|ui|{ui.set_width(card_w);Frame::new().fill(PANEL).corner_radius(10.).stroke(Stroke::new(1.0_f32,LINE)).show(ui,|ui|{let(rect,response)=ui.allocate_exact_size(vec2(card_w,card_w*0.5625),Sense::click());if let Some(tex)=self.thumbs.get(&r.id){ui.painter().image(tex.id(),rect,Rect::from_min_max(pos2(0.,0.),pos2(1.,1.)),Color32::WHITE);}else{thumbnail(ui,rect,j+r.title.len()%5,r);}if response.on_hover_cursor(CursorIcon::PointingHand).clicked(){self.select(r,ctx);}Frame::new().inner_margin(12.).show(ui,|ui|{ui.set_width(card_w-24.);small(ui,&self.lib.student(&r.student_id));ui.add_space(3.);if ui.add(Label::new(RichText::new(&r.title).size(14.).strong()).wrap().sense(Sense::click())).clicked(){self.select(r,ctx);}ui.add_space(6.);ui.horizontal(|ui|{ui.label(RichText::new(if r.sample{"Exemplo ilustrativo"}else{"Privado · neste Mac"}).size(10.).color(if r.sample{MUTED}else{GREEN}));ui.with_layout(Layout::right_to_left(Align::Center),|ui|{if !r.sample {ui.menu_button("···",|ui|{if ui.button("Mostrar no Finder").clicked(){if let Err(e)=media::local_file_action(std::path::Path::new(&r.file),false){self.toast=e;}ui.close_menu();}if ui.button("Excluir vídeo").clicked(){self.confirm_delete=Some(r.id.clone());ui.close_menu();}});}if ui.small_button(if r.favorite{"Favorito"}else{"Favoritar"}).on_hover_text("Favoritar").clicked(){if let Some(item)=self.lib.recordings.iter_mut().find(|v|v.id==r.id){item.favorite=!item.favorite;}self.save();}});});});});});}});ui.add_space(14.);}});
    }
    fn students(&mut self,ui:&mut Ui){ui.horizontal(|ui|{ui.label(RichText::new("Meus alunos").size(23.).strong());ui.with_layout(Layout::right_to_left(Align::Center),|ui|{if button(ui,"+  Novo aluno",140.,true){self.new_student=true;self.name.clear();self.focus.clear();}});});small(ui,"Vídeos organizados por aluno.");ui.add_space(25.);for s in self.lib.students.clone(){Frame::new().fill(PANEL).corner_radius(10.).inner_margin(20.).show(ui,|ui|{ui.set_width(ui.available_width());ui.horizontal(|ui|{let(r,_)=ui.allocate_exact_size(vec2(48.,48.),Sense::hover());ui.painter().circle_filled(r.center(),24.,design::ACCENT_SOFT);ui.painter().text(r.center(),Align2::CENTER_CENTER,s.name.chars().next().unwrap_or('A'),FontId::proportional(20.),PURPLE);ui.vertical(|ui|{ui.label(RichText::new(&s.name).strong().size(17.));small(ui,&s.focus);});ui.with_layout(Layout::right_to_left(Align::Center),|ui|{if button(ui,"Ver histórico →",140.,false){self.student=s.id.clone();self.page=Page::Student(s.id.clone());self.filter="Todas".into();self.folder.clear();}let n=self.lib.recordings.iter().filter(|r|r.student_id==s.id&&!r.sample).count();small(ui,&format!("{n} gravações"));});});});ui.add_space(12.);}pill(ui,"Perfis de exemplo · dados fictícios",MUTED);}
    fn storage(&mut self,ui:&mut Ui){ui.label(RichText::new("Armazenamento").size(23.).strong());small(ui,"Gerencie os arquivos que ficam neste computador.");ui.add_space(24.);let width=ui.available_width();tile(ui,width,&format!("{:.2} GB",self.lib.total_bytes()as f64/1e9),"Vídeos registrados na biblioteca",GREEN);ui.add_space(18.);ui.label("O original é preservado ao editar. Cada exportação ocupa espaço adicional.");ui.collapsing("Como o espaço é calculado",|ui|{small(ui,"O total considera os vídeos da biblioteca. Arquivos parciais e órfãos ficam de fora.");});ui.add_space(16.);if button(ui,"Abrir pasta local",180.,false){let _=std::process::Command::new("open").arg(&self.root).spawn();}ui.add_space(18.);pill(ui,if self.cloud.config.available(){"Conexão de nuvem verificada"}else{"Nuvem não conectada"},MUTED);ui.label("Conecte a nuvem em Seu espaço para verificar a disponibilidade de links.");ui.add_space(20.);for r in self.lib.recordings.clone().iter().filter(|r|!r.sample){ui.horizontal(|ui|{ui.label(&r.title);small(ui,&format!("{:.1} MB",r.bytes as f64/1e6));if ui.small_button("Excluir vídeo").clicked(){self.confirm_delete=Some(r.id.clone());}});}}
    fn player(&mut self,ui:&mut Ui,ctx:&Context,id:&str){
        let Some(r)=self.lib.recordings.iter().find(|r|r.id==id).cloned()else{self.page=Page::Library;return};
        if ui.link("←  Voltar à biblioteca").clicked(){self.page=Page::Library;}ui.add_space(8.);ui.label(RichText::new(&r.title).size(24.).strong());ui.horizontal(|ui|{pill(ui,&self.lib.student(&r.student_id),PURPLE);pill(ui,if r.sample{"Exemplo ilustrativo"}else{"Privado · local"},GREEN);});ui.add_space(16.);
        let width=ui.available_width();let(rect,_)=ui.allocate_exact_size(vec2(width,(width*0.52).min(320.)),Sense::hover());if let Some(tex)=&self.texture{ui.painter().image(tex.id(),rect,Rect::from_min_max(pos2(0.,0.),pos2(1.,1.)),Color32::WHITE);}else{thumbnail(ui,rect,0,&r);if r.sample{ui.painter().text(rect.center()+vec2(0.,44.),Align2::CENTER_CENTER,"Exemplo ilustrativo",FontId::proportional(11.),Color32::from_gray(220));}}
        let mut action=0;
        ui.add_space(10.);ui.horizontal(|ui|{if button(ui,if design::inline_playing(){"Pausar"}else{"Reproduzir"},135.,true){if r.sample{self.toast="Este cartão é um exemplo.".into();}else{action=1;if let Some(v)=self.lib.recordings.iter_mut().find(|v|v.id==id){v.local_plays+=1;}self.save();}}small(ui,&format!("{} / {}",clock(self.seek),clock(r.duration)));let previous=self.speed;ComboBox::from_id_salt("speed").selected_text(format!("{}×",self.speed)).show_ui(ui,|ui|{for s in [0.5,0.75,1.,1.25,1.5,2.]{ui.selectable_value(&mut self.speed,s,format!("{s}×"));}});if previous!=self.speed{action=3;}});
        if ui.add(Slider::new(&mut self.seek,0.0..=r.duration).show_value(false).text("Posição")).changed(){action=2;}
        if r.sample {let _=design::inline_player(None,Rect::ZERO,ctx.screen_rect(),0,0.,1.);}
        if !r.sample && self.shot.is_none() {
            let visible=ui.clip_rect().contains_rect(rect)&&!self.show_recorder&&self.confirm_delete.is_none();
            let frame=if visible{rect}else{Rect::from_min_size(rect.min,Vec2::ZERO)};
            match design::inline_player(Some(&r.file),frame,ctx.screen_rect(),action,self.seek,self.speed){Ok(at)=>{if action!=2{self.seek=at;}},Err(e)=>self.toast=e}
            ctx.request_repaint_after(Duration::from_millis(100));
        }
        ui.add_space(14.);
        ui.horizontal(|ui|{ui.label(RichText::new("Editar vídeo").size(17.).strong());pill(ui,"ORIGINAL PRESERVADO",GREEN);});
        ui.horizontal(|ui|{small(ui,"Início");ui.add(DragValue::new(&mut self.trim_start).range(0.0..=r.duration).speed(0.1).suffix(" s"));small(ui,"Fim");ui.add(DragValue::new(&mut self.trim_end).range(0.0..=r.duration).speed(0.1).suffix(" s"));});ui.checkbox(&mut self.remove,"Remover o intervalo selecionado");
        if button(ui,if self.job.is_some(){"Processando…"}else{"Exportar nova versão"},190.,false)&&self.job.is_none(){if r.sample{self.toast="Grave ou importe um vídeo para editar.".into();}else{let mut edited=r.clone();edited.id=model::id();edited.title=format!("{} · editado",r.title);edited.created=now();edited.notes.clear();edited.local_plays=0;let output=match video_path(&self.root,&self.lib.student_directory(&edited.student_id),&edited.folder,&edited.title,"mp4"){Ok(file)=>file,Err(e)=>{self.toast=e;return}};let input=PathBuf::from(&r.file);edited.file=output.to_string_lossy().into();let start=self.trim_start;let end=self.trim_end;let remove=self.remove;let duration=r.duration;let(tx,rx)=mpsc::channel();self.job=Some(rx);let ctx=ctx.clone();std::thread::spawn(move||{let result=media::export(&input,&output,start,end,duration,remove).and_then(|_|{edited.duration=media::probe(&output)?;edited.bytes=std::fs::metadata(&output).map_err(|e|e.to_string())?.len();private_file(&output)?;Ok(edited)});let _=tx.send(Job::Exported(result));ctx.request_repaint();});}}
        ui.add_space(16.);ui.collapsing("Organizar este vídeo",|ui|{
            ui.text_edit_singleline(&mut self.edit_title);
            ComboBox::from_id_salt("edit-student").selected_text(self.lib.student(&self.edit_student)).show_ui(ui,|ui|{for s in &self.lib.students{ui.selectable_value(&mut self.edit_student,s.id.clone(),&s.name);}});
            ComboBox::from_id_salt("edit-folder").selected_text(&self.edit_folder).show_ui(ui,|ui|{ui.selectable_value(&mut self.edit_folder,UNFILED.into(),UNFILED);for f in &self.lib.folders{ui.selectable_value(&mut self.edit_folder,f.clone(),f);}});
            if button(ui,"Salvar organização",180.,false)&&!self.edit_title.trim().is_empty(){if let Some(v)=self.lib.recordings.iter_mut().find(|v|v.id==id){v.title=self.edit_title.trim().into();v.student_id=self.edit_student.clone();v.folder=self.edit_folder.clone();}if self.save(){self.toast="Título, aluno e pasta atualizados.".into();}}
        });
        ui.add_space(16.);ui.label(RichText::new("Anotações do acompanhamento").size(17.).strong());ui.horizontal(|ui|{ui.add_sized([ui.available_width()-95.,34.],TextEdit::singleline(&mut self.note).hint_text("Registre uma observação neste instante…"));if button(ui,"Salvar",80.,false)&&!self.note.trim().is_empty(){if let Some(v)=self.lib.recordings.iter_mut().find(|v|v.id==id){v.notes.push(Note{at:self.seek,text:self.note.trim().into()});}self.note.clear();self.save();}});for note in &r.notes{ui.horizontal(|ui|{if ui.link(clock(note.at)).clicked(){self.seek=note.at;let _=design::inline_player(Some(&r.file),rect,ctx.screen_rect(),2,self.seek,self.speed);}ui.label(&note.text);});}
        ui.add_space(10.);small(ui,&format!("{} aberturas locais do player · sem rastreamento remoto",r.local_plays));ui.add_space(12.);ui.label("Compartilhamento privado");if button(ui,"Preparar página do aluno →",280.,true){self.sharing.select(&r);self.page=Page::Sharing;}small(ui,"A disponibilidade do envio depende da conexão da nuvem.");
    }
    fn save_settings(&mut self) {
        if self.capture.is_some() || self.settings_error.is_some(){return}
        let mut next=self.settings_draft.clone();
        next.profile_name=next.profile_name.trim().into();next.profession=IDENTITY.into();
        match next.save(&self.root) {
            Ok(())=>{
                self.camera=next.camera;self.mic=next.microphone;self.audio=next.system_audio;self.height=next.height;
                self.camera_device=next.camera_device.clone();self.microphone_device=next.microphone_device.clone();
                self.settings_draft=next.clone();self.settings=next;
                self.settings_message="Configurações salvas.".into();self.toast=self.settings_message.clone();
            },
            Err(e)=>self.settings_message=e,
        }
    }
    fn settings_page(&mut self,ui:&mut Ui,ctx:&Context){
        ui.label(RichText::new("Configurações").size(23.).strong());
        small(ui,"Seu perfil e suas preferências neste Mac.");ui.add_space(20.);
        ScrollArea::vertical().id_salt("settings-scroll").show(ui,|ui|{
            ui.set_max_width(ui.available_width().min(700.));

            Frame::new().fill(CARD).stroke(Stroke::new(1.0_f32,LINE)).corner_radius(10.).inner_margin(18.).show(ui,|ui|{
                ui.set_width(ui.available_width());
                ui.horizontal(|ui|{ui.add(Image::new(&self.avatar).fit_to_exact_size(vec2(48.,48.)).corner_radius(12.));ui.vertical(|ui|{ui.label(RichText::new("Seu perfil").size(16.).strong());small(ui,"N² Squad · Profissional");});});
                ui.add_space(14.);ui.label("Nome do perfil");
                ui.add(TextEdit::singleline(&mut self.settings_draft.profile_name).char_limit(60).desired_width(f32::INFINITY).hint_text("Como você quer aparecer"));

            });
            ui.add_space(16.);self.cloud.ui(ui,ctx,&self.root,&self.lib,&self.settings);
            ui.add_space(16.);
            Frame::new().fill(CARD).stroke(Stroke::new(1.0_f32,LINE)).corner_radius(10.).inner_margin(18.).show(ui,|ui|{
                ui.set_width(ui.available_width());ui.label(RichText::new("Preferências de gravação").size(16.).strong());
                small(ui,"Padrões ao abrir o app. Você pode ajustá-los em Novo vídeo.");ui.add_space(12.);
                device_row(ui,"Câmera","Incluir sua imagem",&mut self.settings_draft.camera);ui.separator();
                device_row(ui,"Microfone","Gravar sua voz",&mut self.settings_draft.microphone);ui.separator();
                device_row(ui,"Áudio do sistema","Incluir o som dos aplicativos",&mut self.settings_draft.system_audio);ui.add_space(10.);
                ui.horizontal(|ui|{ui.label("Qualidade padrão");ComboBox::from_id_salt("settings-quality").selected_text(format!("{}p",self.settings_draft.height)).show_ui(ui,|ui|{ui.selectable_value(&mut self.settings_draft.height,720,"720p · arquivos menores");ui.selectable_value(&mut self.settings_draft.height,1080,"1080p · mais detalhes");});});
                for (kind,label,selected) in [("camera","Câmera preferida",&mut self.settings_draft.camera_device),("microphone","Microfone preferido",&mut self.settings_draft.microphone_device)]{
                    ui.label(label);
                    let name=self.devices.iter().find(|d|d.id==*selected).map(|d|d.name.as_str()).unwrap_or(if selected.is_empty(){"Automático"}else{"Dispositivo salvo · atualizar lista"});
                    ComboBox::from_id_salt(("settings-device",kind)).width(ui.available_width()).selected_text(name).show_ui(ui,|ui|{
                        ui.selectable_value(selected,String::new(),"Automático");
                        for device in self.devices.iter().filter(|d|d.kind==kind){ui.selectable_value(selected,device.id.clone(),&device.name);}
                    });
                }
                if ui.add_enabled(self.device_job.is_none(),Button::new("Atualizar dispositivos")).clicked(){self.refresh_devices(ctx);}
            });
            ui.add_space(16.);
            if let Some(error)=&self.settings_error {ui.colored_label(Color32::from_rgb(167,39,47),error);small(ui,"O arquivo foi preservado. Abra a pasta local para recuperá-lo antes de salvar novas configurações.");}
            if self.capture.is_some(){small(ui,"Finalize a gravação ou a prévia para salvar estas preferências.");}
            ui.horizontal(|ui|{
                ui.add_enabled_ui(self.capture.is_none()&&self.settings_error.is_none(),|ui|{if button(ui,"Salvar alterações",170.,true){self.save_settings();}});
                if button(ui,"Descartar alterações",175.,false){self.settings_draft=self.settings.clone();self.settings_message="Alterações descartadas.".into();}
            });
            if !self.settings_message.is_empty(){ui.label(&self.settings_message);}

            ui.add_space(18.);ui.separator();ui.add_space(8.);ui.label(RichText::new("Arquivos e privacidade").strong());
            small(ui,"Perfil e vídeos ficam neste Mac. Nenhum envio automático.");
            if button(ui,"Abrir pasta local",180.,false){let _=std::process::Command::new("open").arg(&self.root).spawn();}
        });
    }
    fn dialogs(&mut self,ctx:&Context){
        if self.new_student{Window::new("Cadastrar aluno").collapsible(false).resizable(false).anchor(Align2::CENTER_CENTER,vec2(0.,0.)).show(ctx,|ui|{ui.set_min_width(320.);ui.label("Nome do aluno");ui.text_edit_singleline(&mut self.name);ui.label("Objetivo ou acompanhamento");ui.text_edit_singleline(&mut self.focus);ui.horizontal(|ui|{if button(ui,"Cancelar",100.,false){self.new_student=false;}if button(ui,"Cadastrar",140.,true)&&!self.name.trim().is_empty(){let s=Student{id:id(),name:self.name.trim().into(),focus:self.focus.trim().into()};self.student=s.id.clone();self.lib.students.push(s);self.save();self.new_student=false;}});});}
        if self.new_folder{Window::new("Nova pasta").collapsible(false).anchor(Align2::CENTER_CENTER,vec2(0.,0.)).show(ctx,|ui|{ui.add(TextEdit::singleline(&mut self.name).hint_text("Nome da pasta").char_limit(60));ui.horizontal(|ui|{if button(ui,"Cancelar",100.,false){self.new_folder=false;}if button(ui,"Criar pasta",140.,true)&&!self.name.trim().is_empty(){if self.locked {self.toast="Biblioteca bloqueada. Nenhuma pasta foi criada.".into();}else{match self.lib.create_folder(&self.name,&self.root){Ok(())=>{self.new_folder=false;self.toast="Pasta criada.".into();},Err(e)=>self.toast=e}}}});});}
        if let Some(id)=self.confirm_delete.clone(){Window::new("Excluir vídeo?").collapsible(false).anchor(Align2::CENTER_CENTER,vec2(0.,0.)).show(ctx,|ui|{ui.set_max_width(360.);ui.label("O arquivo será movido da pasta original para a Lixeira e removido da biblioteca. Links já publicados na nuvem permanecem ativos.");ui.horizontal(|ui|{if button(ui,"Cancelar",110.,false){self.confirm_delete=None;}if button(ui,"Excluir",110.,true){if self.locked{self.toast="Biblioteca bloqueada; nenhum arquivo foi excluído.".into();}else if let Some(r)=self.lib.recordings.iter().find(|r|r.id==id).cloned(){match media::local_file_action(std::path::Path::new(&r.file),true){Ok(())=>{self.lib.recordings.retain(|v|v.id!=id);self.save();self.toast="Vídeo movido para a Lixeira.".into();},Err(e)=>self.toast=e}}self.confirm_delete=None;}});});}
        if let Some(name)=self.confirm_folder.clone(){Window::new("Excluir pasta?").collapsible(false).resizable(false).anchor(Align2::CENTER_CENTER,vec2(0.,0.)).show(ctx,|ui|{
            ui.set_width(340.);ui.label(RichText::new(&name).strong());
            let count=self.lib.recordings.iter().filter(|r|r.folder==name).count();
            ui.label(if count==0{"Esta pasta está vazia.".into()}else{format!("{count} vídeos serão movidos para Sem pasta.")});
            small(ui,"Os arquivos, as anotações e os vínculos dos alunos serão mantidos.");ui.add_space(12.);
            ui.horizontal(|ui|{if button(ui,"Cancelar",120.,false){self.confirm_folder=None;}if button(ui,"Excluir pasta",145.,true){self.remove_folder(&name);self.confirm_folder=None;}});
        });}

    }
}
fn thumbnail(ui:&Ui,r:Rect,index:usize,video:&Recording){
    let p=ui.painter();let colors=[Color32::from_rgb(42,48,61),Color32::from_rgb(48,39,64),Color32::from_rgb(31,55,54),Color32::from_rgb(55,43,43),Color32::from_rgb(35,46,68)];p.rect_filled(r,9.,colors[index%5]);
    let field=Rect::from_min_max(r.min+vec2(r.width()*0.12,18.),r.max-vec2(r.width()*0.12,22.));
    for i in 0..5{let x=field.left()+field.width()*i as f32/4.;p.line_segment([pos2(x,field.top()),pos2(x,field.bottom())],Stroke::new(0.5_f32,Color32::WHITE.gamma_multiply(0.07)));}
    let c=r.center();let accent=if index%2==0{GREEN}else{PURPLE};
    if index%3==0{let pts=[c+vec2(0.,-33.),c+vec2(-2.,-8.),c+vec2(22.,8.),c+vec2(7.,30.)];p.circle_filled(pts[0],9.,MUTED);p.line_segment([pts[0]+vec2(0.,10.),pts[1]],Stroke::new(7.0_f32,MUTED));p.line_segment([pts[1],pts[2]],Stroke::new(7.0_f32,MUTED));p.line_segment([pts[2],pts[3]],Stroke::new(7.0_f32,MUTED));p.line_segment([pts[1],c+vec2(-28.,3.)],Stroke::new(5.0_f32,MUTED));p.line_segment([c+vec2(23.,7.),c+vec2(50.,-17.)],Stroke::new(2.0_f32,accent));p.circle_stroke(pts[2],15.,Stroke::new(1.5_f32,accent));}else{for i in 0..6{let h=15.+((i*17+index*11)%48)as f32;let x=field.left()+i as f32*field.width()/6.;p.rect_filled(Rect::from_min_size(pos2(x,field.bottom()-h),vec2(field.width()/9.,h)),3.,accent.gamma_multiply(0.35+i as f32*0.09));}}
    p.circle_filled(r.center(),20.,Color32::from_black_alpha(120));p.add(Shape::convex_polygon(vec![c+vec2(-5.,-8.),c+vec2(-5.,8.),c+vec2(8.,0.)],Color32::WHITE,Stroke::NONE));
    let badge=Rect::from_min_size(r.right_bottom()-vec2(52.,27.),vec2(43.,19.));p.rect_filled(badge,4.,Color32::from_black_alpha(160));p.text(badge.center(),Align2::CENTER_CENTER,clock(video.duration),FontId::monospace(10.),Color32::WHITE);
    p.text(r.left_top()+vec2(10.,10.),Align2::LEFT_TOP,if video.sample{"EXEMPLO"}else{"VÍDEO LOCAL"},FontId::proportional(9.),MUTED);
}
impl eframe::App for Studio {
    fn clear_color(&self,_:&Visuals)->[f32;4]{if design::sidebar_fill(self.native_material,self.shot.is_some()).a()<255{[0.,0.,0.,0.]}else{egui::Rgba::from(PANEL).to_array()}}
    fn update(&mut self,ctx:&Context,_frame:&mut eframe::Frame){
        if !self.locked && self.shot.is_none(){
            if let Some(missing)=self.file_scan.as_ref().and_then(|rx|rx.try_recv().ok()){
                self.file_scan=None;
                if !missing.is_empty(){let mut next=self.lib.clone();next.recordings.retain(|r|!missing.iter().any(|(id,file)|r.id==*id&&r.file==*file));
                    match next.save(&self.root){Ok(())=>self.lib=next,Err(e)=>self.toast=e}
                }
            }
            if self.file_scan.is_none() && self.file_scan_at.elapsed()>=Duration::from_secs(2){
                self.file_scan_at=Instant::now();let lib=self.lib.clone();let(tx,rx)=mpsc::channel();self.file_scan=Some(rx);let ctx=ctx.clone();
                std::thread::spawn(move||{let _=tx.send(lib.missing_files());ctx.request_repaint();});
            }
            ctx.request_repaint_after(Duration::from_secs(2));
        }
        self.frame_count+=1;self.poll(ctx);self.sharing.poll();self.cloud.poll(&self.root,ctx,&self.lib,&self.settings);
        if let Some(value)=self.cloud.downloaded.take(){
            let r=&value["recording"];let id=r["local_id"].as_str().filter(|s|!s.is_empty()).unwrap_or_else(||r["id"].as_str().unwrap_or("recovered")).to_string();
            let file=value["file"].as_str().unwrap_or("").to_string();let student=r["student_id"].as_str().unwrap_or("").to_string();
            if !self.lib.students.iter().any(|s|s.id==student){self.lib.students.push(Student{id:student.clone(),name:r["student"].as_str().unwrap_or("Aluno recuperado").into(),focus:String::new()});}
            if let Some(existing)=self.lib.recordings.iter_mut().find(|v|v.id==id){if existing.file.is_empty(){existing.file=file;}}else{self.lib.recordings.push(Recording{id,title:r["title"].as_str().unwrap_or("Vídeo recuperado").into(),student_id:student,folder:"Recuperados da nuvem".into(),file,duration:r["duration"].as_f64().unwrap_or(0.),bytes:r["bytes"].as_u64().unwrap_or(0),created:now(),favorite:false,sample:false,notes:vec![],local_plays:0});}
            if !self.lib.folders.iter().any(|f|f=="Recuperados da nuvem"){self.lib.folders.push("Recuperados da nuvem".into());}self.save();
        }

        if let Some(path)=&self.shot{for event in ctx.input(|i|i.events.clone()){if let Event::Screenshot{image,..}=event{let bytes:Vec<u8>=image.pixels.iter().flat_map(|p|p.to_array()).collect();if let Some(parent)=path.parent(){let _=std::fs::create_dir_all(parent);}if let Err(e)=image::save_buffer(path,&bytes,image.width()as u32,image.height()as u32,image::ColorType::Rgba8){eprintln!("Screenshot failed: {e}");}ctx.send_viewport_cmd(ViewportCommand::Close);}}
            if self.frame_count>=120&&!self.shot_requested{ctx.send_viewport_cmd(ViewportCommand::Screenshot(Default::default()));self.shot_requested=true;}ctx.request_repaint();
        }
        self.sidebar(ctx);if self.show_recorder {self.recorder(ctx);}
        TopBottomPanel::bottom("status").frame(Frame::new().fill(BG).inner_margin(Margin::symmetric(22,10))).show(ctx,|ui|{ui.horizontal(|ui|{if self.job.is_some()||self.source_job.is_some(){ui.spinner();}if self.toast.is_empty(){small(ui,"N² Squad Studio");}else{ui.label(RichText::new(&self.toast).size(12.).color(if self.capture_state=="error"{Color32::from_rgb(167,39,47)}else{MUTED}));}});});
        CentralPanel::default().frame(Frame::new().fill(BG).inner_margin(24.)).show(ctx,|ui|{ui.set_max_width(ui.available_width().min(1140.));match self.page.clone(){Page::Library=>self.library(ui,ctx,None),Page::Student(id)=>self.library(ui,ctx,Some(id)),Page::Students=>{ScrollArea::vertical().show(ui,|ui|self.students(ui));},Page::Storage=>{ScrollArea::vertical().show(ui,|ui|self.storage(ui));},Page::Settings=>self.settings_page(ui,ctx),Page::Sharing=>{ScrollArea::vertical().id_salt("sharing").show(ui,|ui|self.sharing.ui(ui,ctx,&self.lib,&self.settings,&self.root,self.locked,&mut self.cloud));},Page::Player(id)=>{ScrollArea::vertical().id_salt("editor").show(ui,|ui|self.player(ui,ctx,&id));}}});self.dialogs(ctx);
        if !matches!(self.page,Page::Player(_)) {let _=design::inline_player(None,Rect::ZERO,ctx.screen_rect(),0,0.,1.);}
        if self.sharing.wants_cloud {self.sharing.wants_cloud=false;self.open_space();}
        if self.capture.is_some(){ctx.request_repaint_after(Duration::from_millis(100));}
        if ctx.input(|i|i.viewport().close_requested())&&self.capture.is_some(){ctx.send_viewport_cmd(ViewportCommand::CancelClose);if matches!(self.capture_state.as_str(),"starting"|"cancelling"){self.control("cancel");self.capture_state="cancelling".into();self.capture_detail="Cancelando a inicialização…".into();}else if self.capture_state!="finishing"{self.control("stop");self.capture_state="finishing".into();self.capture_detail="Salvando antes de fechar…".into();}self.toast="Aguarde o encerramento do gravador para fechar o aplicativo.".into();}
    }
}
fn main()->eframe::Result{
    let args:Vec<_>=std::env::args_os().collect();let shot=args.iter().position(|a|a=="--screenshot").and_then(|i|args.get(i+1)).map(PathBuf::from);
    let inactive=shot.is_some();
    #[allow(unused_mut)]
    let mut viewport=ViewportBuilder::default().with_inner_size(if std::env::args().any(|a|a=="--minimum"){[960.,680.]}else{[1200.,800.]}).with_min_inner_size([960.,680.]).with_transparent(true).with_title("N² Squad Studio").with_icon({let image=image::load_from_memory(include_bytes!("../assets/AppIcon.png")).expect("Ícone PNG válido").resize(256,256,image::imageops::FilterType::Lanczos3).to_rgba8();IconData{width:image.width(),height:image.height(),rgba:image.into_raw()}}).with_active(!inactive);
    #[cfg(target_os="windows")]if inactive{viewport=viewport.with_window_level(WindowLevel::AlwaysOnBottom);}
    let mut options=eframe::NativeOptions{viewport,..Default::default()};
    #[cfg(target_os="macos")]if inactive{options.event_loop_builder=Some(Box::new(|builder|{use winit::platform::macos::EventLoopBuilderExtMacOS;builder.with_activate_ignoring_other_apps(false);}));}
    eframe::run_native("N² Squad Studio",options,Box::new(move|cc|Ok(Box::new(Studio::new(cc,shot)))))
}
#[cfg(test)]
mod visual_tests;
