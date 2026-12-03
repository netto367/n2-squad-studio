use egui::*;
// The palette is shared by every screen. See DESIGN-SYSTEM.md.
pub const BG: Color32 = Color32::from_rgb(250, 250, 250);
pub const PANEL: Color32 = Color32::from_rgb(244, 244, 245);
pub const CARD: Color32 = Color32::WHITE;
pub const LINE: Color32 = Color32::from_rgb(225, 225, 228);
pub const TEXT: Color32 = Color32::from_rgb(28, 28, 30);
pub const MUTED: Color32 = Color32::from_rgb(101, 101, 108);
pub const ACCENT: Color32 = Color32::from_rgb(145, 43, 66);
pub const ACCENT_SOFT: Color32 = Color32::from_rgb(244, 232, 235);
pub const HOVER: Color32 = Color32::from_rgb(232, 232, 236);
pub const DISABLED: Color32 = Color32::from_rgb(123, 123, 128);
pub const SPACE: f32 = 8.;
pub const SIDEBAR: f32 = 244.;
pub fn sidebar_fill(native: bool, screenshot: bool) -> Color32 {
    #[cfg(target_os="macos")]
    let native = native && unsafe { n2_sidebar_translucent() != 0 };
    if native && !screenshot {
        // Reveal the real AppKit sibling material through the transparent GL
        // surface. Screenshots and accessibility modes use PANEL instead.
        Color32::TRANSPARENT
    } else { PANEL }
}
#[cfg(target_os="macos")]
unsafe extern "C" { fn n2_sidebar_translucent() -> i32; }
pub fn setup(ctx:&Context) {
    let mut fonts=FontDefinitions::default();
    // Load San Francisco from this Mac; do not redistribute Apple's font.
    if let Ok(bytes)=std::fs::read("/System/Library/Fonts/SFNS.ttf") {
        fonts.font_data.insert("system".into(),FontData::from_owned(bytes).into());
        fonts.families.get_mut(&FontFamily::Proportional).unwrap().insert(0,"system".into());
    }
    ctx.set_fonts(fonts);
    let mut s=Style::default();s.visuals=Visuals::light();
    s.visuals.override_text_color=Some(super::TEXT);s.visuals.panel_fill=super::BG;
    s.visuals.window_fill=super::CARD;s.visuals.extreme_bg_color=Color32::WHITE;
    s.visuals.widgets.noninteractive.bg_fill=super::PANEL;
    s.visuals.widgets.noninteractive.bg_stroke=Stroke::new(1.0_f32,super::LINE);
    s.visuals.widgets.inactive.bg_fill=Color32::WHITE;
    s.visuals.widgets.inactive.bg_stroke=Stroke::new(1.0_f32,super::LINE);
    s.visuals.widgets.hovered.bg_fill=HOVER;
    s.visuals.widgets.hovered.bg_stroke=Stroke::new(1.0_f32,MUTED);
    s.visuals.widgets.active.bg_fill=ACCENT_SOFT;
    s.visuals.widgets.active.bg_stroke=Stroke::new(1.0_f32,super::PURPLE);
    s.visuals.widgets.inactive.fg_stroke.color=super::TEXT;
    s.visuals.selection.bg_fill=ACCENT_SOFT;
    s.visuals.selection.stroke=Stroke::new(1.0_f32,super::PURPLE);
    for w in [&mut s.visuals.widgets.inactive,&mut s.visuals.widgets.hovered,&mut s.visuals.widgets.active] {w.corner_radius=8.into();}
    s.visuals.widgets.hovered.fg_stroke.color=TEXT;
    s.visuals.widgets.active.fg_stroke.color=TEXT;
    s.visuals.widgets.noninteractive.fg_stroke.color=DISABLED;
    s.visuals.window_shadow=egui::epaint::Shadow::NONE;
    s.visuals.popup_shadow=egui::epaint::Shadow::NONE;
    s.spacing.item_spacing=vec2(SPACE,SPACE);s.spacing.button_padding=vec2(12.,8.);s.spacing.interact_size.y=36.;s.spacing.text_edit_width=280.;s.visuals.window_corner_radius=12.into();
    for (t,size) in [(TextStyle::Body,13.),(TextStyle::Button,13.),(TextStyle::Small,11.),(TextStyle::Heading,24.)] {s.text_styles.insert(t,FontId::proportional(size));}
    ctx.set_theme(Theme::Light);ctx.set_style(s);
}
pub fn material(cc:&eframe::CreationContext<'_>)->bool {
    #[cfg(target_os="macos")] {
        use raw_window_handle::{HasWindowHandle,RawWindowHandle};
        unsafe extern "C" {fn n2_install_sidebar(handle:*mut std::ffi::c_void,width:f64)->i32;}
        if let Ok(handle)=cc.window_handle() {if let RawWindowHandle::AppKit(h)=handle.as_raw() {
            // Main-thread creation; AppKit owns material and notification lifetime.
            return unsafe{n2_install_sidebar(h.ns_view.as_ptr(),SIDEBAR as f64)!=0};
        }}
    }
    false
}
// Draw vector paths rather than relying on private-use font glyphs.
pub fn icon(p:&Painter,c:Pos2,kind:usize,color:Color32) {
    let s=Stroke::new(1.35_f32,color);let r=Rect::from_center_size(c,vec2(16.,16.));
    match kind {
        0=>{for y in [-4.,4.] {for x in [-4.,4.] {p.rect_stroke(Rect::from_center_size(c+vec2(x,y),vec2(5.,5.)),1.,s,StrokeKind::Inside);}}},
        1=>{p.circle_stroke(c-vec2(0.,4.),3.,s);p.add(Shape::line(vec![c+vec2(-6.,7.),c+vec2(-5.,3.),c+vec2(0.,1.),c+vec2(5.,3.),c+vec2(6.,7.)],s));},
        2=>{p.line_segment([c+vec2(-6.,4.),c+vec2(6.,-5.)],s);p.line_segment([c+vec2(0.,-5.),c+vec2(6.,-5.)],s);p.line_segment([c+vec2(6.,-5.),c+vec2(6.,1.)],s);p.add(Shape::line(vec![c+vec2(-6.,-3.),c+vec2(-6.,7.),c+vec2(4.,7.)],s));},
        3=>{p.rect_stroke(r.shrink2(vec2(0.,2.)),3.,s,StrokeKind::Inside);p.line_segment([c+vec2(-7.,0.),c+vec2(7.,0.)],s);p.circle_filled(c+vec2(4.,3.),1.,color);},
        _=>{p.add(Shape::closed_line(vec![c+vec2(-7.,6.),c+vec2(-7.,-5.),c+vec2(-1.,-5.),c+vec2(1.,-3.),c+vec2(7.,-3.),c+vec2(7.,6.)],s));}
    }
}
pub fn nav(ui:&mut Ui,label:&str,kind:usize,selected:bool)->Response {
    let (r,response)=ui.allocate_exact_size(vec2(ui.available_width(),36.),Sense::click());
    let focused=response.has_focus();let hovered=response.hovered();
    if selected||hovered||focused {ui.painter().rect_filled(r,7.,if selected{ACCENT_SOFT}else{Color32::from_black_alpha(7)});}
    if focused {ui.painter().rect_stroke(r,7.,Stroke::new(1.3_f32,super::PURPLE),StrokeKind::Inside);}
    icon(ui.painter(),pos2(r.left()+18.,r.center().y),kind,if selected{super::PURPLE}else{super::MUTED});
    let mut job=egui::text::LayoutJob::simple_singleline(label.into(),FontId::proportional(13.),super::TEXT);
    job.wrap.max_width=(r.width()-68.).max(20.);job.wrap.max_rows=1;job.wrap.break_anywhere=true;
    let galley=ui.painter().layout_job(job);
    ui.painter().with_clip_rect(r.shrink2(vec2(0.,2.))).galley(pos2(r.left()+38.,r.center().y-galley.size().y/2.),galley,super::TEXT);
    response.widget_info(||WidgetInfo::selected(WidgetType::SelectableLabel,true,selected,label));
    response.on_hover_cursor(CursorIcon::PointingHand).on_hover_text(label)
}

