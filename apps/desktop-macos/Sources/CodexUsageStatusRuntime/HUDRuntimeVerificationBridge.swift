import ApplicationServices
import AppKit
import Foundation

/// Explicit-launch-only bridge for post-terminal local HUD verification.
/// It exposes a read-only snapshot and routes dismissal commands through the
/// same UsageViewModel method used by the HUD's visible × button.
@MainActor
final class HUDRuntimeVerificationBridge {
    private struct Request: Decodable {
        let requestID: String
        let action: String
    }

    private weak var model: UsageViewModel?
    private var pollingTask: Task<Void, Never>?
    private let outputDirectory: URL
    private let candidateSHA: String

    init(
        arguments: [String] = ProcessInfo.processInfo.arguments,
        environment: [String: String] = ProcessInfo.processInfo.environment
    ) {
        let argumentDirectory = Self.argumentValue("--planloop-hud-verify-dir", in: arguments)
        let configuredDirectory = argumentDirectory ?? environment["PLANLOOP_HUD_VERIFY_DIR"]
        if let configuredDirectory, !configuredDirectory.isEmpty {
            outputDirectory = URL(fileURLWithPath: configuredDirectory, isDirectory: true)
        } else {
            outputDirectory = FileManager.default.temporaryDirectory
                .appendingPathComponent("PlanLoop-HUD-runtime-verification-\(ProcessInfo.processInfo.processIdentifier)", isDirectory: true)
        }
        candidateSHA = Self.argumentValue("--planloop-verify-candidate-sha", in: arguments)
            ?? environment["PLANLOOP_UI_VERIFY_CANDIDATE_SHA"]
            ?? "unbound"
    }

    private static func argumentValue(_ name: String, in arguments: [String]) -> String? {
        arguments.first(where: { $0.hasPrefix("\(name)=") })
            .map { String($0.dropFirst(name.count + 1)) }
    }

