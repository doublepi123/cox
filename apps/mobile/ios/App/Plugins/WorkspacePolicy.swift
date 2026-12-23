import Foundation

struct WorkspaceProfile {
    let id: UUID
    let origin: URL
    let allowInsecureHttp: Bool
    let label: String
    let serverCount: Int
    let lastThreadPath: String?
    let gatewayLogin: Bool

    static func validID(_ input: String) -> UUID? {
        guard input.range(
            of: "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
            options: .caseInsensitive.union(.regularExpression)
        ) != nil else { return nil }
        return UUID(uuidString: input)
    }

    static func canonicalOrigin(_ input: String, allowHTTP: Bool) -> URL? {
        guard let url = URL(string: input), let host = url.host, !host.isEmpty,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              url.path.isEmpty, url.scheme == "https" || (allowHTTP && url.scheme == "http"),
              input == originString(url) else { return nil }
        return url
    }

    static func originString(_ url: URL) -> String {
        guard let scheme = url.scheme, let host = url.host else { return "" }
        let port = url.port ?? (scheme == "https" ? 443 : 80)
        let suffix = (scheme == "https" && port == 443) || (scheme == "http" && port == 80)
            ? "" : ":\(port)"
        return "\(scheme.lowercased())://\(host.lowercased())\(suffix)"
    }

    func matches(_ url: URL) -> Bool {
        url.user == nil && url.password == nil &&
            Self.originString(url) == origin.absoluteString
    }

    func permitsTransport(_ url: URL) -> Bool {
        url.user == nil && url.password == nil &&
            (url.scheme == "https" || (allowInsecureHttp && url.scheme == "http"))
    }

    func isGateway(_ url: URL) -> Bool {
        url.scheme == "https" &&
            ((url.host?.hasSuffix(".cloudflareaccess.com") ?? false) ||
             (matches(url) && url.path.hasPrefix("/cdn-cgi/access/")))
    }

    static func isAccessChallenge(_ response: HTTPURLResponse) -> Bool {
        if response.value(forHTTPHeaderField: "cf-mitigated")?
            .trimmingCharacters(in: .whitespaces).lowercased() == "challenge" { return true }
        guard [401, 403].contains(response.statusCode) else { return false }
        let headers = response.allHeaderFields
        return headers.keys.contains { String(describing: $0).lowercased().hasPrefix("cf-access-") } ||
            (response.value(forHTTPHeaderField: "www-authenticate")?.localizedCaseInsensitiveContains("Cloudflare-Access") ?? false)
    }

    var startURL: URL {
        guard let path = lastThreadPath, path.hasPrefix("/"), !path.hasPrefix("//"),
              let url = URL(string: path, relativeTo: origin)?.absoluteURL, matches(url)
        else { return origin }
        return url
    }
}

enum WorkspaceFrames {
    static func isExactBlank(_ url: URL) -> Bool {
        let value = url.absoluteString
        return value == "about:blank" || value == "about:srcdoc"
    }

    static func verificationFailed(_ response: URLResponse) -> Bool {
        guard let http = response as? HTTPURLResponse, let url = http.url,
              url.scheme == "https", url.host?.lowercased() == "challenges.cloudflare.com",
              url.port == nil || url.port == 443 else { return false }
        return http.statusCode >= 500 && !WorkspaceProfile.isAccessChallenge(http)
    }
}

enum WorkspaceNotice: Equatable, Sendable {
    case verification, network

    func title(chinese: Bool) -> String {
        switch self {
        case .verification: return chinese ? "人机验证加载失败" : "Verification failed to load"
        case .network: return chinese ? "网络连接失败" : "Connection problem"
        }
    }

    func detail(chinese: Bool) -> String {
        switch self {
        case .verification:
            return chinese
                ? "验证组件未能加载，请检查网络后返回重试。"
                : "The verification component could not load. Check your connection and try again."
        case .network:
            return chinese
                ? "页面暂时无法加载，请检查网络后重试。"
                : "The page could not load. Check your connection and try again."
        }
    }
}

struct WorkspacePolicy {
    enum Phase { case loading, ready, gatewayHandoff }
    enum Decision { case allow, external, refuse }
    var phase: Phase = .loading
    var generation = 0
    var bridgeToken: String?

    mutating func detach(gateway: Bool) {
        phase = gateway ? .gatewayHandoff : .loading
        generation += 1
        bridgeToken = nil
    }

    static func canOpenExternally(_ request: URLRequest) -> Bool {
        let method = request.httpMethod?.uppercased() ?? "GET"
        return method == "GET" && request.httpBody == nil && request.httpBodyStream == nil
    }

    mutating func navigate(_ url: URL, profile: WorkspaceProfile, main: Bool,
                           newWindow: Bool = false) -> Decision {
        if !main && !newWindow, WorkspaceFrames.isExactBlank(url) {
            return phase == .gatewayHandoff ? .allow : .refuse
        }
        guard profile.permitsTransport(url) else { return .refuse }
        if !main && !newWindow { return .allow }
        let gateway = profile.isGateway(url) || phase == .gatewayHandoff
        if newWindow {
            guard gateway else { return .external }
        } else {
            guard profile.matches(url) || gateway else { return .external }
        }
        detach(gateway: gateway)
        return .allow
    }

    mutating func commit(_ url: URL, profile: WorkspaceProfile, token: String) -> Bool {
        guard profile.matches(url), !profile.isGateway(url), !url.path.hasPrefix("/cdn-cgi/") else { return false }
        phase = .ready
        bridgeToken = token
        return true
    }

    func acceptsToken(_ candidate: String) -> Bool {
        guard phase == .ready, let token = bridgeToken else { return false }
        let actual = Array(candidate.utf8)
        let expected = Array(token.utf8)
        var difference = actual.count ^ expected.count
        for index in expected.indices {
            difference |= Int(expected[index] ^ (index < actual.count ? actual[index] : 0))
        }
        return difference == 0
    }
}
