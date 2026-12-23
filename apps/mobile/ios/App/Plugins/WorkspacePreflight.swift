import Capacitor
import Foundation
import OSLog
import UIKit
import WebKit

private let allowedPreflightPaths: Set<String> = ["/.well-known/t3/environment", "/api/auth/session"]

final class WorkspaceNoRedirectDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

enum WorkspaceCookies {
    static func matches(_ cookie: HTTPCookie, url: URL) -> Bool {
        if let expires = cookie.expiresDate, expires <= Date() { return false }
        if cookie.isSecure && url.scheme?.lowercased() != "https" { return false }
        guard let host = url.host?.lowercased() else { return false }
        let rawDomain = cookie.domain.lowercased()
        let bareDomain = rawDomain.hasPrefix(".") ? String(rawDomain.dropFirst()) : rawDomain
        let domainMatches = host == bareDomain ||
            (rawDomain.hasPrefix(".") && host.hasSuffix(".\(bareDomain)"))
        guard domainMatches else { return false }
        let urlPath = url.path.isEmpty ? "/" : url.path
        let cookiePath = cookie.path.isEmpty ? "/" : cookie.path
        if urlPath == cookiePath { return true }
        guard urlPath.hasPrefix(cookiePath) else { return false }
        return cookiePath.hasSuffix("/") ||
            urlPath[urlPath.index(urlPath.startIndex, offsetBy: cookiePath.count)] == "/"
    }

    @MainActor
    static func headerFields(for url: URL, profileId: UUID) async -> [String: String] {
        let store = WKWebsiteDataStore(forIdentifier: profileId).httpCookieStore
        let allCookies = await store.allCookies()
        let matching = allCookies.filter { matches($0, url: url) }
        return matching.isEmpty ? [:] : HTTPCookie.requestHeaderFields(with: matching)
    }
}

enum WorkspacePreflight {
    static func isLauncher(_ page: URL?) -> Bool {
        page?.scheme == "capacitor" && page?.host == "localhost"
    }

    @MainActor
    static func requestProfileUrl(_ call: CAPPluginCall, page: URL?) async {
        let allowHTTP = call.getBool("allowInsecureHttp") == true
        guard isLauncher(page),
              let id = call.getString("profileId").flatMap(WorkspaceProfile.validID),
              let originInput = call.getString("origin"),
              let origin = WorkspaceProfile.canonicalOrigin(originInput, allowHTTP: allowHTTP),
              let urlInput = call.getString("url"),
              let targetUrl = URL(string: urlInput),
              targetUrl.user == nil, targetUrl.password == nil,
              targetUrl.query == nil, targetUrl.fragment == nil,
              WorkspaceProfile.originString(targetUrl) == origin.absoluteString,
              allowedPreflightPaths.contains(targetUrl.path) else {
            call.reject("Invalid preflight request.", "invalid_request")
            return
        }
        var request = URLRequest(url: targetUrl)
        request.httpMethod = "GET"
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        for (field, value) in await WorkspaceCookies.headerFields(for: targetUrl, profileId: id) {
            request.setValue(value, forHTTPHeaderField: field)
        }
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.timeoutIntervalForRequest = 15
        config.timeoutIntervalForResource = 20
        let delegate = WorkspaceNoRedirectDelegate()
        let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        do {
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse else {
                call.reject("Invalid HTTP response.", "network_error")
                return
            }
            var headers: [String: String] = [:]
            for (rawKey, rawValue) in http.allHeaderFields {
                let key = String(describing: rawKey).lowercased()
                if key == "set-cookie" { continue }
                headers[key] = String(describing: rawValue)
            }
            let body: String
            if (300..<400).contains(http.statusCode) {
                body = ""
            } else {
                let slice = data.prefix(1_000_001)
                body = String(decoding: slice, as: UTF8.self)
            }
            call.resolve(["status": http.statusCode, "headers": headers, "body": body])
        } catch {
            call.reject("The server could not be reached.", "network_error", error)
        }
    }
}

final class WorkspaceGatewaySignInController: UIViewController, WKNavigationDelegate, UIAdaptivePresentationControllerDelegate {
    private let profileId: UUID
    private let origin: URL
    private let onFinish: (Result<Void, Error>) -> Void
    private var webView: WKWebView?
    private var settled = false
    private var readyToComplete = false
    private var challengeSeen = false
    private let noticeLabel = UILabel()
    private let logger = Logger(subsystem: "dev.doublepi.cox.mobile", category: "gateway")

    struct CancelledError: Error {}

