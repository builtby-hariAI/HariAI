// swift-tools-version:5.9
// Built by Hari - MIT License
import PackageDescription

let package = Package(
    name: "HariAICore",
    platforms: [.macOS(.v13), .iOS(.v16)],
    products: [
        .library(name: "HariAICore", targets: ["HariAICore"]),
    ],
    targets: [
        .target(name: "HariAICore", path: "Sources/HariAICore"),
        .testTarget(name: "HariAICoreTests", dependencies: ["HariAICore"], path: "Tests/HariAICoreTests"),
    ]
)