    func start(model: UsageViewModel) {
        guard ProcessInfo.processInfo.arguments.contains("--planloop-verify-hud"), pollingTask == nil else { return }
        self.model = model
        try? FileManager.default.createDirectory(at: outputDirectory, withIntermediateDirectories: true)
        pollingTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                guard let self, let model = self.model else { return }
                self.writeRuntimeSnapshot(from: model)
                self.consumeRequest(from: model)
                try? await Task.sleep(for: .milliseconds(400))
            }
        }
    }

    func stop() {
        pollingTask?.cancel()
        pollingTask = nil
        model = nil
    }

    private func writeRuntimeSnapshot(from model: UsageViewModel) {
        let cards = model.trackedChatExecutions
        let activeCount = cards.filter { !$0.state.isTerminal }.count
        let completedCount = cards.count - activeCount
        let payload: [String: Any] = [
            "candidateSHA": candidateSHA,
            "processIdentifier": ProcessInfo.processInfo.processIdentifier,
            "hudWindowNumber": hudWindowNumber(),
            "capturedAt": ISO8601DateFormatter().string(from: Date()),
            "activeTopLevelCardCount": activeCount,
            "visibleCompletedCardCount": completedCount,
            "visibleTotalCardCount": cards.count,
            "cards": cards.map { execution in
                [
                    "threadID": execution.key.threadID,
                    "turnID": execution.turnID,
                    "state": execution.state.isTerminal ? "completed" : "active",
                    "completedAt": execution.completedAt.map { ISO8601DateFormatter().string(from: $0) } as Any? ?? NSNull()
                ]
            }
        ]
        writeJSON(payload, to: outputDirectory.appendingPathComponent("runtime-state.json"))
    }

    private func consumeRequest(from model: UsageViewModel) {
        let requestURL = outputDirectory.appendingPathComponent("request.json")
        guard let data = try? Data(contentsOf: requestURL) else { return }
        try? FileManager.default.removeItem(at: requestURL)
        guard let request = try? JSONDecoder().decode(Request.self, from: data) else { return }

        if request.action == "dismiss-completed" {
            let completed = model.trackedChatExecutions.filter { $0.state.isTerminal }
            let dismissedTurns = completed.map { $0.turnID }
            for execution in completed {
                model.dismissTrackedChatExecution(execution.key)
            }
            writeRuntimeSnapshot(from: model)
            writeJSON([
                "requestID": request.requestID,
                "action": request.action,
                "accepted": true,
                "dismissedCompletedCardCount": completed.count,
                "dismissedTurnIDs": dismissedTurns,
                "candidateSHA": candidateSHA,
                "completedAt": ISO8601DateFormatter().string(from: Date())
            ], to: outputDirectory.appendingPathComponent("ack.json"))
        } else if request.action == "capture-accessibility" {
            let payload = accessibilitySnapshot()
            writeJSON(payload, to: outputDirectory.appendingPathComponent("accessibility-snapshot.json"))
            writeJSON([
                "requestID": request.requestID,
                "action": request.action,
                "accepted": true,
                "windowCount": payload["windowCount"] ?? 0,
                "candidateSHA": candidateSHA,
                "completedAt": ISO8601DateFormatter().string(from: Date())
            ], to: outputDirectory.appendingPathComponent("ack.json"))
        } else {
            writeJSON([
                "requestID": request.requestID,
                "action": request.action,
                "accepted": false,
                "reason": "unsupported-action",
                "candidateSHA": candidateSHA,
                "completedAt": ISO8601DateFormatter().string(from: Date())
            ], to: outputDirectory.appendingPathComponent("ack.json"))
        }
    }

    private func accessibilitySnapshot() -> [String: Any] {
        let application = AXUIElementCreateApplication(ProcessInfo.processInfo.processIdentifier)
        AXUIElementSetMessagingTimeout(application, 2.0)
        var windowReference: CFTypeRef?
        let windowError = AXUIElementCopyAttributeValue(application, kAXWindowsAttribute as CFString, &windowReference)
        let windows = windowReference as? [AXUIElement] ?? []
        var budget = 4_000
        let nodes = windows.prefix(24).map { accessibilityNode($0, depth: 0, budget: &budget) }
        return [
            "candidateSHA": candidateSHA,
            "processIdentifier": ProcessInfo.processInfo.processIdentifier,
            "hudWindowNumber": hudWindowNumber(),
            "capturedAt": ISO8601DateFormatter().string(from: Date()),
            "accessibilityTrusted": AXIsProcessTrusted(),
            "windowQueryError": windowError.rawValue,
            "windowCount": windows.count,
            "windows": nodes
        ]
    }

    private func hudWindowNumber() -> Int {
        NSApplication.shared.windows.first(where: { $0.title == "PlanLoop Desktop HUD" })?.windowNumber ?? 0
    }

    private func accessibilityNode(_ element: AXUIElement, depth: Int, budget: inout Int) -> [String: Any] {
        budget -= 1
        let attributes = [
            kAXRoleAttribute as String,
            kAXSubroleAttribute as String,
            kAXTitleAttribute as String,
            kAXDescriptionAttribute as String,
            kAXValueAttribute as String,
            kAXHelpAttribute as String,
            kAXIdentifierAttribute as String
        ]
        var node: [String: Any] = [:]
        for attribute in attributes {
            var value: CFTypeRef?
            guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success,
                  let stringValue = value as? String,
                  !stringValue.isEmpty else { continue }
            node[attribute] = String(stringValue.prefix(220))
        }
        var actionReference: CFArray?
        if AXUIElementCopyActionNames(element, &actionReference) == .success,
           let actionReference,
           let actions = actionReference as? [String],
           !actions.isEmpty {
            node["actions"] = actions
        }
        guard depth < 18, budget > 0 else { return node }
        var childrenReference: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &childrenReference) == .success,
              let children = childrenReference as? [AXUIElement],
              !children.isEmpty else { return node }
        var childNodes: [[String: Any]] = []
        for child in children.prefix(1_500) where budget > 0 {
            childNodes.append(accessibilityNode(child, depth: depth + 1, budget: &budget))
        }
        node["children"] = childNodes
        return node
    }

    private func writeJSON(_ payload: [String: Any], to url: URL) {
        guard JSONSerialization.isValidJSONObject(payload),
              let data = try? JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted, .sortedKeys]) else { return }
        try? data.write(to: url, options: .atomic)
    }
}