    init(profileId: UUID, origin: URL, onFinish: @escaping (Result<Void, Error>) -> Void) {
        self.profileId = profileId
        self.origin = origin
        self.onFinish = onFinish
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Cloudflare Access"
        view.backgroundColor = UIColor(red: 0.08, green: 0.08, blue: 0.09, alpha: 1)
        navigationItem.rightBarButtonItem = UIBarButtonItem(
            barButtonSystemItem: .cancel, target: self, action: #selector(cancelTapped)
        )
        let config = WKWebViewConfiguration()
        config.websiteDataStore = WKWebsiteDataStore(forIdentifier: profileId)
        let wk = WKWebView(frame: .zero, configuration: config)
        wk.translatesAutoresizingMaskIntoConstraints = false
        wk.navigationDelegate = self
        wk.allowsBackForwardNavigationGestures = true
        wk.isInspectable = false
        view.addSubview(wk)
        noticeLabel.translatesAutoresizingMaskIntoConstraints = false
        noticeLabel.numberOfLines = 0
        noticeLabel.textAlignment = .center
        noticeLabel.font = .preferredFont(forTextStyle: .footnote)
        noticeLabel.textColor = .white; noticeLabel.backgroundColor = UIColor(white: 0.16, alpha: 0.94)
        noticeLabel.layer.cornerRadius = 10
        noticeLabel.clipsToBounds = true
        noticeLabel.isHidden = true
        view.addSubview(noticeLabel)
        NSLayoutConstraint.activate([
            wk.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            wk.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            wk.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            wk.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            noticeLabel.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 12),
            noticeLabel.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -12),
            noticeLabel.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -12),
        ])
        webView = wk
        wk.load(URLRequest(url: origin, cachePolicy: .reloadIgnoringLocalCacheData))
    }

    private func showNotice(_ notice: WorkspaceNotice) {
        let zh = Locale.preferredLanguages.first?.hasPrefix("zh") == true
        noticeLabel.text = "\(notice.title(chinese: zh))\n\(notice.detail(chinese: zh))"
        noticeLabel.isHidden = false
    }

    private func mainFailed(_ error: Error) {
        let code = (error as NSError).code
        guard code != NSURLErrorCancelled, !settled else { return }
        readyToComplete = false
        if challengeSeen { logger.error("gateway.verification_load_failed code=\(code)") }
        else { logger.error("gateway.main_load_failed code=\(code)") }
        showNotice(challengeSeen ? .verification : .network)
    }

    @objc private func cancelTapped() {
        complete(.failure(CancelledError()))
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        complete(.failure(CancelledError()))
    }

    private func complete(_ result: Result<Void, Error>) {
        guard !settled else { return }
        settled = true
        webView?.stopLoading()
        webView?.navigationDelegate = nil
        if presentingViewController != nil {
            dismiss(animated: true) { [onFinish] in onFinish(result) }
        } else {
            onFinish(result)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        let frame = action.targetFrame
        if let frame, !frame.isMainFrame, WorkspaceFrames.isExactBlank(url) {
            decisionHandler(.allow)
            return
        }
        guard url.scheme?.lowercased() == "https", url.host != nil,
              url.user == nil, url.password == nil else {
            logger.warning("gateway.security_refusal reason=transport")
            decisionHandler(.cancel)
            return
        }
        if frame == nil {
            decisionHandler(.cancel)
            readyToComplete = false
            noticeLabel.isHidden = true
            webView.load(action.request)
            return
        }
        if frame?.isMainFrame == true { readyToComplete = false }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if !response.isForMainFrame, let url = response.response.url,
           WorkspaceFrames.isExactBlank(url) {
            decisionHandler(.allow)
            return
        }
        guard let url = response.response.url, url.scheme?.lowercased() == "https" else {
            logger.warning("gateway.security_refusal reason=response_transport")
            decisionHandler(.cancel)
            return
        }
        if !response.isForMainFrame, WorkspaceFrames.verificationFailed(response.response) {
            logger.error("gateway.verification_frame_failed")
            showNotice(.verification)
        } else if response.isForMainFrame, let http = response.response as? HTTPURLResponse {
            if WorkspaceProfile.isAccessChallenge(http) {
                challengeSeen = true
                readyToComplete = false
                logger.warning("gateway.challenge_required")
            } else {
                readyToComplete = (200..<300).contains(http.statusCode) &&
                    WorkspaceProfile.originString(url) == origin.absoluteString &&
                    !url.path.hasPrefix("/cdn-cgi/")
            }
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        readyToComplete = false; noticeLabel.isHidden = true
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard readyToComplete, let url = webView.url,
              WorkspaceProfile.originString(url) == origin.absoluteString,
              !url.path.hasPrefix("/cdn-cgi/") else { return }
        complete(.success(()))
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                 withError error: Error) { mainFailed(error) }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        mainFailed(error)
    }
}
