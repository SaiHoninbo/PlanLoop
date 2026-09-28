import Foundation

@MainActor
final class AuthorityBrokerService: ObservableObject {
    @Published private(set) var snapshot = AuthorityBrokerSnapshot()

    private let identity: any DeviceProofSigner
    private let injectedFetcher: AuthoritySnapshotFetching?
    private let configuredSocketPath: URL?
    private var fetcher: AuthoritySnapshotFetching?
    private var socket: AuthorityBrokerSocket?
    private var configurationGeneration = 0
    private var currentConfiguration: DesktopConfiguration?

    init(
        identity: any DeviceProofSigner = DeviceIdentityStore(),
        snapshotFetcher: AuthoritySnapshotFetching? = nil,
        socketPath: URL? = nil,
    ) {
        self.identity = identity
        self.injectedFetcher = snapshotFetcher
        self.configuredSocketPath = socketPath
    }

    static func defaultSocketPath() -> URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("PlanLoop Desktop", isDirectory: true)
            .appendingPathComponent("runtime", isDirectory: true)
            .appendingPathComponent("authority.sock", isDirectory: false)
    }

    func start(configuration: DesktopConfiguration) {
        stop()
        snapshot = AuthorityBrokerSnapshot(state: .starting, message: "正在啟動 authority broker…")
        let brokerSocket = AuthorityBrokerSocket(path: configuredSocketPath ?? Self.defaultSocketPath())
        do {
            try activate(configuration: configuration)
            try brokerSocket.start { [weak self] data in
                guard let self else {
                    return Data("{\"brokerProtocolVersion\":1,\"requestId\":\"invalid-request\",\"result\":\"REJECTED\",\"errorCode\":\"BROKER_NOT_READY\"}\n".utf8)
                }
                return await self.handleEncoded(data)
            }
            self.socket = brokerSocket
            snapshot.state = .ready
            snapshot.message = "authority broker 已 Ready；只接受 Desktop 綁定的 session assertion"
        } catch {
            brokerSocket.stop()
            socket?.stop()
            fetcher = nil
            currentConfiguration = nil
            let state: AuthorityBrokerState = error is AuthorityBrokerProtocolError ? .notReady : .failed
            let message = state == .notReady ? "authority broker 設定缺失或無效" : "authority broker 啟動失敗：\(boundedErrorCode(error))"
            snapshot = AuthorityBrokerSnapshot(state: state, message: message)
        }
    }

    func stop() {
        configurationGeneration += 1
        socket?.stop()
        socket = nil
        fetcher = nil
        currentConfiguration = nil
        snapshot.state = snapshot.state == .notReady ? .notReady : .stopped
        snapshot.activeSessionId = ""
        snapshot.message = snapshot.state == .notReady ? "尚未設定 authority broker" : "authority broker 已停止"
    }

    func reconfigure(_ configuration: DesktopConfiguration) {
        guard snapshot.state == .ready || snapshot.state == .starting else { return }
        start(configuration: configuration)
    }

    func startForHuman(configuration: DesktopConfiguration) {
        start(configuration: configuration)
    }

    /// Provides Owner Capability with the same configured snapshot path used
    /// by this broker. The adapter stays bound to this service so a stop,
    /// reconfiguration, or session rotation invalidates in-flight requests.
    func ownerCapabilitySnapshotFetcher() -> (any AuthoritySnapshotFetching)? {
        guard snapshot.state == .ready,
              currentConfiguration != nil,
              fetcher != nil else { return nil }
        return AuthorityBrokerSnapshotFetcherAdapter { [weak self] input in
            guard let self else { throw AuthoritySnapshotCloudClientError.responseInvalid }
            return try await self.fetchOwnerCapabilitySnapshot(input)
        }
    }

    private func fetchOwnerCapabilitySnapshot(
        _ input: AuthoritySnapshotFetchInput,
    ) async throws -> SessionAuthoritySnapshot {
        guard snapshot.state == .ready,
              let configuration = currentConfiguration,
              let activeSessionId = configuration.activeSessionId.nilIfEmpty,
              let fetcher,
              input.purpose == .executionGate,
              input.expectedAuthorityRevision.map({ $0 >= 1 }) == true,
              input.deviceId == configuration.enrolledDeviceId,
              input.sessionId == activeSessionId else {
            throw AuthoritySnapshotCloudClientError.responseBindingMismatch
        }

        let generation = configurationGeneration
        let fetched = try await fetcher.fetch(input)
        guard generation == configurationGeneration,
              snapshot.state == .ready,
              currentConfiguration?.activeSessionId == activeSessionId,
              currentConfiguration?.enrolledDeviceId == input.deviceId else {
            throw AuthoritySnapshotCloudClientError.responseBindingMismatch
        }

        let encoded = try JSONEncoder().encode(fetched)
        let validated = try SessionAuthoritySnapshot.decodeStrict(encoded)
        guard validated.requestId == input.requestId,
              validated.runId == input.runId,
              validated.purpose == .executionGate,
              validated.sessionId == activeSessionId,
              validated.deviceId == input.deviceId,
              validated.expectedAuthorityRevision == input.expectedAuthorityRevision,
              case let .active(active) = validated,
              active.authorityRevision == input.expectedAuthorityRevision,
              let expiresAt = OwnerCapabilityProtocolV1DateFormatter.parse(active.expiresAt),
              expiresAt > Date() else {
            throw AuthoritySnapshotCloudClientError.responseBindingMismatch
        }
        return validated
    }

    func handle(_ request: AuthorityBrokerRequest) async -> AuthorityBrokerResult {
        guard snapshot.state == .ready,
              let configuration = currentConfiguration,
              let fetcher,
              let activeSessionId = configuration.activeSessionId.nilIfEmpty else {
            return .rejected(AuthorityBrokerErrorResponse(requestId: request.requestId, errorCode: .brokerNotReady))
        }
        guard request.expectedSessionId == activeSessionId else {
            return .rejected(AuthorityBrokerErrorResponse(requestId: request.requestId, errorCode: .sessionMismatch))
        }

        let generation = configurationGeneration
        let input = AuthoritySnapshotFetchInput(
            deviceId: configuration.enrolledDeviceId,
            sessionId: activeSessionId,
            requestId: request.requestId,
            runId: request.runId,
            purpose: request.purpose,
            expectedAuthorityRevision: request.expectedAuthorityRevision,
        )
        do {
            let snapshot = try await fetcher.fetch(input)
            guard generation == configurationGeneration,
                  currentConfiguration?.activeSessionId == activeSessionId else {
                return .rejected(AuthorityBrokerErrorResponse(requestId: request.requestId, errorCode: .activeSessionChanged))
            }
            let encoded = try JSONEncoder().encode(snapshot)
            let validationData: Data
            if request.expectedAuthorityRevision == nil {
                guard var object = try JSONSerialization.jsonObject(with: encoded) as? [String: Any] else {
                    return .rejected(AuthorityBrokerErrorResponse(requestId: request.requestId, errorCode: .cloudResponseInvalid))
                }
                object["expectedAuthorityRevision"] = NSNull()
                validationData = try JSONSerialization.data(withJSONObject: object)
            } else {
                validationData = encoded
            }
            let validated = try SessionAuthoritySnapshot.decodeStrict(validationData)
            guard validated.requestId == request.requestId,
                  validated.runId == request.runId,
                  validated.purpose == request.purpose,
                  validated.sessionId == activeSessionId,
                  validated.deviceId == configuration.enrolledDeviceId,
                  validated.expectedAuthorityRevision == request.expectedAuthorityRevision else {
                return .rejected(AuthorityBrokerErrorResponse(requestId: request.requestId, errorCode: .cloudResponseInvalid))
            }
            if let expectedAuthorityRevision = request.expectedAuthorityRevision {
                let actualAuthorityRevision: Int
                switch validated {
                case .active(let snapshot):
                    actualAuthorityRevision = snapshot.authorityRevision
                case .tombstone(let snapshot):
                    actualAuthorityRevision = snapshot.authorityRevision
                }
                if actualAuthorityRevision != expectedAuthorityRevision {
                    return .rejected(AuthorityBrokerErrorResponse(requestId: request.requestId, errorCode: .cloudResponseInvalid))
                }
            }
            return .snapshot(validated)
        } catch let error as AuthoritySnapshotCloudClientError {
            return .rejected(AuthorityBrokerErrorResponse(requestId: request.requestId, errorCode: brokerErrorCode(error)))
        } catch {
            return .rejected(AuthorityBrokerErrorResponse(requestId: request.requestId, errorCode: .authorityRejected))
        }
    }

    private func activate(configuration: DesktopConfiguration) throws {
        guard let url = URL(string: configuration.cloudBaseURL.trimmingCharacters(in: .whitespacesAndNewlines)),
              url.scheme?.lowercased() == "https",
              url.host != nil,
              isBrokerIdentifier(configuration.enrolledDeviceId),
              isBrokerIdentifier(configuration.activeSessionId) else {
            throw AuthorityBrokerProtocolError.invalidShape
        }
        configurationGeneration += 1
        currentConfiguration = configuration
        fetcher = injectedFetcher ?? AuthoritySnapshotCloudClient(baseURL: url, identity: identity)
        snapshot.socketPath = (configuredSocketPath ?? Self.defaultSocketPath()).path
        snapshot.activeSessionId = configuration.activeSessionId
    }

    private func handleEncoded(_ data: Data) async -> Data {
        let request: AuthorityBrokerRequest
        do {
            request = try AuthorityBrokerRequest.decodeStrict(data)
        } catch {
            return encode(.rejected(AuthorityBrokerErrorResponse(requestId: "invalid-request", errorCode: .invalidRequest)))
        }
        return encode(await handle(request))
    }

    private func encode(_ result: AuthorityBrokerResult) -> Data {
        do {
            switch result {
            case .snapshot(let snapshot): return try JSONEncoder().encode(snapshot) + Data([0x0A])
            case .rejected(let error): return try JSONEncoder().encode(error) + Data([0x0A])
            }
        } catch {
            return Data("{\"brokerProtocolVersion\":1,\"requestId\":\"invalid-request\",\"result\":\"REJECTED\",\"errorCode\":\"BROKER_NOT_READY\"}\n".utf8)
        }
    }

    private func brokerErrorCode(_ error: AuthoritySnapshotCloudClientError) -> AuthorityBrokerErrorCode {
        switch error {
        case .timeout: return .cloudTimeout
        case .unreachable: return .cloudUnreachable
        case .non2xx: return .cloudNon2xx
        case .invalidBaseURL, .responseInvalid, .responseBindingMismatch, .expiredSnapshot: return .cloudResponseInvalid
        }
    }

    private func boundedErrorCode(_ error: Error) -> String {
        if let code = error as? AuthorityBrokerSocketError { return code.errorDescription ?? "SOCKET_ERROR" }
        if let code = error as? AuthorityBrokerProtocolError { return code.errorDescription ?? "PROTOCOL_ERROR" }
        return "START_FAILED"
    }
}

private final class AuthorityBrokerSnapshotFetcherAdapter: AuthoritySnapshotFetching, @unchecked Sendable {
    private let operation: @Sendable (AuthoritySnapshotFetchInput) async throws -> SessionAuthoritySnapshot

    init(operation: @escaping @Sendable (AuthoritySnapshotFetchInput) async throws -> SessionAuthoritySnapshot) {
        self.operation = operation
    }

    func fetch(_ input: AuthoritySnapshotFetchInput) async throws -> SessionAuthoritySnapshot {
        try await operation(input)
    }
}

private func isBrokerIdentifier(_ value: String) -> Bool {
    value.range(of: "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$", options: .regularExpression) != nil
}

private extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}
