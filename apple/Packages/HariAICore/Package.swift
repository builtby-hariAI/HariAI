// swift-tools-version:5.9
// Built by Hari - MIT License
import PackageDescription

let package = Package(
    name: "HariAICore",
    platforms: [.macOS(.v13), .iOS(.v16)],
    products: [
        .library(name: "HariAICore", targets: ["HariAICore"]),
        // Dock screen logic (no UI, builds and tests everywhere) and the SwiftUI skin (Apple only).
        .library(name: "HariAIDock", targets: ["HariAIDock"]),
        .library(name: "HariAIDockUI", targets: ["HariAIDockUI"]),
    ],
    dependencies: [
        // Apple's open-source CryptoKit API. Only linked off Apple platforms; Apple builds keep using system CryptoKit.
        .package(url: "https://github.com/apple/swift-crypto.git", from: "3.0.0"),
    ],
    targets: [
        .target(name: "HariAICore",
                dependencies: [.product(name: "Crypto", package: "swift-crypto", condition: .when(platforms: [.windows, .linux, .android])),
                               .target(name: "HariAIObjCSupport", condition: .when(platforms: [.macOS, .iOS]))],
                path: "Sources/HariAICore"),
        // Apple only: catches Objective-C exceptions (AVAudioEngine raises them for a bad microphone) so voice fails softly.
        .target(name: "HariAIObjCSupport", path: "Sources/HariAIObjCSupport"),
        .target(name: "HariAIDock", dependencies: ["HariAICore"], path: "Sources/HariAIDock"),
        // Every file in here is wrapped in #if canImport(SwiftUI), so it is an empty module off Apple platforms.
        .target(name: "HariAIDockUI", dependencies: ["HariAIDock", "HariAICore"], path: "Sources/HariAIDockUI"),
        .testTarget(name: "HariAIDockTests", dependencies: ["HariAIDock", "HariAICore"], path: "Tests/HariAIDockTests"),
        .testTarget(name: "HariAICoreTests",
                    dependencies: ["HariAICore",
                                   .product(name: "Crypto", package: "swift-crypto", condition: .when(platforms: [.windows, .linux, .android]))],
                    path: "Tests/HariAICoreTests",
                    exclude: ["Vectors"]),   // JSON vectors are read from the source tree by the tests (#filePath), not bundled
    ]
)
