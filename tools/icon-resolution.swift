import AppKit
import Foundation
let root=URL(fileURLWithPath:CommandLine.arguments[1]),bundle=root.appendingPathComponent("dist/N2 Squad Studio.app")
func pixels(_ image:NSImage)->[UInt8] {
    let rep=NSBitmapImageRep(bitmapDataPlanes:nil,pixelsWide:128,pixelsHigh:128,bitsPerSample:8,samplesPerPixel:4,hasAlpha:true,isPlanar:false,colorSpaceName:.deviceRGB,bytesPerRow:512,bitsPerPixel:32)!
    NSGraphicsContext.saveGraphicsState();NSGraphicsContext.current=NSGraphicsContext(bitmapImageRep:rep)
    NSColor.clear.setFill();NSRect(x:0,y:0,width:128,height:128).fill();image.draw(in:NSRect(x:0,y:0,width:128,height:128));NSGraphicsContext.restoreGraphicsState()
    return Array(UnsafeBufferPointer(start:rep.bitmapData!,count:128*128*4))
}
let direct=NSImage(contentsOf:bundle.appendingPathComponent("Contents/Resources/AppIcon.icns"))!,resolved=NSWorkspace.shared.icon(forFile:bundle.path)
let a=pixels(direct),b=pixels(resolved)
let error=zip(a,b).reduce(0.0){$0+abs(Double($1.0)-Double($1.1))}/Double(a.count)/255
let report:[String:Any]=["comparison":"NSWorkspace resolved icon versus bundled ICNS at 128 px","mean_absolute_difference":error,"matches_within_3_percent":error<0.03,"dock_visually_observed":false,"finder_window_visually_observed":false]
let data=try JSONSerialization.data(withJSONObject:report,options:[.sortedKeys,.prettyPrinted]);try data.write(to:root.appendingPathComponent("validation/icon-resolution.json"));print(String(data:data,encoding:.utf8)!)
