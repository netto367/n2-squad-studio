import AppKit
let root=URL(fileURLWithPath:CommandLine.arguments[1])
let source=NSImage(contentsOf:root.appendingPathComponent("assets/logo.png"))!
let rep=NSBitmapImageRep(bitmapDataPlanes:nil,pixelsWide:1280,pixelsHigh:720,bitsPerSample:8,samplesPerPixel:4,hasAlpha:true,isPlanar:false,colorSpaceName:.deviceRGB,bytesPerRow:0,bitsPerPixel:0)!
NSGraphicsContext.current=NSGraphicsContext(bitmapImageRep:rep)
source.draw(in:NSRect(x:0,y:-180,width:1280,height:1280))
NSColor.black.withAlphaComponent(0.8).setFill();NSRect(x:0,y:0,width:1280,height:100).fill()
NSAttributedString(string:"DEMONSTRAÇÃO N² · VÍDEO FICTÍCIO",attributes:[.font:NSFont.systemFont(ofSize:28,weight:.semibold),.foregroundColor:NSColor.white]).draw(at:NSPoint(x:40,y:35))
try rep.representation(using:.png,properties:[:])!.write(to:root.appendingPathComponent("sharing/preview/frame.png"))
