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
    dependencies: [
        .package(path: "../../../CodexUsageStatus"),
    ],
    targets: [
        .executableTarget(
            name: "PlanLoopDesktop",
            dependencies: [
                .product(name: "CodexUsageStatusCore", package: "codexusagestatus"),
            ],
            path: "Sources/PlanLoopDesktop",
        ),
        .testTarget(
            name: "PlanLoopDesktopTests",
            dependencies: [
                "PlanLoopDesktop",
                .product(name: "CodexUsageStatusCore", package: "codexusagestatus"),
            ],
            path: "Tests/PlanLoopDesktopTests",
        ),
    ],
)
