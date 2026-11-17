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
        .package(
            url: "https://github.com/SaiHoninbo/CodexUsageStatus.git",
            revision: "da16867331636fb8c6b1e60620c55b3d951892eb",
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
