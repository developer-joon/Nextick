// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "NextickKit",
    platforms: [.iOS(.v18), .watchOS(.v11), .macOS(.v15)],
    products: [.library(name: "NextickKit", targets: ["NextickKit"])],
    targets: [
        .target(name: "NextickKit"),
        .testTarget(name: "NextickKitTests", dependencies: ["NextickKit"]),
    ],
    swiftLanguageModes: [.v5]
)
