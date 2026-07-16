// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "PlanLoopDesktop",
    platforms: [
        .macOS(.v14),
    ],
    products: [
        .executable(
            name: "PlanLoopDesktop",
            targets: ["PlanLoopDesktop"],
        ),
    ],
    targets: [
        .executableTarget(
            name: "PlanLoopDesktop",
            path: "Sources/PlanLoopDesktop",
        ),
        .testTarget(
            name: "PlanLoopDesktopTests",
            dependencies: ["PlanLoopDesktop"],
            path: "Tests/PlanLoopDesktopTests",
        ),
    ],
)
