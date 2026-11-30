// swift-tools-version:5.9
// Built by Hari - MIT License
import PackageDescription

// Pure Swift view models, navigation, formatting and settings binding for the iPhone/iPad app.
// No SwiftUI, no UIKit: it builds and tests on Windows. The SwiftUI screens (apple/App/iOS) sit on top of it.
let package = Package(
    name: "HariAIAppModel",
    platforms: [.macOS(.v13), .iOS(.v16)],
    products: [
        .library(name: "HariAIAppModel", targets: ["HariAIAppModel"]),
    ],
    dependencies: [
        .package(path: "../HariAICore"),
    ],
    targets: [
        .target(name: "HariAIAppModel",
                dependencies: [.product(name: "HariAICore", package: "HariAICore")],
                path: "Sources/HariAIAppModel"),
        .testTarget(name: "HariAIAppModelTests",
                    dependencies: ["HariAIAppModel"],
                    path: "Tests/HariAIAppModelTests"),
    ]
)
