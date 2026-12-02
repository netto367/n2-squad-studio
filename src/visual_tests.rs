use super::*;
fn fixture()->(Context,Studio,PathBuf){
    let ctx=Context::default();let root=std::env::temp_dir().join(format!("n2-ui-{}",id()));
    let mut app=Studio::with_context(&ctx,root.clone(),None,false);ctx.style_mut(|s|s.animation_time=0.);app.filter="Exemplos".into();
    app.lib.folders.push("Vazia".into());(ctx,app,root)
}
fn frame(ctx:&Context,app:&mut Studio,size:Vec2,events:Vec<Event>)->FullOutput {
    ctx.run(RawInput{time:Some(ctx.input(|i|i.time+0.1)),screen_rect:Some(Rect::from_min_size(Pos2::ZERO,size)),events,..Default::default()},|ctx|{
        app.sidebar(ctx);
        CentralPanel::default().frame(Frame::new().fill(BG).inner_margin(24.)).show(ctx,|ui|{
            match app.page.clone(){Page::Students=>app.students(ui),Page::Settings=>app.settings_page(ui,ctx),Page::Sharing=>{ScrollArea::vertical().show(ui,|ui|app.sharing.ui(ui,ctx,&app.lib,&app.settings,&app.root,false,&mut app.cloud));},Page::Player(id)=>app.player(ui,ctx,&id),_=>app.library(ui,ctx,None)}
        });
        if app.show_recorder{app.recorder(ctx);}
        app.dialogs(ctx);
    })
}
#[test] fn profile_navigation_and_selected_folder_deletion_use_fixture_only(){
    let(ctx,mut app,root)=fixture();let size=vec2(960.,680.);
    let output=frame(&ctx,&mut app,size,vec![]);
    // Bottom profile is the full button, not just its text.
    let pos=pos2(28.,635.);
    frame(&ctx,&mut app,size,vec![Event::PointerMoved(pos),Event::PointerButton{pos,button:PointerButton::Primary,pressed:true,modifiers:Modifiers::default()}]);
    frame(&ctx,&mut app,size,vec![Event::PointerButton{pos,button:PointerButton::Primary,pressed:false,modifiers:Modifiers::default()}]);
    assert!(app.page==Page::Settings,"Whole profile block must open settings");
    assert_eq!(app.settings_draft.profession,IDENTITY);
    let name=app.lib.folders[0].clone();app.folder=name.clone();app.category=name.clone();app.edit_folder=name.clone();
    let recordings=app.lib.recordings.len();app.remove_folder(&name);
    assert_eq!(app.folder,UNFILED);assert_eq!(app.category,UNFILED);assert_eq!(app.edit_folder,UNFILED);assert!(app.page==Page::Library);
    assert_eq!(Library::load(&root).unwrap().recordings.len(),recordings);
    app.remove_folder("Vazia");assert!(!app.lib.folders.iter().any(|f|f=="Vazia"));
    assert!(!output.shapes.is_empty());std::fs::remove_dir_all(root).unwrap();
}
// Rasterize the actual egui meshes for a reviewable preview in environments
// without WindowServer access. These are explicitly NOT native window captures.
#[test] fn render_fixture_previews_at_usual_and_minimum_sizes(){
    for (name,size,page,recorder) in [
        ("library-usual",vec2(1200.,800.),Page::Library,false),
        ("library-minimum",vec2(960.,680.),Page::Library,false),
        ("students-minimum",vec2(960.,680.),Page::Students,false),
        ("settings-usual",vec2(1200.,800.),Page::Settings,false),
        ("settings-minimum",vec2(960.,680.),Page::Settings,false),
        ("sharing-minimum",vec2(960.,680.),Page::Sharing,false),
        ("recorder-minimum",vec2(960.,680.),Page::Library,true),
        ("player-minimum",vec2(960.,680.),Page::Player("example-0".into()),false),
    ] {
        let(ctx,mut app,root)=fixture();app.page=page;app.show_recorder=recorder;
        let mut textures=std::collections::HashMap::<TextureId,ColorImage>::new();
        for _ in 0..3 {
            let output=frame(&ctx,&mut app,size,vec![]);
            for (id,delta) in output.textures_delta.set {
                let im=match delta.image {ImageData::Color(im)=>(*im).clone(),ImageData::Font(im)=>ColorImage{size:im.size,pixels:im.srgba_pixels(None).collect()}};
                if let Some([x,y])=delta.pos {let old=textures.get_mut(&id).unwrap();for row in 0..im.height(){let start=(row+y)*old.width()+x;old.pixels[start..start+im.width()].copy_from_slice(&im.pixels[row*im.width()..(row+1)*im.width()]);}}
                else {textures.insert(id,im);}
            }
            let primitives=ctx.tessellate(output.shapes,output.pixels_per_point);
            let (w,h)=(size.x as usize,size.y as usize);let mut pixels=vec![[250u8,249,247,255];w*h];
            for primitive in primitives {
                if let egui::epaint::Primitive::Mesh(mesh)=primitive.primitive {
                    let Some(tex)=textures.get(&mesh.texture_id) else {continue};
                    for t in mesh.indices.chunks_exact(3){let a=mesh.vertices[t[0]as usize];let b=mesh.vertices[t[1]as usize];let c=mesh.vertices[t[2]as usize];
                        let cross=|p:Vec2,q:Vec2|p.x*q.y-p.y*q.x;
                        let area=cross(b.pos-a.pos,c.pos-a.pos);if area.abs()<0.0001{continue}
                        let min=pos2(a.pos.x.min(b.pos.x).min(c.pos.x),a.pos.y.min(b.pos.y).min(c.pos.y)).max(primitive.clip_rect.min).max(Pos2::ZERO);
                        let max=pos2(a.pos.x.max(b.pos.x).max(c.pos.x),a.pos.y.max(b.pos.y).max(c.pos.y)).min(primitive.clip_rect.max).min(pos2(size.x,size.y));
                        for y in min.y.floor()as usize..max.y.ceil().min(size.y)as usize {for x in min.x.floor()as usize..max.x.ceil().min(size.x)as usize {
                            let p=pos2(x as f32+0.5,y as f32+0.5);let u=cross(b.pos-p,c.pos-p)/area;let v=cross(c.pos-p,a.pos-p)/area;let z=1.-u-v;
                            if u<0.||v<0.||z<0.{continue}
                            let uv=a.uv.to_vec2()*u+b.uv.to_vec2()*v+c.uv.to_vec2()*z;
                            let tx=(uv.x*tex.width()as f32).clamp(0.,tex.width()as f32-1.)as usize;let ty=(uv.y*tex.height()as f32).clamp(0.,tex.height()as f32-1.)as usize;
                            let tint=tex.pixels[ty*tex.width()+tx].to_array();let ac=a.color.to_array();let bc=b.color.to_array();let cc=c.color.to_array();
                            let alpha=(ac[3]as f32*u+bc[3]as f32*v+cc[3]as f32*z)/255.*tint[3]as f32/255.;
                            let dst=&mut pixels[y*w+x];for k in 0..3 {let col=(ac[k]as f32*u+bc[k]as f32*v+cc[k]as f32*z)*tint[k]as f32/255.;dst[k]=(col+dst[k]as f32*(1.-alpha)).min(255.)as u8;}
                        }}
                    }
                }
            }
            let dir=PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("validation/visual-preview");std::fs::create_dir_all(&dir).unwrap();
            let bytes:Vec<_>=pixels.iter().flatten().copied().collect();image::save_buffer(dir.join(format!("{name}.png")),&bytes,w as u32,h as u32,image::ColorType::Rgba8).unwrap();
        }
        let _=std::fs::remove_dir_all(root);
    }
}
fn text_rect(output:&FullOutput,text:&str)->Option<Rect>{
    fn find(shape:&egui::epaint::Shape,text:&str)->Option<Rect>{match shape{
        egui::epaint::Shape::Text(t) if t.galley.text()==text=>Some(Rect::from_min_size(t.pos,t.galley.size())),
        egui::epaint::Shape::Vec(items)=>items.iter().find_map(|s|find(s,text)),_=>None
    }}
    output.shapes.iter().find_map(|s|find(&s.shape,text))
}
fn visible_text_rect(output:&FullOutput,text:&str)->Option<Rect>{
    fn find(shape:&egui::epaint::Shape,text:&str)->Option<Rect>{match shape{
        egui::epaint::Shape::Text(t) if t.galley.text()==text=>Some(Rect::from_min_size(t.pos,t.galley.size())),
        egui::epaint::Shape::Vec(items)=>items.iter().find_map(|s|find(s,text)),_=>None
    }}
    output.shapes.iter().find_map(|s|find(&s.shape,text).map(|r|r.intersect(s.clip_rect)).filter(|r|r.is_positive()))
}
fn click(ctx:&Context,app:&mut Studio,pos:Pos2,button:PointerButton)->FullOutput{
    frame(ctx,app,vec2(960.,680.),vec![Event::PointerMoved(pos),Event::PointerButton{pos,button,pressed:true,modifiers:Modifiers::default()}]);
    frame(ctx,app,vec2(960.,680.),vec![Event::PointerButton{pos,button,pressed:false,modifiers:Modifiers::default()}])
}
#[test] fn recorder_start_action_is_reachable_by_scrolling_at_minimum_viewport(){
    let(ctx,mut app,root)=fixture();let size=vec2(960.,680.);let start="Ver câmera antes de gravar";
    app.show_recorder=true;app.sources.push(media::Source{id:1,name:"Tela sintética".into(),kind:"display".into()});
    let mut output=frame(&ctx,&mut app,size,vec![]);
    assert!(visible_text_rect(&output,start).is_none(),"Bottom action starts below the minimum-height viewport");
    for y in [140.,300.,500.] {
        for _ in 0..8 {
            output=frame(&ctx,&mut app,size,vec![Event::PointerMoved(pos2(780.,y)),Event::MouseWheel{unit:MouseWheelUnit::Point,delta:vec2(0.,-240.),modifiers:Modifiers::default()}]);
            if visible_text_rect(&output,start).is_some(){break;}
        }
        if visible_text_rect(&output,start).is_some(){break;}
    }
    let visible=visible_text_rect(&output,start).expect("Scrolling the recorder must reveal its start action");
    assert!(Rect::from_min_size(Pos2::ZERO,size).contains_rect(visible),"Start action must be reachable within the viewport");
    let _=std::fs::remove_dir_all(root);
}
#[test] fn folder_context_menu_confirms_and_cancel_preserves_organization(){
    let(ctx,mut app,root)=fixture();let size=vec2(960.,680.);let initial=frame(&ctx,&mut app,size,vec![]);
    let name=app.lib.folders[0].clone();let before=serde_json::to_value(&app.lib).unwrap();
    let row=text_rect(&initial,&name).expect("Fixture folder is visible");
    click(&ctx,&mut app,row.center(),PointerButton::Secondary);
    let output=frame(&ctx,&mut app,size,vec![]);
    let rect=text_rect(&output,"Excluir pasta…").expect("Context menu has explicit delete action");
    click(&ctx,&mut app,rect.center(),PointerButton::Primary);
    frame(&ctx,&mut app,size,vec![]);
    assert_eq!(app.confirm_folder.as_deref(),Some(name.as_str()));
    assert_eq!(serde_json::to_value(&app.lib).unwrap(),before,"Menu must not delete before confirmation");
    let output=frame(&ctx,&mut app,size,vec![]);let cancel=text_rect(&output,"Cancelar").expect("Confirmation includes cancellation");
    click(&ctx,&mut app,cancel.center(),PointerButton::Primary);
    assert!(app.confirm_folder.is_none());assert_eq!(serde_json::to_value(&app.lib).unwrap(),before);
    let _=std::fs::remove_dir_all(root);
}

#[test] fn recorder_header_stays_fixed_and_navigation_closes_panel(){
    let(ctx,mut app,root)=fixture();let size=vec2(960.,680.);app.show_recorder=true;
    for _ in 0..3{frame(&ctx,&mut app,size,vec![]);}
    let first=frame(&ctx,&mut app,size,vec![]);let header=visible_text_rect(&first,"Novo vídeo").unwrap();let close=visible_text_rect(&first,"Fechar").unwrap();
    let output=frame(&ctx,&mut app,size,vec![Event::PointerMoved(pos2(780.,420.)),Event::MouseWheel{unit:MouseWheelUnit::Point,delta:vec2(0.,-600.),modifiers:Modifiers::default()}]);
    assert_eq!(visible_text_rect(&output,"Novo vídeo").unwrap().min,header.min);
    assert_eq!(visible_text_rect(&output,"Fechar").unwrap().min,close.min);
    let nav=visible_text_rect(&output,"Biblioteca").unwrap();click(&ctx,&mut app,nav.center(),PointerButton::Primary);
    assert!(!app.show_recorder);let output=frame(&ctx,&mut app,size,vec![]);assert!(visible_text_rect(&output,"Novo vídeo").is_none());
    let _=std::fs::remove_dir_all(root);
}
