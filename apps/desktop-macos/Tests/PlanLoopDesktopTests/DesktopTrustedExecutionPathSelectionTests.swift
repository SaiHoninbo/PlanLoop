import Testing
@testable import PlanLoopDesktop

struct DesktopTrustedExecutionPathSelectionTests {
    @Test
    func sortsExplicitSubsetAndAllowsDescendantsOfApprovedDirectory() throws {
        let selected = ["src/auth/login.ts", "src/login.ts"]
        let result = try #require(DesktopTrustedExecutionPathSelection.canonicalSubset(
            selected,
            of: ["src", "tests/login.test.ts"],
        ))

        #expect(result == ["src/auth/login.ts", "src/login.ts"])
    }

    @Test
    func rejectsEmptyDuplicateOutOfScopeAndNonCanonicalSelections() {
        let approved = ["src"]

        #expect(DesktopTrustedExecutionPathSelection.canonicalSubset([], of: approved) == nil)
        #expect(DesktopTrustedExecutionPathSelection.canonicalSubset(["src/a.ts", "src/a.ts"], of: approved) == nil)
        #expect(DesktopTrustedExecutionPathSelection.canonicalSubset(["src-other/a.ts"], of: approved) == nil)
        #expect(DesktopTrustedExecutionPathSelection.canonicalSubset(["../outside.ts"], of: approved) == nil)
        #expect(DesktopTrustedExecutionPathSelection.canonicalSubset(["src\\outside.ts"], of: approved) == nil)
        #expect(DesktopTrustedExecutionPathSelection.canonicalSubset(["/absolute.ts"], of: approved) == nil)
    }

    @Test
    func rejectsMoreThanCloudProjectionLimit() {
        let paths = (0..<65).map { "src/file-\($0).ts" }
        #expect(DesktopTrustedExecutionPathSelection.canonicalSubset(paths, of: ["src"]) == nil)
    }

    @Test
    func addingDescendantNarrowsSelectionAndRejectsLaterWidening() throws {
        let directory = try #require(DesktopTrustedExecutionPathSelection.adding(
            "src",
            to: [],
            within: ["src"],
        ))
        #expect(directory == ["src"])

        let file = try #require(DesktopTrustedExecutionPathSelection.adding(
            "src/login.ts",
            to: directory,
            within: ["src"],
        ))
        #expect(file == ["src/login.ts"])
        #expect(DesktopTrustedExecutionPathSelection.adding(
            "src",
            to: file,
            within: ["src"],
        ) == nil)
    }

    @Test
    func addingSiblingPathPreservesTheExistingNarrowSubset() throws {
        let selected = try #require(DesktopTrustedExecutionPathSelection.adding(
            "src/login.ts",
            to: [],
            within: ["src"],
        ))
        let expanded = try #require(DesktopTrustedExecutionPathSelection.adding(
            "src/auth.ts",
            to: selected,
            within: ["src"],
        ))
        #expect(expanded == ["src/auth.ts", "src/login.ts"])
    }
}
