// Brand assets are rendered from the current codeSkydive master under design/icon and copied into
// the app bundle by build.sh. This file only loads those assets; it keeps a neutral fallback for a
// partial build without the brand resources.
import AppKit

enum BrandMark {
    /// Application icon: the bundled AppIcon.icns, or a neutral symbol when the bundle has none.
    static func appIcon(size: CGFloat) -> NSImage {
        if let url = Bundle.main.url(forResource: "AppIcon", withExtension: "icns"),
           let icon = NSImage(contentsOf: url) {
            return icon
        }
        return NSImage(systemSymbolName: "play.fill", accessibilityDescription: "codeSkydive")
            ?? NSImage(size: NSSize(width: size, height: size))
    }

    /// Menu-bar template: the current brand silhouette, rendered as a template image.
    static func menuBarImage() -> NSImage {
        if let img = Bundle.main.image(forResource: "MenuBarTemplate") {
            img.isTemplate = true
            return img
        }
        let fallback = NSImage(size: NSSize(width: 18, height: 18), flipped: false) { rect in
            NSColor.labelColor.setFill()
            NSBezierPath(ovalIn: rect.insetBy(dx: 3, dy: 3)).fill()
            return true
        }
        fallback.isTemplate = true
        return fallback
    }

    /// Cursor companion: the current brand tile bundled as companion-256.png.
    static func companionImage(diameter d: CGFloat) -> NSImage {
        if let img = Bundle.main.image(forResource: "companion-256") { return img }
        return appIcon(size: d)
    }

    /// Writes AppIcon.iconset (16…1024 px) for iconutil when no prebuilt .icns is available.
    static func writeIconset(to dir: URL) throws {
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let icon = appIcon(size: 1024)
        for base in [16, 32, 128, 256, 512] {
            for scale in [1, 2] {
                let px = base * scale
                let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px, bitsPerSample: 8,
                                           samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                           colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
                NSGraphicsContext.saveGraphicsState()
                NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
                icon.draw(in: NSRect(x: 0, y: 0, width: px, height: px))
                NSGraphicsContext.restoreGraphicsState()
                let name = scale == 1 ? "icon_\(base)x\(base).png" : "icon_\(base)x\(base)@2x.png"
                try rep.representation(using: .png, properties: [:])!.write(to: dir.appendingPathComponent(name))
            }
        }
    }
}
