import CryptoKit
import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct ChatGPTOnboardingReceiptStoreTests {
    @Test
    func savesAndLoadsPresentationOnlyReceiptWithPrivatePermissions() throws {
        let directory = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let fileURL = directory.appendingPathComponent("receipt.json")
        let store = ChatGPTOnboardingReceiptStore(fileURL: fileURL)

        let saved = try store.save(endpoint: " HTTPS://MCP.Example.test/mcp ", acknowledgedAt: Date(timeIntervalSince1970: 1_700_000_000))
        let loaded = ChatGPTOnboardingReceiptStore(fileURL: fileURL).load()

        #expect(loaded == saved)
        #expect(saved.source == ChatGPTOnboardingReceipt.presentationOnlySource)
        #expect(saved.endpoint == "https://mcp.example.test/mcp")
        let permissions = try FileManager.default.attributesOfItem(atPath: fileURL.path)[.posixPermissions] as? NSNumber
        #expect(permissions?.intValue == 0o600)
    }

    @Test
    func authenticatedReadbackReceiptUsesDedicatedSource() throws {
        let directory = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let fileURL = directory.appendingPathComponent("receipt.json")
        let store = ChatGPTOnboardingReceiptStore(fileURL: fileURL)

        let saved = try store.saveAuthenticatedReadback(
            endpoint: "https://mcp.example.test/mcp",
            acknowledgedAt: Date(timeIntervalSince1970: 1_700_000_001),
        )
        let loaded = ChatGPTOnboardingReceiptStore(fileURL: fileURL).load()

        #expect(loaded == saved)
        #expect(saved.source == ChatGPTOnboardingReceipt.authenticatedReadbackSource)
    }

    @Test
    func malformedReceiptFailsClosedAndIsPreservedByContentDigest() throws {
        let directory = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let fileURL = directory.appendingPathComponent("receipt.json")
        let malformed = Data("{\"schema_version\":999,\"endpoint\":\"not-https\"}".utf8)
        try malformed.write(to: fileURL)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: fileURL.path)
        let store = ChatGPTOnboardingReceiptStore(fileURL: fileURL)

        #expect(throws: ChatGPTOnboardingReceiptStoreError.invalidReceipt) {
            _ = try store.save(endpoint: "https://mcp.example.test/mcp")
        }
        #expect(store.load() == nil)
        #expect(store.isMalformed)
        let digest = SHA256.hash(data: malformed).map { String(format: "%02x", $0) }.joined()
        #expect(store.malformedReceiptDigest == digest)
        #expect(store.malformedReceiptURL?.lastPathComponent == "chatgpt-onboarding-receipt.malformed-\(digest).json")
        #expect(FileManager.default.fileExists(atPath: store.malformedReceiptURL?.path ?? ""))
        #expect(throws: ChatGPTOnboardingReceiptStoreError.invalidReceipt) {
            _ = try store.save(endpoint: "https://mcp.example.test/mcp")
        }
    }

    @Test
    func symlinkReceiptIsRejectedAndNeverFollowed() throws {
        let directory = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let targetURL = directory.appendingPathComponent("target.json")
        let fileURL = directory.appendingPathComponent("receipt.json")
        let targetStore = ChatGPTOnboardingReceiptStore(fileURL: targetURL)
        _ = try targetStore.save(endpoint: "https://mcp.example.test/mcp")
        try FileManager.default.createSymbolicLink(at: fileURL, withDestinationURL: targetURL)
        let store = ChatGPTOnboardingReceiptStore(fileURL: fileURL)

        #expect(store.load() == nil)
        #expect(store.isMalformed)
        #expect(throws: ChatGPTOnboardingReceiptStoreError.invalidReceipt) {
            _ = try store.save(endpoint: "https://mcp.example.test/mcp")
        }
    }

    @Test
    func endpointRejectsCredentialsQueriesAndFragments() {
        for endpoint in [
            "https://user@example.test/mcp",
            "https://example.test/mcp?token=secret",
            "https://example.test/mcp#secret",
            "http://example.test/mcp",
        ] {
            #expect(throws: ChatGPTOnboardingReceiptError.invalidEndpoint) {
                _ = try ChatGPTOnboardingReceipt(endpoint: endpoint)
            }
        }
    }

    @Test
    func nonPresentationSourceCannotCreateReceipt() {
        #expect(throws: ChatGPTOnboardingReceiptError.invalidReceipt) {
            _ = try ChatGPTOnboardingReceipt(
                endpoint: "https://mcp.example.test/mcp",
                source: "AUTHORITY",
            )
        }
    }

    @Test
    func encodedReceiptContainsPresentationMetadataOnly() throws {
        let receipt = try ChatGPTOnboardingReceipt(endpoint: "https://mcp.example.test/mcp")
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        let data = try encoder.encode(receipt)
        let text = String(decoding: data, as: UTF8.self)

        #expect(text.contains("PRESENTATION_ONLY"))
        #expect(text.contains("mcp.example.test"))
        #expect(text.contains("token") == false)
        #expect(text.contains("access") == false)
        #expect(text.contains("refresh") == false)
    }

    private func makeTemporaryDirectory() throws -> URL {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopReceiptStore-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory
    }
}
