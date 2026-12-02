import AppKit
import Foundation
let root=URL(fileURLWithPath:CommandLine.arguments[1])
func bitmap(_ file:String)->NSBitmapImageRep {NSBitmapImageRep(data:try! Data(contentsOf:root.appendingPathComponent(file)))!}
func rgb(_ im:NSBitmapImageRep,_ x:Int,_ y:Int)->[Int] {let c=im.colorAt(x:x,y:y)!.usingColorSpace(.sRGB)!;return [c.redComponent,c.greenComponent,c.blueComponent,c.alphaComponent].map{Int(($0*255).rounded())}}
func luminance(_ a:[Double])->Double {let v=a.map{let c=$0/255;return c<=0.04045 ? c/12.92:pow((c+0.055)/1.055,2.4)};return v[0]*0.2126+v[1]*0.7152+v[2]*0.0722}
func contrast(_ a:[Double],_ b:[Double])->Double {let x=luminance(a),y=luminance(b);return ((max(x,y)+0.05)/(min(x,y)+0.05)*100).rounded()/100}
let before=bitmap("reabertura-rust-screenshot.png"),after=bitmap("matte-final-framebuffer.png")
let report:[String:Any]=["kind":"native app framebuffer; not WindowServer capture","dimensions":[after.pixelsWide,after.pixelsHigh],"sidebar_before":rgb(before,15,200),"sidebar_after":rgb(after,15,200),"content_after":rgb(after,after.pixelsWide-20,200),"contrast":["text_on_panel":contrast([29,29,31],[242,242,244]),"muted_on_panel":contrast([99,99,104],[242,242,244]),"white_on_accent":contrast([255,255,255],[145,43,66])]]
let data=try JSONSerialization.data(withJSONObject:report,options:[.prettyPrinted,.sortedKeys]);try data.write(to:root.appendingPathComponent("matte-pixels.json"));print(String(data:data,encoding:.utf8)!)
