import AppKit
import Foundation
let root=URL(fileURLWithPath:CommandLine.arguments[1])
let bundle=root.appendingPathComponent("dist/N2 Squad Studio.app")
let icon=bundle.appendingPathComponent("Contents/Resources/AppIcon.icns")
let ns=NSImage(contentsOf:icon)!
var rect=NSRect(origin:.zero,size:ns.size)
let cg=ns.cgImage(forProposedRect:&rect,context:nil,hints:nil)!
let bitmap=NSBitmapImageRep(cgImage:cg)
assert(bitmap.colorAt(x:0,y:0)!.alphaComponent==0)
let types=["icon_16x16.png","icon_16x16@2x.png","icon_32x32.png","icon_32x32@2x.png","icon_128x128.png","icon_128x128@2x.png","icon_256x256.png","icon_256x256@2x.png","icon_512x512.png","icon_512x512@2x.png"]
for name in types {
    let b=NSBitmapImageRep(data:try Data(contentsOf:root.appendingPathComponent("assets/AppIcon.iconset/"+name)))!
    assert(b.hasAlpha);assert(b.colorAt(x:0,y:0)!.alphaComponent==0)
    assert(b.colorAt(x:b.pixelsWide/2,y:b.pixelsHigh/2)!.alphaComponent>0.9)
}
let sheet=NSBitmapImageRep(bitmapDataPlanes:nil,pixelsWide:1000,pixelsHigh:450,bitsPerSample:8,samplesPerPixel:4,hasAlpha:true,isPlanar:false,colorSpaceName:.deviceRGB,bytesPerRow:0,bitsPerPixel:0)!
NSGraphicsContext.current=NSGraphicsContext(bitmapImageRep:sheet)
NSColor(srgbRed:0.91,green:0.92,blue:0.94,alpha:1).setFill();NSRect(x:0,y:0,width:1000,height:450).fill()
let finderIcon=NSWorkspace.shared.icon(forFile:bundle.path)
let icons=[NSWorkspace.shared.icon(forFile:"/System/Applications/Notes.app"),finderIcon,NSWorkspace.shared.icon(forFile:"/System/Applications/Calculator.app"),NSWorkspace.shared.icon(forFile:"/System/Library/CoreServices/Finder.app")]
for (i,im) in icons.enumerated(){im.draw(in:NSRect(x:CGFloat(i)*190+50,y:210,width:128,height:128))}
let attrs:[NSAttributedString.Key:Any]=[.font:NSFont.systemFont(ofSize:14),.foregroundColor:NSColor.black]
NSAttributedString(string:"NSWorkspace indisponível neste sandbox; placeholders do sistema (Dock/Finder pendentes)",attributes:attrs).draw(at:NSPoint(x:35,y:395))
NSAttributedString(string:"N²: 16 · 32 · 64 · 128 px / leitura direta do ICNS",attributes:attrs).draw(at:NSPoint(x:35,y:160))
var x:CGFloat=45
for size in [16,32,64,128]{ns.draw(in:NSRect(x:x,y:20,width:CGFloat(size),height:CGFloat(size)));x+=CGFloat(size)+45}
try sheet.representation(using:.png,properties:[:])!.write(to:root.appendingPathComponent("validation/icon-system-comparison.png"))
var fr=NSRect(origin:.zero,size:NSSize(width:1024,height:1024))
if let fcg=finderIcon.cgImage(forProposedRect:&fr,context:nil,hints:nil){try NSBitmapImageRep(cgImage:fcg).representation(using:.png,properties:[:])!.write(to:root.appendingPathComponent("validation/icon-finder-unavailable.png"))}
print("ICNS e 10 densidades decodificados; alpha externo zero. NSWorkspace devolveu placeholders; observação no Dock/Finder permanece pendente.")
