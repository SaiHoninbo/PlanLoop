// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "PlanLoopDesktop",
    platforms: [
        .macOS("27.0"),
    ],
    products: [
        .executable(
            name: "PlanLoopDesktop",
            targets: ["PlanLoopDesktop"],
        ),
    ],
    dependencies: [],
    targets: [
        .executableTarget(
            name: "PlanLoopDesktop",
            dependencies: [],
            path: "Sources/PlanLoopDesktop",
        ),
        .testTarget(
            name: "PlanLoopDesktopTests",
            dependencies: ["PlanLoopDesktop"],
            path: "Tests/PlanLoopDesktopTests",
        ),
    ],
)
