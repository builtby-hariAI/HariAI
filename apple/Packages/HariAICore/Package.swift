// swift-tools-version:5.9
// Built by Hari - MIT License
import PackageDescription

let package = Package(
    name: "HariAICore",
    platforms: [.macOS(.v13), .iOS(.v16)],
    products: [
        .library(name: "HariAICore", targets: ["HariAICore"]),
    ],
    dependencies: [
        // Apple's open-source CryptoKit API. Only linked off Apple platforms; Apple builds keep using system CryptoKit.
        .package(url: "https://github.com/apple/swift-crypto.git", from: "3.0.0"),
    ],
    targets: [
        .target(name: "HariAICore",
                dependencies: [.product(name: "Crypto", package: "swift-crypto", condition: .when(platforms: [.windows, .linux, .android]))],
                path: "Sources/HariAICore"),
        .testTarget(name: "HariAICoreTests",
                    dependencies: ["HariAICore",
                                   .product(name: "Crypto", package: "swift-crypto", condition: .when(platforms: [.windows, .linux, .android]))],
                    path: "Tests/HariAICoreTests",
                    exclude: ["Vectors"]),   // JSON vectors are read from the source tree by the tests (#filePath), not bundled
    ]
)
