import AppKit
import ImageIO
let root = URL(fileURLWithPath: CommandLine.arguments[1])
let dir = root.appendingPathComponent("assets/AppIcon.iconset")
try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
func draw(_ pixels: Int) -> NSBitmapImageRep {
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    let scale = CGFloat(pixels)/1024
    let transform = NSAffineTransform(); transform.scale(by: scale); transform.concat()
    NSColor.clear.setFill(); NSRect(x: 0, y: 0, width: 1024, height: 1024).fill()
    NSGraphicsContext.current?.imageInterpolation = .high
    let artwork=NSImage(contentsOf:root.appendingPathComponent("assets/originals/studio-icon-transparent.png"))!
    artwork.draw(in:NSRect(x:48,y:48,width:928,height:928),from:.zero,operation:.sourceOver,fraction:1)
    NSGraphicsContext.restoreGraphicsState()
    return rep
}
for size in [16,32,128,256,512] { for scale in [1,2] {
    let suffix = scale == 2 ? "@2x" : ""
    try draw(size*scale).representation(using: .png,properties: [:])!.write(to: dir.appendingPathComponent("icon_\(size)x\(size)\(suffix).png"))
}}
try draw(1024).representation(using: .png,properties: [:])!.write(to: root.appendingPathComponent("assets/AppIcon.png"))
print("Generated ten transparent icon densities and AppIcon.png")
