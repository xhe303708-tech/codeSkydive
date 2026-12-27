// swift-tools-version: 5.10
// codeSkydive native macOS helper: AX tree, ScreenCaptureKit single-window capture,
// AX actions, background keyboard/text input, and Unix socket server.
import PackageDescription

let package = Package(
    name: "codeSkydiveNative",
    platforms: [.macOS(.v14)],
    targets: [
        .target(
            name: "OSDNativeSupport",
            path: "Sources/OSDNativeSupport"
        ),
        .executableTarget(
            name: "OSDNative",
            dependencies: ["OSDNativeSupport"],
            path: "Sources/OSDNative",
            linkerSettings: [
                .linkedFramework("AppKit"),
                .linkedFramework("ApplicationServices"),
                .linkedFramework("Carbon"),
                .linkedFramework("CoreGraphics"),
                .linkedFramework("IOKit"),
                .linkedFramework("ScreenCaptureKit"),
                .linkedFramework("Vision"),
            ]
        ),
        .testTarget(
            name: "OSDNativeTests",
            dependencies: ["OSDNativeSupport"],
            path: "Tests/OSDNativeTests"
        ),
    ]
)
