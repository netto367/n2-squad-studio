// Independently implemented native adapter. No code from the reference application.
import AppKit
import AVFoundation
import AVKit
import ScreenCaptureKit
import CoreImage
import CoreMedia
import VideoToolbox

func automaticDevice(_ media: AVMediaType) -> AVCaptureDevice? {
    let types: [AVCaptureDevice.DeviceType] = media == .video ? [.builtInWideAngleCamera, .external, .continuityCamera] : [.microphone]
    let devices = AVCaptureDevice.DiscoverySession(deviceTypes: types, mediaType: media, position: .unspecified).devices
    let preferred = media == .video ? AVCaptureDevice.systemPreferredCamera : AVCaptureDevice.default(for: media)
    let external = devices.filter { $0.transportType != 0x626C746E }
    if let preferred, external.contains(where: { $0.uniqueID == preferred.uniqueID }) { return preferred }
    return external.first ?? preferred ?? devices.first
}

// ScreenCaptureKit owns the permission decision; a legacy CG preflight is not a veto.
func shareableContent() async throws -> SCShareableContent {
    do { return try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly:true) }
    catch { throw screenCaptureError(error) }
}
func screenCaptureError(_ error: Error) -> Error {
    let value=error as NSError
    guard value.domain == SCStreamErrorDomain && value.code == SCStreamError.Code.userDeclined.rawValue else { return error }
    return NSError(domain:value.domain,code:value.code,userInfo:[NSLocalizedDescriptionKey:
        "O macOS não autorizou a captura para esta versão do N² Squad Studio. Confira N² Squad Studio e N² Squad Capture em Ajustes do Sistema > Privacidade e Segurança > Gravação do Áudio do Sistema e da Tela. Após autorizar, encerre e reabra o Studio. Se já estiver ativado, confira se abriu a mesma cópia instalada do app."])
}

