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
    dependencies: [
        .package(
            url: "https://github.com/SaiHoninbo/CodexUsageStatus.git",
            revision: "83a41502898bc3c51e7e945c1ed9b4e389fe3a46",
        ),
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
