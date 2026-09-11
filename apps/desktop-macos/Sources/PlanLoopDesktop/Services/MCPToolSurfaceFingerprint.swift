import CryptoKit
import Foundation

enum MCPToolSurfaceFingerprintError: LocalizedError, Equatable {
    case invalidJSON
    case missingToolsArray
    case invalidToolDescriptor
    case duplicateToolName(String)
    case normalizedKeyCollision(String)
    case frozenToolContractMismatch

    var errorDescription: String? {
        switch self {
        case .invalidJSON: return "MCP tools/list 不是有效 JSON"
        case .missingToolsArray: return "MCP tools/list 缺少 tools 陣列"
        case .invalidToolDescriptor: return "MCP tools/list 包含無效工具描述"
        case let .duplicateToolName(name): return "MCP tools/list 包含重複工具：\(name)"
        case let .normalizedKeyCollision(key): return "MCP tools/list 欄位 canonicalization 衝突：\(key)"
        case .frozenToolContractMismatch: return "MCP tools/list 不符合 frozen readonly tool contract"
        }
    }
}

struct MCPToolSurfaceFingerprint {
    static let algorithm = "PLANLOOP_MCP_TOOL_SURFACE_V1"
    static let frozenToolNames = [
        "list_dir", "list_repositories", "planloop_context_get", "planloop_engineering_work_status_get", "planloop_genesis_admission_intent_prepare", "planloop_goal_state_get",
        "planloop_implementation_gap_get", "planloop_project_state_get", "planloop_review_packet_get",
        "planloop_run_get", "planloop_runs_list", "planloop_source_change_summary_get", "read_file",
        "read_files", "repo_git_snapshot_get", "resolve_repository", "review_skills_list", "review_skills_resolve",
        "review_skills_validate", "search_text",
    ]
    private static let reservedKeys: Set<String> = ["__proto__", "constructor", "prototype"]

    static func make(from data: Data) throws -> MCPToolSurfaceSnapshot {
        let object = try parseJSON(from: data)
        let tools = try extractTools(from: object)
        let normalized = try tools.map(normalizeTool).sorted { $0.name < $1.name }
        var seenNames = Set<String>()
        var perToolDigest: [String: String] = [:]
        for tool in normalized {
            guard seenNames.insert(tool.name).inserted else { throw MCPToolSurfaceFingerprintError.duplicateToolName(tool.name) }
            perToolDigest[tool.name] = try digest(tool.value)
        }
        if normalized.count == Self.frozenToolNames.count,
           normalized.map(\.name) != Self.frozenToolNames {
            throw MCPToolSurfaceFingerprintError.frozenToolContractMismatch
        }
        let canonical = try canonicalJSONData(normalized.map(\.value))
        return MCPToolSurfaceSnapshot(
            algorithm: algorithm,
            digest: hexDigest(canonical),
            toolCount: normalized.count,
            toolNames: normalized.map(\.name),
            perToolDigest: perToolDigest,
        )
    }

    private struct NormalizedTool { let name: String; let value: [String: Any] }

    private static func parseJSON(from data: Data) throws -> Any {
        if let object = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) { return object }
        guard let text = String(data: data, encoding: .utf8) else { throw MCPToolSurfaceFingerprintError.invalidJSON }
        var firstObject: Any?
        for line in text.split(whereSeparator: \.isNewline) {
            let value = line.trimmingCharacters(in: .whitespacesAndNewlines)
            let payload = value.hasPrefix("data:") ? String(value.dropFirst(5)).trimmingCharacters(in: .whitespaces) : value
            guard !payload.isEmpty, payload != "[DONE]", let candidate = payload.data(using: .utf8),
                  let object = try? JSONSerialization.jsonObject(with: candidate, options: [.fragmentsAllowed]) else { continue }
            if firstObject == nil { firstObject = object }
            // Streamable HTTP may emit an event frame before the eventual
            // tools/list result. Prefer the first JSON object containing tools.
            if (try? extractTools(from: object)) != nil { return object }
        }
        if let firstObject { return firstObject }
        throw MCPToolSurfaceFingerprintError.invalidJSON
    }

    private static func extractTools(from object: Any) throws -> [[String: Any]] {
        if let dictionary = object as? [String: Any] {
            if let tools = dictionary["tools"] as? [[String: Any]] { return tools }
            if let result = dictionary["result"] as? [String: Any], let tools = result["tools"] as? [[String: Any]] { return tools }
        }
        throw MCPToolSurfaceFingerprintError.missingToolsArray
    }

    private static func normalizeTool(_ tool: [String: Any]) throws -> NormalizedTool {
        guard let rawName = tool["name"] as? String else { throw MCPToolSurfaceFingerprintError.invalidToolDescriptor }
        let name = rawName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { throw MCPToolSurfaceFingerprintError.invalidToolDescriptor }
        let value = try normalizeObject(tool)
        var normalized = value
        normalized["name"] = name
        // The legacy SDK advertises `execution.taskSupport`, while the modern
        // 2026 codec deliberately removes that deprecated wire field. Keep the
        // persisted cross-lane surface on their common client-visible subset,
        // while preserving any future client-visible execution metadata.
        if let execution = normalized["execution"] as? [String: Any],
           execution.keys.allSatisfy({ $0 == "taskSupport" }) {
            normalized.removeValue(forKey: "execution")
        }
        return NormalizedTool(name: name, value: normalized)
    }

    private static func normalizeObject(_ object: [String: Any]) throws -> [String: Any] {
        var result: [String: Any] = [:]
        for key in object.keys.sorted() {
            if reservedKeys.contains(key) {
                throw MCPToolSurfaceFingerprintError.normalizedKeyCollision(key)
            }
            result[key] = try normalizeValue(object[key] as Any)
        }
        return result
    }

    private static func normalizeValue(_ value: Any) throws -> Any {
        if let dictionary = value as? [String: Any] { return try normalizeObject(dictionary) }
        if let array = value as? [Any] { return try array.map(normalizeValue) }
        if value is NSNull || value is String || value is NSNumber { return value }
        throw MCPToolSurfaceFingerprintError.invalidToolDescriptor
    }

    private static func digest(_ object: Any) throws -> String { hexDigest(try canonicalJSONData(object)) }

    private static func canonicalJSONData(_ object: Any) throws -> Data {
        guard JSONSerialization.isValidJSONObject(object) else { throw MCPToolSurfaceFingerprintError.invalidToolDescriptor }
        return try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes])
    }

    private static func hexDigest(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
}