private let eventLock = NSLock()
func emit(_ event: String, _ message: String = "", duration: Double = 0) {
    let object: [String: Any] = ["event": event, "message": message, "duration": duration]
    if let data = try? JSONSerialization.data(withJSONObject: object) {
        eventLock.lock(); defer { eventLock.unlock() }
        var line = data; line.append(10); FileHandle.standardOutput.write(line)
    }
}
/// A separate queue remains responsive even when an Apple callback or camera queue stalls.
final class OperationWatchdog: @unchecked Sendable {
    private let lock = NSLock()
    private var deadline: DispatchTime?
    private var phase = "Inicializando o gravador"
    private let timer: DispatchSourceTimer
    init() {
        timer = DispatchSource.makeTimerSource(queue:DispatchQueue(label:"n2.watchdog"))
        timer.schedule(deadline:.now()+1,repeating:0.25)
        timer.setEventHandler { [weak self] in
            guard let self else { return }
            self.lock.lock(); let expired=self.deadline.map{DispatchTime.now() >= $0} ?? false;let phase=self.phase;self.lock.unlock()
            if expired {emit("error","Tempo limite excedido: \(phase). O gravador foi encerrado. Confira as permissões do N² Squad Studio e tente novamente.");exit(1)}
        }
        timer.resume()
    }
    func arm(_ seconds:Double,_ phase:String){lock.lock();deadline = .now()+seconds;self.phase=phase;lock.unlock()}
    func stage(_ phase:String){lock.lock();self.phase=phase;lock.unlock();emit("stage",phase)}
    func disarm(){lock.lock();deadline=nil;lock.unlock()}
    deinit{timer.cancel()}
}
@MainActor
func authorize(_ type:AVMediaType,_ name:String) async throws {
    let status=AVCaptureDevice.authorizationStatus(for:type)
    emit("authorization","\(name): \(status == .authorized ? "autorizado" : status == .notDetermined ? "aguardando sua autorização" : "acesso negado")")
    switch status {
    case .authorized: return
    case .notDetermined:
        guard await AVCaptureDevice.requestAccess(for:type) else {throw failure("Acesso ao \(name.lowercased()) negado. Autorize N² Squad Studio em Ajustes do Sistema > Privacidade e Segurança e tente novamente.")}
        emit("authorization","\(name): autorizado")
    default: throw failure("Acesso ao \(name.lowercased()) negado ou restrito. Confira N² Squad Studio em Ajustes do Sistema > Privacidade e Segurança.")
    }
}
func argument(_ name: String, _ fallback: String = "") -> String {
    let a = CommandLine.arguments
    guard let i = a.firstIndex(of: name), i + 1 < a.count else { return fallback }
    return a[i + 1]
}
// Independently expressed lookup rule, recovered from function 0x100098b14,
// table source 1 at 0x1002c7a58. Source-id semantics remain unverified.
func videoBitrate(pixels:Int) -> Int {
    let profiles = [(230_400,800),(409_920,1500),(921_600,2500),(2_073_600,4000),(3_686_400,6000),(8_294_400,9500)]
    return (profiles.first(where: { pixels <= $0.0 })?.1 ?? (profiles.last?.1 ?? 3000)) * 1000
}
struct Mark { var points: [CGPoint]; var tool: String }
/// All media timestamps retain the same clock; pause duration is removed from every track.
struct PauseClock {
    var offset = CMTime.zero
    var anchor: CMTime?
    mutating func resume(at time: CMTime) {
        if let anchor { offset = offset + (time - anchor); self.anchor = nil }
    }
    func adjusted(_ time: CMTime) -> CMTime { time - offset }
}
class Canvas: NSView {
    var marks: [Mark] = []
    var tool = "pen"
    var changed: (([Mark]) -> Void)?
    override var isFlipped: Bool { true }
    override func mouseDown(with event: NSEvent) {
        marks.append(Mark(points: [convert(event.locationInWindow, from: nil)], tool: tool))
    }
    override func mouseDragged(with event: NSEvent) {
        guard !marks.isEmpty else { return }
        let p = convert(event.locationInWindow, from: nil)
        if tool == "pen" { marks[marks.count - 1].points.append(p) }
        else { marks[marks.count - 1].points = [marks.last!.points[0], p] }
        needsDisplay = true; changed?(normalized())
    }
    override func mouseUp(with event: NSEvent) { changed?(normalized()) }
    func normalized() -> [Mark] {
        marks.map { Mark(points: $0.points.map { CGPoint(x: $0.x / bounds.width, y: $0.y / bounds.height) }, tool: $0.tool) }
    }
    override func draw(_ dirtyRect: NSRect) {
        guard let c = NSGraphicsContext.current?.cgContext else { return }
        drawMarks(c, marks: normalized(), rect: bounds, flipped: true)
    }
}
func drawMarks(_ c: CGContext, marks: [Mark], rect: CGRect, flipped: Bool) {
    c.setStrokeColor(NSColor(srgbRed:145.0/255,green:43.0/255,blue:66.0/255,alpha:1).cgColor); c.setFillColor(NSColor(srgbRed:145.0/255,green:43.0/255,blue:66.0/255,alpha:1).withAlphaComponent(0.15).cgColor)
    c.setLineWidth(max(3, rect.width / 500)); c.setLineCap(.round); c.setLineJoin(.round)
    for mark in marks {
        let pts = mark.points.map { CGPoint(x: $0.x * rect.width, y: (flipped ? $0.y : 1 - $0.y) * rect.height) }
        guard let a = pts.first, let b = pts.last else { continue }
        if mark.tool == "region" {
            let r = CGRect(x: min(a.x,b.x), y: min(a.y,b.y), width: abs(a.x-b.x), height: abs(a.y-b.y))
            c.fill(r); c.stroke(r)
        } else {
            c.beginPath(); c.move(to: a)
            for p in pts.dropFirst() { c.addLine(to:p) }
            c.strokePath()
            if mark.tool == "arrow", pts.count > 1 {
                let angle = atan2(b.y-a.y,b.x-a.x), length: CGFloat = 18
                c.move(to: CGPoint(x:b.x-length*cos(angle-0.5),y:b.y-length*sin(angle-0.5)))
                c.addLine(to:b); c.addLine(to:CGPoint(x:b.x-length*cos(angle+0.5),y:b.y-length*sin(angle+0.5))); c.strokePath()
            }
        }
    }
}
// Panels belong to a background helper: NSPanel's default hidesOnDeactivate
// would hide them as soon as the person returns to Studio or the captured app.
func configureOverlay(_ panel: NSPanel) {
    panel.hidesOnDeactivate = false
    panel.isFloatingPanel = true
    panel.becomesKeyOnlyIfNeeded = true
    panel.worksWhenModal = true
    panel.isReleasedWhenClosed = false
    panel.level = .statusBar
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
}
func visibleFrame(_ frame: CGRect, in bounds: CGRect) -> CGRect {
    let size = CGSize(width:min(frame.width,bounds.width),height:min(frame.height,bounds.height))
    return CGRect(x:min(max(frame.minX,bounds.minX),bounds.maxX-size.width),
                  y:min(max(frame.minY,bounds.minY),bounds.maxY-size.height),width:size.width,height:size.height)
}
// One path and aspect-fill transform serve the floating bubble and video mask.
enum CameraShape: String {
    case square, round
    static func parse(_ value:String)->CameraShape {CameraShape(rawValue:value) ?? .square}
    func path(in rect:CGRect)->CGPath {
        if self == .round {return CGPath(ellipseIn:rect,transform:nil)}
        let radius=min(rect.width,rect.height)*0.05
        return CGPath(roundedRect:rect,cornerWidth:radius,cornerHeight:radius,transform:nil)
    }
}
func cameraFillRect(_ source:CGSize,in target:CGRect)->CGRect {
    let scale=max(target.width/source.width,target.height/source.height)
    let size=CGSize(width:source.width*scale,height:source.height*scale)
    return CGRect(x:target.midX-size.width/2,y:target.midY-size.height/2,width:size.width,height:size.height)
}
func cameraMask(side:Int,shape:CameraShape)->CGImage? {
    guard let cg=CGContext(data:nil,width:side,height:side,bitsPerComponent:8,bytesPerRow:0,space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue) else{return nil}
    cg.setAllowsAntialiasing(true);cg.setShouldAntialias(true)
    cg.addPath(shape.path(in:CGRect(x:0,y:0,width:side,height:side)))
    cg.setFillColor(NSColor.white.cgColor);cg.fillPath()
    return cg.makeImage()
}
class CameraPreview: NSView {
    var image:CGImage? {didSet{needsDisplay=true}}
    var shape:CameraShape = .square {didSet{needsDisplay=true;window?.invalidateShadow()}}
    private var resizeStart:CGPoint?
    private var originalFrame=CGRect.zero
    override var isOpaque:Bool {false}
    override var mouseDownCanMoveWindow:Bool {false}
    override func hitTest(_ point:NSPoint)->NSView? {
        shape.path(in:bounds).contains(convert(point,from:superview)) ? self:nil
    }
    var grip:CGPoint {CGPoint(x:bounds.width*0.80,y:bounds.height*0.20)}
    override func draw(_ dirtyRect:NSRect) {
        guard let cg=NSGraphicsContext.current?.cgContext else{return}
        cg.clear(bounds);cg.saveGState()
        cg.addPath(shape.path(in:bounds));cg.clip()
        if let image {cg.interpolationQuality = .high;cg.draw(image,in:cameraFillRect(CGSize(width:image.width,height:image.height),in:bounds))}
        cg.restoreGState()
        // The grip sits inside both shapes; dragging the rest moves the bubble.
        cg.setStrokeColor(NSColor.white.withAlphaComponent(0.85).cgColor);cg.setLineWidth(2)
        for offset in [CGFloat(0),CGFloat(5)] {
            cg.move(to:CGPoint(x:grip.x-6+offset,y:grip.y-4))
            cg.addLine(to:CGPoint(x:grip.x+4,y:grip.y+6-offset))
        }
        cg.strokePath()
    }
    override func mouseDown(with event:NSEvent) {
        guard let window else{return}
        let point=convert(event.locationInWindow,from:nil)
        if hypot(point.x-grip.x,point.y-grip.y)<22 {
            resizeStart=NSEvent.mouseLocation;originalFrame=window.frame
        }else{resizeStart=nil;window.performDrag(with:event)}
    }
    override func mouseDragged(with event:NSEvent) {
        guard let start=resizeStart,let window else{return}
        let delta=NSEvent.mouseLocation
        let side=min(640,max(160,originalFrame.width+((delta.x-start.x)+(start.y-delta.y))/2))
        let frame=CGRect(x:originalFrame.minX,y:originalFrame.maxY-side,width:side,height:side)
        window.setFrame(visibleFrame(frame,in:(window.screen ?? NSScreen.main!).visibleFrame),display:true)
    }
    override func mouseUp(with event:NSEvent) {resizeStart=nil}
}
class CameraPanel: NSPanel, NSWindowDelegate {
    var changed: ((CGRect) -> Void)?
    override var canBecomeKey: Bool { true }
    func windowDidMove(_ notification: Notification) { changed?(frame) }
    func windowDidResize(_ notification: Notification) { changed?(frame) }
}
@available(macOS 15.0, *)
// Media state is confined to queue; AppKit state is confined to the main thread.
class Recorder: NSObject, SCStreamOutput, SCStreamDelegate, AVCaptureVideoDataOutputSampleBufferDelegate, @unchecked Sendable {
    let queue = DispatchQueue(label: "n2.capture", qos: .userInitiated)
    let cameraQueue = DispatchQueue(label:"n2.camera",qos:.userInitiated)
    let watchdog = OperationWatchdog()
    let context: CIContext
    let software: Bool
    var stream: SCStream?
    var session: AVCaptureSession?
    var cameraImage: CIImage?
    var cameraShape = CameraShape.parse(argument("--camera-shape","square"))
    var maskCache:(Int,CameraShape,CIImage)?
    var cameraRect = CGRect(x: 0.04, y: 0.05, width: 0.19, height: 0.26)
    var marks: [Mark] = []
    var writer: AVAssetWriter?
    var video: AVAssetWriterInput?
    var audio: AVAssetWriterInput?
    var mic: AVAssetWriterInput?
    var adaptor: AVAssetWriterInputPixelBufferAdaptor?
    var firstTime: CMTime?
    var lastTime = CMTime.zero
    var lastRaw = CMTime.zero
    var clock = PauseClock()
    var resuming = false
    var state = "idle"
    var stopRequested = false
    var width = 1920, height = 1080
    var output: URL
    var sourceFrame = CGRect.zero
    var preparedFilter: SCContentFilter?
    var preparedConfiguration: SCStreamConfiguration?
    var previewReady = false
    var lastPreview = 0.0
    var previewFrameCount = 0
    var previewView: CameraPreview?
    var cameraPanel: CameraPanel?
    var annotationPanel: NSPanel?
    var canvas: Canvas?
    var toolbar: NSPanel?
    var timer: Timer?
    lazy var timeLabel = NSTextField(labelWithString: "00:00")
    var elapsed: Double = 0
    var cameraEnabled = false
    var micEnabled = false
    var audioEnabled = false
    init(output: URL, software: Bool = false) {
        self.output = output; self.software = software
        context = CIContext(options: [.cacheIntermediates: false, .useSoftwareRenderer: software])
        super.init()
    }
    func start() async throws {
        cameraEnabled = argument("--camera") == "yes"
        micEnabled = argument("--mic") == "yes"
        audioEnabled = argument("--audio") == "yes"
        watchdog.arm(55,"Inicializando o gravador")
        if cameraEnabled {watchdog.stage("Verificando acesso à câmera");try await authorize(.video,"Câmera")}
        if micEnabled {watchdog.stage("Verificando acesso ao microfone");try await authorize(.audio,"Microfone")}
        watchdog.stage("Verificando acesso à tela")
        watchdog.stage("Obtendo a tela selecionada")
        let content = try await shareableContent()
        emit("authorization","Tela: autorizada")
        let kind = argument("--kind", "display"), sourceID = UInt32(argument("--source")) ?? 0
        let filter: SCContentFilter
        if kind == "window" {
            guard let window = content.windows.first(where: { $0.windowID == sourceID }) else { throw failure("A janela selecionada não está mais disponível.") }
            filter = SCContentFilter(desktopIndependentWindow: window); sourceFrame = window.frame
        } else {
            guard let display = content.displays.first(where: { $0.displayID == sourceID }) else { throw failure("A tela selecionada não está mais disponível.") }
            let ownApps = content.applications.filter { $0.processID == getpid() || $0.processID == getppid() }
            filter = SCContentFilter(display: display, excludingApplications: ownApps, exceptingWindows: [])
            sourceFrame = display.frame
        }
        let maxHeight = Int(argument("--height", "1080")) ?? 1080
        let ratio = sourceFrame.width / max(1,sourceFrame.height)
        height = max(2, min(maxHeight, Int(sourceFrame.height * 2)) / 2 * 2)
        width = max(2, Int(CGFloat(height) * ratio) / 2 * 2)
        let config = SCStreamConfiguration()
        config.width = width; config.height = height; config.minimumFrameInterval = CMTime(value:1,timescale:30)
        config.pixelFormat = kCVPixelFormatType_32BGRA; config.queueDepth = 3
        config.showsCursor = true; config.capturesAudio = audioEnabled; config.captureMicrophone = micEnabled
        let microphoneID = argument("--microphone-device")
        if micEnabled {
            guard let device = microphoneID.isEmpty ? automaticDevice(.audio) : AVCaptureDevice(uniqueID:microphoneID) else {throw failure("O microfone não está disponível. Conecte um dispositivo ou escolha outro.")}
            config.microphoneCaptureDeviceID = device.uniqueID
        }
        config.sampleRate = 48000; config.channelCount = 2; config.excludesCurrentProcessAudio = true
        preparedFilter=filter;preparedConfiguration=config
        if cameraEnabled {watchdog.stage("Conectando a câmera");try await makeCamera()}
        if CommandLine.arguments.contains("--prepare") {
            queue.async {
                self.state="preview"
                self.watchdog.arm(15,"Aguardando a imagem ao vivo da câmera")
                if self.stopRequested {Task{await self.cancelPreparation()};return}
                if !self.cameraEnabled || self.previewFrameCount>0 {self.publishPreviewReady()}
            }
        } else {try await recordPrepared()}
    }
    func publishPreviewReady() {
        guard state == "preview", !previewReady else {return}
        previewReady=true;watchdog.disarm();emit("preview","Prévia ao vivo pronta. A gravação ainda não começou.")
    }
    func recordPrepared() async throws {
        guard var filter=preparedFilter,let config=preparedConfiguration else {throw failure("Prepare a gravação antes de iniciar.")}
        watchdog.arm(55,"Iniciando a gravação")
        watchdog.stage("Preparando o arquivo e as faixas de áudio")
        try await withCheckedThrowingContinuation { (done:CheckedContinuation<Void,Error>) in
            queue.async {do{try self.makeWriter();done.resume()}catch{done.resume(throwing:error)}}
        }
        await MainActor.run { self.makeControls() }
        if argument("--kind", "display") != "window" {
            // Resolve helper ownership after its panels exist, before capturing the first frame.
            var content = try await shareableContent()
            // WindowServer can publish a newly created panel after the first snapshot.
            for _ in 0..<15 where !content.applications.contains(where: { $0.processID == getpid() }) {
                try await Task.sleep(nanoseconds:100_000_000)
                content = try await shareableContent()
            }
            guard let display = content.displays.first(where: { $0.displayID == UInt32(argument("--source")) }),
                  content.applications.contains(where: { $0.processID == getpid() }) else {
                throw failure("Não foi possível ocultar os controles da gravação. Tente iniciar novamente.")
            }
            let ownApps = content.applications.filter { $0.processID == getpid() || $0.processID == getppid() }
            filter = SCContentFilter(display: display, excludingApplications: ownApps, exceptingWindows: [])
        }
        let stream = SCStream(filter:filter, configuration:config, delegate:self); self.stream = stream
        try stream.addStreamOutput(self, type:.screen, sampleHandlerQueue:queue)
        if audioEnabled { try stream.addStreamOutput(self, type:.audio, sampleHandlerQueue:queue) }
        if micEnabled { try stream.addStreamOutput(self, type:.microphone, sampleHandlerQueue:queue) }
        watchdog.stage("Iniciando captura da tela e do áudio")
        await withCheckedContinuation { (done:CheckedContinuation<Void,Never>) in queue.async{self.state="awaiting_frame";done.resume()} }
        try await stream.startCapture()
        // Success from startCapture is not evidence that a frame reached the file.
        queue.async {
            if self.firstTime == nil {self.watchdog.arm(15,"Aguardando o primeiro quadro da tela e da câmera");self.watchdog.stage("Aguardando o primeiro quadro da tela e da câmera")}
            if self.stopRequested {self.command("stop")}
        }
    }
    func makeWriter() throws {
        writer = try AVAssetWriter(outputURL:output,fileType:.mov)
        guard let writer else { throw failure("Não foi possível preparar o arquivo de vídeo.") }
        video = AVAssetWriterInput(mediaType:.video,outputSettings:[AVVideoCodecKey:AVVideoCodecType.h264,AVVideoWidthKey:width,AVVideoHeightKey:height,AVVideoCompressionPropertiesKey:[AVVideoAverageBitRateKey:videoBitrate(pixels:width*height),AVVideoMaxKeyFrameIntervalKey:60]])
        guard let video, writer.canAdd(video) else { throw failure("Formato de vídeo não suportado neste Mac.") }
        video.expectsMediaDataInRealTime = true; writer.add(video)
        var attrs: [String:Any] = [kCVPixelBufferPixelFormatTypeKey as String:kCVPixelFormatType_32BGRA,kCVPixelBufferWidthKey as String:width,kCVPixelBufferHeightKey as String:height]
        if !software { attrs[kCVPixelBufferIOSurfacePropertiesKey as String] = [:] as [String:Any] }
        adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput:video,sourcePixelBufferAttributes:attrs)
        func audioInput() throws -> AVAssetWriterInput {
            let input = AVAssetWriterInput(mediaType:.audio,outputSettings:[AVFormatIDKey:kAudioFormatMPEG4AAC,AVSampleRateKey:48000,AVNumberOfChannelsKey:2,AVEncoderBitRateKey:128000])
            input.expectsMediaDataInRealTime = true
            guard writer.canAdd(input) else { throw failure("Não foi possível preparar o áudio.") }
            writer.add(input); return input
        }
        if audioEnabled { audio = try audioInput() }; if micEnabled { mic = try audioInput() }
    }
    func makeCamera() async throws {
        let _:AVCaptureSession = try await withCheckedThrowingContinuation { done in
            cameraQueue.async {
                do {
                    let session=AVCaptureSession();session.sessionPreset = .high
                    let selected=argument("--camera-device")
                    guard let device=selected.isEmpty ? automaticDevice(.video) : AVCaptureDevice(uniqueID:selected) else{throw failure("A câmera selecionada não está disponível. Escolha outro dispositivo.")}
                    let input=try AVCaptureDeviceInput(device:device)
                    guard session.canAddInput(input) else{throw failure("Não foi possível conectar a câmera.")}
                    session.addInput(input)
                    let output=AVCaptureVideoDataOutput();output.alwaysDiscardsLateVideoFrames=true
                    output.videoSettings=[kCVPixelBufferPixelFormatTypeKey as String:kCVPixelFormatType_32BGRA]
                    output.setSampleBufferDelegate(self,queue:self.queue)
                    guard session.canAddOutput(output) else{throw failure("A câmera não oferece vídeo compatível.")}
                    session.addOutput(output);self.session=session
                    session.startRunning()
                    guard session.isRunning else{throw failure("A câmera não iniciou. Feche outros aplicativos que usam a câmera e tente novamente.")}
                    done.resume(returning:session)
                } catch {done.resume(throwing:error)}
            }
        }
        await MainActor.run {self.makeCameraPanel()}
    }
    @MainActor func makeCameraPanel() {
        let screen=overlayScreen().visibleFrame
        let panel = CameraPanel(contentRect:CGRect(x:screen.minX+28,y:screen.minY+140,width:260,height:260),styleMask:[.borderless,.resizable,.nonactivatingPanel],backing:.buffered,defer:false)
        panel.title = "Sua câmera · arraste a borda para redimensionar"
        configureOverlay(panel)
        panel.isOpaque=false;panel.backgroundColor = .clear;panel.hasShadow=false
        panel.contentAspectRatio=NSSize(width:1,height:1)
        panel.minSize = NSSize(width:160,height:160); panel.maxSize = NSSize(width:640,height:640)
        panel.isMovableByWindowBackground=true
        panel.setFrame(visibleFrame(panel.frame,in:screen),display:true)
        let preview=CameraPreview(frame:CGRect(origin:.zero,size:panel.contentLayoutRect.size))
        preview.shape=cameraShape
        preview.toolTip="Arraste para mover. Use o marcador inferior direito para redimensionar."
        preview.autoresizingMask=[.width,.height];panel.contentView=preview;self.previewView=preview
        panel.delegate = panel
        panel.changed = { [weak self,weak panel] _ in guard let self,let panel else { return }
            let frame=panel.convertToScreen(panel.contentView?.bounds ?? .zero)
            let bounds = self.sourceFrame; let screenHeight = CGDisplayBounds(CGMainDisplayID()).height
            let side=min(frame.width,frame.height,min(bounds.width,bounds.height)*0.5)
            let w=side/max(bounds.width,1),h=side/max(bounds.height,1)
            let x=max(0,min(1-w,(frame.minX-bounds.minX)/max(bounds.width,1)))
            let y=max(0,min(1-h,(screenHeight-frame.maxY-bounds.minY)/max(bounds.height,1)))
            self.queue.async { self.cameraRect = CGRect(x:x,y:1-y-h,width:w,height:h) }
        }
        panel.orderFrontRegardless(); cameraPanel = panel
        panel.changed?(panel.frame)
    }
    @MainActor func overlayScreen() -> NSScreen {
        return NSScreen.screens.max { a,b in
            func overlap(_ screen:NSScreen)->CGFloat {
                let id=(screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value ?? 0
                let r=CGDisplayBounds(id).intersection(sourceFrame)
                return r.isNull ? 0:r.width*r.height
            }
            return overlap(a)<overlap(b)
        } ?? NSScreen.main!
    }
    @MainActor func makeControls() {
        let selectedScreen=overlayScreen()
        let screen = selectedScreen.frame
        let visible=selectedScreen.visibleFrame
        let displayID=(selectedScreen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value ?? CGMainDisplayID()
        let globalBounds=CGDisplayBounds(displayID)
        let panel = NSPanel(contentRect:CGRect(x:visible.midX-300,y:visible.minY+20,width:600,height:96),styleMask:[.titled,.utilityWindow,.nonactivatingPanel],backing:.buffered,defer:false)
        panel.appearance=NSAppearance(named:.aqua);panel.backgroundColor=NSColor(srgbRed:250.0/255,green:250.0/255,blue:251.0/255,alpha:1);
        panel.title = "N² Squad · controles de gravação";configureOverlay(panel);panel.isMovableByWindowBackground = true
        let stack = NSStackView(); stack.orientation = .vertical; stack.spacing = 6; stack.edgeInsets = NSEdgeInsets(top:8,left:12,bottom:8,right:12)
        let transport=NSStackView();transport.spacing=12
        timeLabel.font = NSFont.monospacedDigitSystemFont(ofSize:16,weight:.semibold); transport.addArrangedSubview(timeLabel)
        let tools=NSStackView();tools.spacing=8
        for (label,selector) in [("Pausar / Retomar",#selector(togglePause)),("↺ Reiniciar",#selector(restart)),("Finalizar",#selector(stop)),("Caneta",#selector(pen)),("Seta",#selector(arrow)),("Destaque",#selector(region)),("Cursor",#selector(cursor)),("Limpar",#selector(clear)),("Mostrar câmera",#selector(showCamera))] {
            let b=NSButton(title:label,target:self,action:selector);b.bezelStyle = .rounded
            if selector == #selector(togglePause) || selector == #selector(restart) || selector == #selector(stop) {transport.addArrangedSubview(b)}else{tools.addArrangedSubview(b)}
        }
        stack.addArrangedSubview(transport);stack.addArrangedSubview(tools)
        panel.contentView = stack;panel.setContentSize(stack.fittingSize)
        panel.setFrame(visibleFrame(panel.frame,in:visible),display:true);panel.orderFrontRegardless(); toolbar = panel
        timer = Timer.scheduledTimer(withTimeInterval:0.25,repeats:true) { [weak self] _ in guard let self else { return }; self.queue.async { let seconds=self.elapsed;if self.state == "recording" {emit("progress",duration:seconds)};DispatchQueue.main.async {self.timeLabel.stringValue=String(format:"%02d:%02d",Int(seconds)/60,Int(seconds)%60)} } }
        let overlay = NSPanel(contentRect:screen,styleMask:[.borderless,.nonactivatingPanel],backing:.buffered,defer:false)
        configureOverlay(overlay);overlay.isOpaque = false; overlay.backgroundColor = .clear; overlay.level = NSWindow.Level(rawValue:NSWindow.Level.statusBar.rawValue-1);overlay.ignoresMouseEvents=true
        let canvas = Canvas(frame:CGRect(origin:.zero,size:screen.size)); self.canvas=canvas; overlay.contentView=canvas;self.annotationPanel=overlay
        canvas.changed = { [weak self] marks in
            guard let self else{return}
            let source=self.sourceFrame
            let mapped=marks.map{Mark(points:$0.points.map{CGPoint(x:(globalBounds.minX+$0.x*globalBounds.width-source.minX)/max(1,source.width),y:(globalBounds.minY+$0.y*globalBounds.height-source.minY)/max(1,source.height))},tool:$0.tool)}
            self.queue.async {self.marks=mapped}
        }
        overlay.orderFrontRegardless()
    }
    @MainActor @objc func showCamera() {
        guard let panel=cameraPanel else {return}
        let bounds=overlayScreen().visibleFrame
        panel.setFrame(visibleFrame(panel.frame,in:bounds),display:true)
        panel.orderFrontRegardless()
    }
    @MainActor func showControls() {
        guard let toolbar else {return}
        toolbar.setFrame(visibleFrame(toolbar.frame,in:overlayScreen().visibleFrame),display:true)
        toolbar.orderFrontRegardless()
    }
    @objc func togglePause() { command("toggle") }
    @objc func stop() { command("stop") }
    @objc func restart() { let alert=NSAlert();alert.messageText="Reiniciar a gravação?";alert.informativeText="O trecho atual será descartado. A gravação começa novamente no mesmo arquivo.";alert.addButton(withTitle:"Reiniciar");alert.addButton(withTitle:"Continuar gravando");if alert.runModal() == .alertFirstButtonReturn { command("restart") } }
    @objc func pen() { setTool("pen") }
    @objc func arrow() { setTool("arrow") }
    @objc func region() { setTool("region") }
    @objc func cursor() {annotationPanel?.ignoresMouseEvents=true}
    @objc func clear() {canvas?.marks=[];canvas?.needsDisplay=true;annotationPanel?.ignoresMouseEvents=true;queue.async{self.marks=[]}}
    func setTool(_ tool:String) {canvas?.tool=tool;annotationPanel?.ignoresMouseEvents=false;}
    func command(_ cmd:String) {
        // Never enqueue cancellation behind a blocking camera/encoder operation.
        if cmd == "cancel" {Task{await self.cancelPreparation()};return}
        queue.async {
        let action = cmd == "toggle" ? (self.state == "paused" ? "resume":"pause") : cmd
        if action.hasPrefix("camera-shape:") {
            let shape=CameraShape.parse(String(action.dropFirst("camera-shape:".count)))
            self.cameraShape=shape
            DispatchQueue.main.async{self.previewView?.shape=shape}
            return
        }
        switch action {
        case "record": guard self.state == "preview", self.previewReady else {return};self.state="starting";Task {do{try await self.recordPrepared()}catch{self.fail(error.localizedDescription)}}
        case "show-camera": DispatchQueue.main.async{self.showCamera()}
        case "show-controls": DispatchQueue.main.async{self.showControls()}
        case "pause": guard self.state == "recording" else {return};self.clock.anchor=CMClockGetTime(CMClockGetHostTimeClock());self.state="paused";emit("paused")
        case "resume": guard self.state == "paused" else {return};self.resuming=true;self.state="recording";emit("recording",duration:self.elapsed)
        case "stop": self.stopRequested=true;if self.state == "preview" {Task{await self.cancelPreparation()};return};guard self.state == "recording" || self.state == "paused" || self.state == "awaiting_frame" else {return};self.state="finishing";self.watchdog.arm(25,"Salvando o vídeo");emit("finishing");Task {await self.finish()}
        case "restart": guard self.state == "recording" || self.state == "paused" else {return};self.writer?.cancelWriting();try? FileManager.default.removeItem(at:self.output);self.firstTime=nil;self.clock=PauseClock();self.elapsed=0;self.lastTime = .zero;self.resuming=false;do{try self.makeWriter();self.state="awaiting_frame";self.watchdog.arm(15,"Reiniciando a captura");emit("restarted")}catch{emit("error",error.localizedDescription);exit(1)}
        default:break
        }
    }}
    func captureOutput(_ output:AVCaptureOutput,didOutput sampleBuffer:CMSampleBuffer,from connection:AVCaptureConnection) {
        guard let buffer=CMSampleBufferGetImageBuffer(sampleBuffer) else {return}
        updateCameraBuffer(buffer)
    }
    func updateCameraBuffer(_ buffer:CVPixelBuffer) {
        cameraImage=CIImage(cvPixelBuffer:buffer)
        let now=ProcessInfo.processInfo.systemUptime
        guard now-lastPreview>=0.1 else {return};lastPreview=now
        // Keep preview independent of the compositor's GPU/CIContext. VideoToolbox
        // converts the camera's actual BGRA buffer; CoreGraphics resizes on CPU.
        var source:CGImage?
        let status=VTCreateCGImageFromCVPixelBuffer(buffer,options:nil,imageOut:&source)
        let height=max(1,480*CVPixelBufferGetHeight(buffer)/max(1,CVPixelBufferGetWidth(buffer)))
        guard status==noErr,let source,
              let bitmap=CGContext(data:nil,width:480,height:height,bitsPerComponent:8,bytesPerRow:0,space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue) else {fail("Não foi possível converter a prévia da câmera (\(status)).");return}
        bitmap.interpolationQuality = .medium;bitmap.draw(source,in:CGRect(x:0,y:0,width:480,height:height))
        guard let frame=bitmap.makeImage() else {fail("Não foi possível desenhar a prévia da câmera.");return}
        // The native bubble and Studio show the same sample that feeds composition.
        DispatchQueue.main.async {
            self.previewView?.image=frame
        }
        let path=argument("--preview-file")
        if !path.isEmpty {
            let bitmap=NSBitmapImageRep(cgImage:frame)
            do {
                guard let data=bitmap.representation(using:.jpeg,properties:[.compressionFactor:0.75]) else {throw failure("Não foi possível preparar a prévia da câmera.")}
                try data.write(to:URL(fileURLWithPath:path),options:.atomic)
            } catch {fail("Falha na prévia ao vivo: \(error.localizedDescription)");return}
        }
        previewFrameCount+=1
        if previewFrameCount == 1 || previewFrameCount % 50 == 0 {emit("camera-frame","\(previewFrameCount) quadros da câmera recebidos")}
        publishPreviewReady()
    }
    func stream(_ stream:SCStream,didOutputSampleBuffer sampleBuffer:CMSampleBuffer,of type:SCStreamOutputType) {
        consume(sampleBuffer, type: type)
    }
    func consume(_ sampleBuffer:CMSampleBuffer, type:SCStreamOutputType) {
        guard state == "recording" || state == "awaiting_frame",CMSampleBufferDataIsReady(sampleBuffer) else {return}
        let raw=CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
        if resuming {
            if let anchor=clock.anchor,raw<anchor{return}
            clock.resume(at:raw);resuming=false
        }
        lastRaw=raw
        let time=clock.adjusted(raw)
        if type == .screen {
            if cameraEnabled && cameraImage == nil {return}
            guard let source=CMSampleBufferGetImageBuffer(sampleBuffer),let writer,let video,let adaptor else{return}
            if firstTime == nil {guard writer.startWriting() else{fail(writer.error?.localizedDescription ?? "Falha ao iniciar a gravação.");return};writer.startSession(atSourceTime:time);firstTime=time}
            guard writer.status == .writing, video.isReadyForMoreMediaData,let pool=adaptor.pixelBufferPool else{return}
            if lastTime != .zero,time<=lastTime{return}
            var pixel:CVPixelBuffer?;CVPixelBufferPoolCreatePixelBuffer(nil,pool,&pixel)
            guard let pixel else{return}
            let bounds=CGRect(x:0,y:0,width:width,height:height)
            var image=CIImage(cvPixelBuffer:source)
            image=image.transformed(by:CGAffineTransform(scaleX:CGFloat(width)/image.extent.width,y:CGFloat(height)/image.extent.height))
            if let camera=cameraImage {
                image=composeCamera(camera,over:image)
            }
            if !marks.isEmpty,let cg=CGContext(data:nil,width:width,height:height,bitsPerComponent:8,bytesPerRow:0,space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue) {
                drawMarks(cg,marks:marks,rect:bounds,flipped:false)
                if let overlay=cg.makeImage(){image=CIImage(cgImage:overlay).composited(over:image)}
            }
            context.render(image,to:pixel,bounds:bounds,colorSpace:CGColorSpaceCreateDeviceRGB())
            if !adaptor.append(pixel,withPresentationTime:time){fail(writer.error?.localizedDescription ?? "Falha ao gravar um quadro.");return}
            lastTime=time;elapsed=CMTimeGetSeconds(time-(firstTime ?? time))
            if state == "awaiting_frame" {state="recording";watchdog.disarm();emit("recording",duration:elapsed)}
        } else {
            guard firstTime != nil, time >= firstTime!, let writer,writer.status == .writing else{return}
            let input=type == .microphone ? mic:audio
            guard let input,input.isReadyForMoreMediaData else{return}
            var count=0;CMSampleBufferGetSampleTimingInfoArray(sampleBuffer,entryCount:0,arrayToFill:nil,entriesNeededOut:&count)
            guard count>0 else{return}
            var timings=Array(repeating:CMSampleTimingInfo(),count:count)
            guard CMSampleBufferGetSampleTimingInfoArray(sampleBuffer,entryCount:count,arrayToFill:&timings,entriesNeededOut:&count)==noErr else{return}
            for i in timings.indices{timings[i].presentationTimeStamp=clock.adjusted(timings[i].presentationTimeStamp);if timings[i].decodeTimeStamp.isValid{timings[i].decodeTimeStamp=clock.adjusted(timings[i].decodeTimeStamp)}}
            var adjusted:CMSampleBuffer?
            CMSampleBufferCreateCopyWithNewTiming(allocator:kCFAllocatorDefault,sampleBuffer:sampleBuffer,sampleTimingEntryCount:count,sampleTimingArray:&timings,sampleBufferOut:&adjusted)
            if let adjusted,!input.append(adjusted){fail(writer.error?.localizedDescription ?? "Falha ao gravar o áudio.")}
        }
    }
    // Crop centrally at uniform scale. The mask has antialiased alpha, so the
    // desktop is visible outside the shape rather than an opaque rectangle.
    func composeCamera(_ camera:CIImage,over background:CIImage)->CIImage {
        let side=max(1,Int(min(cameraRect.width*CGFloat(width),cameraRect.height*CGFloat(height)).rounded()))
        let rect=CGRect(x:cameraRect.minX*CGFloat(width),y:cameraRect.minY*CGFloat(height),width:CGFloat(side),height:CGFloat(side))
        let fill=cameraFillRect(camera.extent.size,in:rect)
        let scale=fill.width/camera.extent.width
        let scaled=camera.transformed(by:CGAffineTransform(scaleX:scale,y:scale))
        let foreground=scaled.transformed(by:CGAffineTransform(translationX:rect.midX-scaled.extent.midX,y:rect.midY-scaled.extent.midY)).cropped(to:rect)
        if maskCache?.0 != side || maskCache?.1 != cameraShape {
            guard let mask=cameraMask(side:side,shape:cameraShape) else{fail("Não foi possível preparar o formato da câmera.");return background}
            maskCache=(side,cameraShape,CIImage(cgImage:mask))
        }
        let mask=maskCache!.2.transformed(by:CGAffineTransform(translationX:rect.minX,y:rect.minY))
        return foreground.applyingFilter("CIBlendWithAlphaMask",parameters:[kCIInputBackgroundImageKey:CIImage.empty(),kCIInputMaskImageKey:mask]).cropped(to:rect).composited(over:background)
    }
    func stopCamera() async {
        await withCheckedContinuation { (done:CheckedContinuation<Void,Never>) in
            cameraQueue.async {self.session?.stopRunning();done.resume()}
        }
    }
    func cancelPreparation() async {
        let mustSave=await withCheckedContinuation { (done:CheckedContinuation<Bool,Never>) in
            queue.async {let hasFrames=self.firstTime != nil;if !hasFrames{self.state="cancelling"};done.resume(returning:hasFrames)}
        }
        if mustSave {command("stop");return}
        watchdog.arm(5,"Desligando a câmera")
        try? await stream?.stopCapture();await stopCamera()
        await MainActor.run{self.closeUI()}
        emit("cancelled","Prévia encerrada; câmera e microfone liberados.")
        await MainActor.run{NSApp.terminate(nil)}
    }
    func fail(_ message:String){guard state != "error" else{return};state="error";watchdog.arm(10,"Encerrando após falha");if software{emit("error",message);return};Task {try? await stream?.stopCapture();await self.stopCamera();await MainActor.run{self.closeUI()};emit("error",message);await MainActor.run{NSApp.terminate(nil)}}}
    func stream(_ stream:SCStream,didStopWithError error:Error){queue.async{self.fail(error.localizedDescription)}}
    func finish() async {
        try? await stream?.stopCapture()
        await stopCamera()
        await withCheckedContinuation { (continuation:CheckedContinuation<Void,Never>) in queue.async{
            guard let writer=self.writer,writer.status == .writing,self.firstTime != nil else{emit("error","A gravação terminou antes do primeiro quadro.");continuation.resume();return}
            self.video?.markAsFinished();self.audio?.markAsFinished();self.mic?.markAsFinished()
            writer.finishWriting{if writer.status == .completed{try? FileManager.default.setAttributes([.posixPermissions:0o600],ofItemAtPath:self.output.path);emit("saved",duration:self.elapsed)}else{emit("error",writer.error?.localizedDescription ?? "Não foi possível salvar o vídeo.")};continuation.resume()}
        }}
        await MainActor.run{self.closeUI();NSApp.terminate(nil)}
    }
    func closeUI(){if let parent=NSRunningApplication(processIdentifier:getppid()),parent.isHidden{parent.unhide();parent.activate(options:[.activateIgnoringOtherApps])};timer?.invalidate();cameraPanel?.close();annotationPanel?.close();toolbar?.close();let path=argument("--preview-file");if !path.isEmpty{try? FileManager.default.removeItem(atPath:path)}}
}
func failure(_ message:String)->NSError{NSError(domain:"N2Studio",code:1,userInfo:[NSLocalizedDescriptionKey:message])}

@available(macOS 15.0, *)
func testCameraShapes() throws {
    for source in [CGSize(width:640,height:480),CGSize(width:480,height:640)] {
        let target=CGRect(x:30,y:40,width:200,height:200)
        let fill=cameraFillRect(source,in:target)
        guard abs(fill.width/source.width-fill.height/source.height)<0.0001,
              abs(fill.midX-target.midX)<0.0001,abs(fill.midY-target.midY)<0.0001,
              fill.width>=target.width,fill.height>=target.height else {throw failure("Recorte da câmera distorcido ou descentralizado.")}
    }
    for shape in [CameraShape.square,.round,.square] {
        guard let mask=cameraMask(side:100,shape:shape),let data=mask.dataProvider?.data,let bytes=CFDataGetBytePtr(data) else{throw failure("Máscara da câmera indisponível.")}
        func alpha(_ x:Int,_ y:Int)->UInt8 {bytes[y*mask.bytesPerRow+x*4+3]}
        guard alpha(0,0)==0,alpha(50,50)==255,alpha(50,0)>240,
              alpha(5,5)==(shape == .round ? 0:255) else{throw failure("Máscara não recorta o formato esperado.")}
        var softened=false
        for y in 0..<100 {for x in 0..<100 {let a=alpha(x,y);if a>0 && a<255{softened=true}}}
        guard softened else{throw failure("Contorno da câmera sem suavização.")}
    }
    print("PASS: máscaras quadrada/redonda/quadrada, centro opaco, cantos transparentes, alpha suave e recorte proporcional central nos dois formatos de entrada; sem dispositivos físicos.")
}
@available(macOS 15.0, *)
func testCameraCompositor() throws {
    let recorder=Recorder(output:URL(fileURLWithPath:"/unused-shape-test"))
    recorder.width=320;recorder.height=240
    recorder.cameraRect=CGRect(x:0.25,y:70.0/240,width:100.0/320,height:100.0/240)
    let camera=CIImage(color:CIColor(red:0.9,green:0.2,blue:0.1)).cropped(to:CGRect(x:0,y:0,width:160,height:90))
    let background=CIImage(color:CIColor(red:0.1,green:0.2,blue:0.8)).cropped(to:CGRect(x:0,y:0,width:320,height:240))
    var baseline=[UInt8](repeating:0,count:320*240*4)
    baseline.withUnsafeMutableBytes {raw in
        recorder.context.render(background,toBitmap:raw.baseAddress!,rowBytes:320*4,bounds:background.extent,format:.RGBA8,colorSpace:CGColorSpaceCreateDeviceRGB())
    }
    guard baseline.contains(where:{$0 != 0}) else{throw failure("Core Image devolveu pixels vazios até para o fundo sem câmera; composição não verificável neste ambiente.")}
    for shape in [CameraShape.square,.round,.square] {
        recorder.cameraShape=shape
        let composed=recorder.composeCamera(camera,over:background)
        var pixels=[UInt8](repeating:0,count:320*240*4)
        pixels.withUnsafeMutableBytes {raw in
            recorder.context.render(composed,toBitmap:raw.baseAddress!,rowBytes:320*4,bounds:CGRect(x:0,y:0,width:320,height:240),format:.RGBA8,colorSpace:CGColorSpaceCreateDeviceRGB())
        }
        // The camera is vertically centred so these samples work in either row order.
        func index(_ x:Int,_ y:Int)->Int {(y*320+x)*4}
        func red(_ x:Int,_ y:Int)->Bool {let i=index(x,y);return pixels[i]>180 && pixels[i+2]<80 && pixels[i+3]>240}
        func blue(_ x:Int,_ y:Int)->Bool {let i=index(x,y);return pixels[i]<80 && pixels[i+2]>180 && pixels[i+3]>240}
        guard red(130,120),blue(80,70),blue(10,10),
              (shape == .round ? blue(85,75):red(85,75)) else {
            let samples=[(130,120),(80,70),(85,75),(10,10)].map{ x,y in
                let direct=(y*320+x)*4,flipped=((239-y)*320+x)*4
                return "\(x),\(y) direto=\(Array(pixels[direct..<direct+4])) invertido=\(Array(pixels[flipped..<flipped+4]))"
            }.joined(separator:"; ")
            throw failure("Compositor \(shape.rawValue): centro ou transparência incorretos. \(samples)")
        }
    }
    print("PASS: quadrada/redonda/quadrada, recorte proporcional central, alpha suave e pixels do compositor sobre a tela; sem dispositivos físicos.")
}
func testOverlayPlacement() {
    for bounds in [CGRect(x:0,y:30,width:1440,height:850),CGRect(x:-1280,y:-900,width:1280,height:880),CGRect(x:1440,y:200,width:900,height:1400)] {
        for input in [CGRect(x:-5000,y:9000,width:260,height:220),CGRect(x:9000,y:-5000,width:2000,height:1800)] {
            let result=visibleFrame(input,in:bounds)
            precondition(bounds.contains(result),"The entire camera/toolbar must stay on the selected display")
        }
    }
}

/// Tests the actual JPEG transport using synthetic colors, without devices or UI.
@available(macOS 15.0, *)
func syntheticPreviewTest() throws {
    let path=argument("--preview-file")
    guard !path.isEmpty else {throw failure("Informe --preview-file para o teste sintético.")}
    let recorder=Recorder(output:URL(fileURLWithPath:path+".unused"),software:true)
    recorder.state="preview";recorder.cameraEnabled=true
    var previous:Data?
    for color:[UInt8] in [[20,20,230,255],[230,20,20,255]] {
        var buffer:CVPixelBuffer?
        guard CVPixelBufferCreate(kCFAllocatorDefault,640,480,kCVPixelFormatType_32BGRA,nil,&buffer)==kCVReturnSuccess,let buffer else {throw failure("Falha no buffer de teste.")}
        CVPixelBufferLockBaseAddress(buffer,[])
        let pixels=CVPixelBufferGetBaseAddress(buffer)!.assumingMemoryBound(to:UInt8.self)
        let row=CVPixelBufferGetBytesPerRow(buffer)
        for y in 0..<480 {for x in 0..<640 {for c in 0..<4 {pixels[y*row+x*4+c]=color[c]}}}
        CVPixelBufferUnlockBaseAddress(buffer,[])
        recorder.lastPreview=0
        recorder.updateCameraBuffer(buffer)
        let bytes=try Data(contentsOf:URL(fileURLWithPath:path))
        guard let frame=NSBitmapImageRep(data:bytes),frame.pixelsWide==480,frame.pixelsHigh==360,bytes != previous else {throw failure("A prévia sintética não atualizou os pixels.")}
        previous=bytes
    }
    guard recorder.previewFrameCount==2,recorder.previewReady,recorder.firstTime==nil,recorder.writer==nil else {throw failure("A prévia não deve iniciar o arquivo de gravação.")}
    let attributes=try FileManager.default.attributesOfItem(atPath:path)
    guard (attributes[.posixPermissions] as? NSNumber)?.intValue == 0o600 else {throw failure("A prévia temporária deve ser privada.")}
    print("PASS: dois quadros JPEG distintos 480x360, prévia pronta sem writer, arquivo temporário 0600; câmera física e painel não testados.")
}

/// Exercises the actual frame compositor and writer without accessing a screen,
/// camera or microphone. The two-second synthetic pause must not extend output.
@available(macOS 15.0, *)
func syntheticMediaTest(_ output:URL) throws {
    let recorder=Recorder(output:output, software:true);recorder.width=320;recorder.height=180
    recorder.cameraImage=CIImage(color:CIColor(red:0.6,green:0.45,blue:1)).cropped(to:CGRect(x:0,y:0,width:120,height:90))
    recorder.marks=[Mark(points:[CGPoint(x:0.35,y:0.55),CGPoint(x:0.7,y:0.3)],tool:"arrow")]
    try recorder.makeWriter();recorder.state="recording"
    var format:CMVideoFormatDescription?
    for i in 0..<90 {
        if i>0 {
            let deadline=Date().addingTimeInterval(5)
            while recorder.video?.isReadyForMoreMediaData == false {
                guard recorder.writer?.status == .writing else{throw recorder.writer?.error ?? failure("Synthetic encoder stopped")}
                guard Date()<deadline else{throw failure("Synthetic encoder timed out waiting for a frame")}
                Thread.sleep(forTimeInterval:0.002)
            }
        }
        var pixel:CVPixelBuffer?
        let status=CVPixelBufferCreate(kCFAllocatorDefault,320,180,kCVPixelFormatType_32BGRA,nil,&pixel)
        guard status==kCVReturnSuccess,let pixel else{throw failure("Synthetic buffer allocation failed (\(status))")}
        let image=CIImage(color:CIColor(red:0.08+Double(i)/1000,green:0.11,blue:0.17)).cropped(to:CGRect(x:0,y:0,width:320,height:180))
        recorder.context.render(image,to:pixel)
        if format==nil{CMVideoFormatDescriptionCreateForImageBuffer(allocator:kCFAllocatorDefault,imageBuffer:pixel,formatDescriptionOut:&format)}
        guard let format else{throw failure("Synthetic format creation failed")}
        let raw=CMTime(seconds:100+Double(i)/30+(i>=45 ? 2:0),preferredTimescale:600)
        if i==45{recorder.clock.anchor=CMTime(seconds:101.5,preferredTimescale:600);recorder.clock.resume(at:raw)}
        var timing=CMSampleTimingInfo(duration:CMTime(value:1,timescale:30),presentationTimeStamp:raw,decodeTimeStamp:.invalid)
        var sample:CMSampleBuffer?
        CMSampleBufferCreateReadyWithImageBuffer(allocator:kCFAllocatorDefault,imageBuffer:pixel,formatDescription:format,sampleTiming:&timing,sampleBufferOut:&sample)
        guard let sample else{throw failure("Synthetic sample creation failed")}
        recorder.consume(sample, type:.screen)
        guard recorder.state != "error" else{throw recorder.writer?.error ?? failure("Synthetic frame could not be written")}
    }
    guard let writer=recorder.writer,writer.status == .writing else{throw failure("Synthetic writer failed")}
    recorder.video?.markAsFinished();let done=DispatchSemaphore(value:0)
    writer.finishWriting{done.signal()};done.wait()
    guard writer.status == .completed else{throw writer.error ?? failure("Synthetic writer did not complete")}
    try FileManager.default.setAttributes([.posixPermissions:0o600],ofItemAtPath:output.path)
    print("PASS: 90 frames composited and written; synthetic two-second pause removed.")
}

class Player:NSObject {
    var window:NSWindow!
    var player:AVPlayer!
    var timeObserver:Any?
    @objc func rate(_ sender:NSButton){player.rate=Float(sender.title.replacingOccurrences(of:"×",with:"")) ?? 1}
    @objc func toggle(){if player.rate==0{player.play()}else{player.pause()}}
    @objc func back(){let t=CMTimeGetSeconds(player.currentTime());player.seek(to:CMTime(seconds:max(0,t-10),preferredTimescale:600))}
    @objc func forward(){let t=CMTimeGetSeconds(player.currentTime());player.seek(to:CMTime(seconds:t+10,preferredTimescale:600))}
    func open(_ url:URL){
        player=AVPlayer(url:url)
        let item=player.currentItem
        Task { @MainActor in if let tracks=try? await item?.asset.loadTracks(withMediaType:.audio){let mix=AVMutableAudioMix();mix.inputParameters=tracks.map{let p=AVMutableAudioMixInputParameters(track:$0);p.setVolume(1,at:.zero);return p};item?.audioMix=mix} }
        window=NSWindow(contentRect:CGRect(x:0,y:0,width:1060,height:690),styleMask:[.titled,.closable,.resizable,.miniaturizable],backing:.buffered,defer:false);window.title="N² Squad · \(url.deletingPathExtension().lastPathComponent)";window.center();window.isReleasedWhenClosed=false
        window.appearance=NSAppearance(named:.aqua);window.isOpaque=true;window.backgroundColor = .white
        let stack=NSStackView();stack.orientation = .vertical;stack.spacing=0
        let view=AVPlayerView();view.player=player;view.controlsStyle = .floating;view.showsFullScreenToggleButton=true
        stack.addArrangedSubview(view);view.heightAnchor.constraint(greaterThanOrEqualToConstant:300).isActive=true
        let controls=NSStackView();controls.spacing=14;controls.edgeInsets=NSEdgeInsets(top:12,left:20,bottom:12,right:20)
        for (label,selector) in [("−10 s",#selector(back)),("Reproduzir / Pausar",#selector(toggle)),("+10 s",#selector(forward))]{controls.addArrangedSubview(NSButton(title:label,target:self,action:selector))}
        for value in ["0.5×","0.75×","1×","1.25×","1.5×","2×"]{controls.addArrangedSubview(NSButton(title:value,target:self,action:#selector(rate)))}
        stack.addArrangedSubview(controls);window.contentView=stack;window.makeKeyAndOrderFront(nil);NSApp.activate(ignoringOtherApps:true)
        let seconds=Double(argument("--seek","0")) ?? 0;let speed=Float(argument("--rate","1")) ?? 1
        player.seek(to:CMTime(seconds:seconds,preferredTimescale:600),toleranceBefore:.zero,toleranceAfter:.zero){[weak self]_ in self?.player.rate=speed}
        NotificationCenter.default.addObserver(forName:NSWindow.willCloseNotification,object:window,queue:.main){_ in NSApp.terminate(nil)}
    }
}
class AppDelegate:NSObject,NSApplicationDelegate {
    var recorder:AnyObject?
    var player:Player?
    func applicationDidFinishLaunching(_ notification:Notification){
        let args=CommandLine.arguments
        if args.contains("--reveal") || args.contains("--trash") {
            do {
                let path = argument(args.contains("--trash") ? "--trash" : "--reveal")
                let url = URL(fileURLWithPath:path)
                let values = try url.resourceValues(forKeys:[.isRegularFileKey,.isSymbolicLinkKey])
                guard values.isRegularFile == true, values.isSymbolicLink != true else {throw failure("Selecione um arquivo de vídeo local válido.")}
                if args.contains("--trash") {try FileManager.default.trashItem(at:url,resultingItemURL:nil)}
                else {NSWorkspace.shared.activateFileViewerSelecting([url])}
                emit("done");exit(0)
            } catch {FileHandle.standardError.write(Data(error.localizedDescription.utf8));exit(1)}
        } else if args.contains("--devices") {
            var rows:[[String:String]]=[]
            for (kind,types,media) in [("camera",[AVCaptureDevice.DeviceType.builtInWideAngleCamera,.external,.continuityCamera],AVMediaType.video),("microphone",[AVCaptureDevice.DeviceType.microphone],AVMediaType.audio)] {
                let devices=AVCaptureDevice.DiscoverySession(deviceTypes:types,mediaType:media,position:.unspecified).devices
                rows.append(["id":"","name":"Automático · " + (automaticDevice(media)?.localizedName ?? "nenhum dispositivo"),"kind":kind])
                rows += devices.map {["id":$0.uniqueID,"name":$0.localizedName,"kind":kind]}
            }
            do{FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject:rows));exit(0)}catch{exit(1)}
        } else if args.contains("--sources") {
            Task { do{let content=try await shareableContent();var rows:[[String:Any]]=content.displays.enumerated().map{["id":$0.element.displayID,"kind":"display","name":"Tela \($0.offset+1) · \($0.element.width) × \($0.element.height)"]};rows += content.windows.filter{$0.frame.width>100 && $0.frame.height>100 && $0.owningApplication?.processID != getpid()}.map{["id":$0.windowID,"kind":"window","name":"\($0.owningApplication?.applicationName ?? "Janela") · \($0.title ?? "Sem título")"]};let data=try JSONSerialization.data(withJSONObject:rows);FileHandle.standardOutput.write(data);exit(0)}catch{FileHandle.standardError.write(Data(error.localizedDescription.utf8));exit(1)} }
        }else if args.contains("--record") {
            guard #available(macOS 15.0,*) else{emit("error","Captura requer macOS 15 ou superior.");exit(1)}
            let recorder=Recorder(output:URL(fileURLWithPath:argument("--record")));self.recorder=recorder
            Task {do{try await recorder.start()}catch{emit("error",error.localizedDescription);exit(1)}}
            DispatchQueue.global().async{while let command=readLine(){recorder.command(command)};recorder.command("cancel")}
        }else if args.contains("--play") {let p=Player();player=p;p.open(URL(fileURLWithPath:argument("--play")))}
        else {emit("error","Use --sources, --record ou --play.");exit(1)}
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool{player != nil}
}
@main struct Entry {
    static func main(){
        umask(0o077)
        if CommandLine.arguments.contains("--self-test-shapes") {
            guard #available(macOS 15.0,*) else{exit(1)}
            do{try testCameraShapes()}catch{FileHandle.standardError.write(Data(error.localizedDescription.utf8));exit(1)}
            return
        }
        if CommandLine.arguments.contains("--self-test-compositor") {
            guard #available(macOS 15.0,*) else{exit(1)}
            do{try testCameraCompositor()}catch{FileHandle.standardError.write(Data(error.localizedDescription.utf8));exit(1)}
            return
        }
        if CommandLine.arguments.contains("--self-test-preview") {
            guard #available(macOS 15.0,*) else {exit(1)}
            do{try syntheticPreviewTest()}catch{FileHandle.standardError.write(Data(error.localizedDescription.utf8));exit(1)}
            return
        }
        if CommandLine.arguments.contains("--self-test-media") {
            guard #available(macOS 15.0,*) else{exit(1)}
            do{try syntheticMediaTest(URL(fileURLWithPath:argument("--self-test-media")))}catch{FileHandle.standardError.write(Data(error.localizedDescription.utf8));exit(1)}
            return
        }
        if CommandLine.arguments.contains("--self-test") {
            let denied=screenCaptureError(NSError(domain:SCStreamErrorDomain,code:SCStreamError.Code.userDeclined.rawValue)) as NSError
            precondition(denied.code == SCStreamError.Code.userDeclined.rawValue && denied.localizedDescription.contains("mesma cópia"))
            let unrelated=NSError(domain:"fixture",code:73,userInfo:[NSLocalizedDescriptionKey:"fixture preserved"])
            precondition((screenCaptureError(unrelated) as NSError).localizedDescription == "fixture preserved")
            testOverlayPlacement()
            var c=PauseClock();c.anchor=CMTime(seconds:10,preferredTimescale:600);c.resume(at:CMTime(seconds:15,preferredTimescale:600));precondition(abs(CMTimeGetSeconds(c.adjusted(CMTime(seconds:20,preferredTimescale:600)))-15)<0.001);precondition(c.anchor==nil)
            let before=c.offset;c.resume(at:CMTime(seconds:25,preferredTimescale:600));precondition(c.offset==before)
            precondition(videoBitrate(pixels:1280*720)==2_500_000)
            precondition(videoBitrate(pixels:1920*1080)==4_000_000)
            precondition(videoBitrate(pixels:230_400)==800_000)
            precondition(videoBitrate(pixels:230_401)==1_500_000)
            precondition(videoBitrate(pixels:8_294_401)==9_500_000)
            print("PASS: pausa, retomada duplicada, limites, taxas de 720p/1080p e posicionamento em três monitores virtuais.");return
        }
        let app=NSApplication.shared;let delegate=AppDelegate();app.delegate=delegate
        app.setActivationPolicy(CommandLine.arguments.contains("--play") ? .regular:.accessory)
        withExtendedLifetime(delegate){app.run()}
    }
}