pub fn recording_visibility(recording:bool){
    #[cfg(target_os="macos")]
    {unsafe extern "C" {fn n2_recording_visibility(recording:i32);}unsafe{n2_recording_visibility(recording as i32)}}
    #[cfg(not(target_os="macos"))]
    let _=recording;
}

pub fn inline_player(path:Option<&str>,rect:Rect,screen:Rect,action:i32,seek:f64,rate:f32)->Result<f64,String>{
    #[cfg(all(target_os="macos",not(test)))] {
        unsafe extern "C" {fn n2_inline_player(path:*const std::ffi::c_char,x:f64,y:f64,w:f64,h:f64,action:i32,seek:f64,rate:f32)->f64;}
        let file=path.map(std::ffi::CString::new).transpose().map_err(|_|"Caminho de vídeo inválido.".to_string())?;
        let value=unsafe{n2_inline_player(file.as_ref().map_or(std::ptr::null(),|p|p.as_ptr()),(rect.left()/screen.width())as f64,(rect.top()/screen.height())as f64,(rect.width()/screen.width())as f64,(rect.height()/screen.height())as f64,action,seek,rate)};
        return if value<0.{Err("Não foi possível reproduzir este arquivo.".into())}else{Ok(value)};
    }
    #[cfg(any(not(target_os="macos"),test))] {let _=(path,rect,screen,action,seek,rate);Err("Reprodução integrada ainda indisponível nesta plataforma.".into())}
}
pub fn inline_playing()->bool{
    #[cfg(all(target_os="macos",not(test)))] {unsafe extern "C" {fn n2_inline_player_playing()->i32;}return unsafe{n2_inline_player_playing()!=0};}
    #[cfg(any(not(target_os="macos"),test))] {false}
}
