import Capacitor
import Foundation
import UIKit

@objc(CoxLauncherUpdatesPlugin)
public final class CoxLauncherUpdatesPlugin: CAPPlugin, CAPBridgedPlugin, URLSessionTaskDelegate {
    public let identifier = "CoxLauncherUpdatesPlugin"
    public let jsName = "CoxLauncherUpdates"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getInstalledClient", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "fetchClientManifest", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openClientRelease", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openPrivacyPolicy", returnType: CAPPluginReturnPromise)
    ]

    @objc public func getInstalledClient(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self, self.isLauncher else {
                return call.reject("The launcher cannot read client information.", "updates_unavailable")
            }
            let info = Bundle.main.infoDictionary ?? [:]
            let version = info["CFBundleShortVersionString"] as? String ?? ""
            let build = info["CFBundleVersion"] as? String ?? ""
            let profile = Bundle.main.bundleURL.appendingPathComponent("embedded.mobileprovision")
            let hasProvisioningProfile = FileManager.default.fileExists(atPath: profile.path)
            let receipt = Bundle.main.appStoreReceiptURL
            let hasReceipt = receipt.map { FileManager.default.fileExists(atPath: $0.path) } ?? false
            let isSandboxReceipt = receipt?.lastPathComponent == "sandboxReceipt"
            #if DEBUG || targetEnvironment(simulator)
            let channel = "unknown"
            #else
            let channel = isSandboxReceipt && !hasProvisioningProfile ? "testflight" : (hasReceipt ? "unknown" : "sideload")
            #endif
            call.resolve(["channel": channel, "version": version, "build": build])
        }
    }

    @objc public func fetchClientManifest(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self, self.isLauncher else {
                return call.reject("The launcher cannot fetch updates.", "updates_unavailable")
            }
            Task { @MainActor [weak self] in
                guard let self else {
                    return call.reject("The launcher cannot fetch updates.", "updates_unavailable")
                }
                let configuration = URLSessionConfiguration.ephemeral
                configuration.timeoutIntervalForRequest = 15
                configuration.timeoutIntervalForResource = 20
                let session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
                defer { session.invalidateAndCancel() }
                do {
                    guard let url = URL(string: Self.manifestURL) else { throw UpdatesFailure.invalidResponse }
                    var request = URLRequest(url: url)
                    request.cachePolicy = .reloadIgnoringLocalCacheData
                    request.setValue("application/json", forHTTPHeaderField: "Accept")
                    let (data, response) = try await session.data(for: request)
                    guard data.count <= Self.maxManifestBytes,
                          let http = response as? HTTPURLResponse,
                          (200..<300).contains(http.statusCode),
                          let finalURL = http.url,
                          Self.permittedHosts.contains(finalURL.host ?? ""), finalURL.scheme == "https" else {
                        throw UpdatesFailure.invalidResponse
                    }
                    let manifest = try JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
                    call.resolve(["manifest": manifest])
                } catch {
                    call.reject("The update manifest could not be fetched.", "updates_unavailable", error)
                }
            }
        }
    }

    @objc public func openPrivacyPolicy(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self, self.isLauncher,
                  let url = URL(string: Self.privacyPolicyURL) else {
                return call.reject("The privacy policy could not be opened.", "privacy_unavailable")
            }
            UIApplication.shared.open(url) { opened in
                if opened { call.resolve() }
                else { call.reject("The privacy policy could not be opened.", "privacy_unavailable") }
            }
        }
    }

    @objc public func openClientRelease(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self, self.isLauncher,
                  let channel = call.getString("channel"),
                  ["android", "testflight", "sideload", "unknown"].contains(channel) else {
                return call.reject("The launcher cannot open this release.", "updates_unavailable")
            }
            if channel == "testflight" {
                guard let url = URL(string: Self.testFlightURL) else {
                    return call.reject("TestFlight is unavailable.", "updates_unavailable")
                }
                UIApplication.shared.open(URL(string: "itms-beta://")!) { opened in
                    if opened {
                        call.resolve()
                    } else {
                        UIApplication.shared.open(url) { openedStore in
                            if openedStore { call.resolve() }
                            else { call.reject("TestFlight could not be opened.", "updates_unavailable") }
                        }
                    }
                }
                return
            }
            let url: URL
            if channel == "unknown" {
                guard let alias = URL(string: Self.aliasReleaseURL) else {
                    return call.reject("The official Cox Mobile release page could not be opened.", "updates_unavailable")
                }
                url = alias
            } else {
                guard let version = call.getString("version"),
                      Self.versionPattern.firstMatch(in: version, range: NSRange(version.startIndex..., in: version)) != nil,
                      let releaseURL = URL(string: "https://github.com/doublepi123/cox/releases/tag/mobile-v\(version)") else {
                    return call.reject("Invalid Cox Mobile release version.", "updates_unavailable")
                }
                url = releaseURL
            }
            UIApplication.shared.open(url) { opened in
                if opened { call.resolve() }
                else { call.reject("The official Cox Mobile release page could not be opened.", "updates_unavailable") }
            }
        }
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask,
                           willPerformHTTPRedirection response: HTTPURLResponse,
                           newRequest request: URLRequest,
                           completionHandler: @escaping (URLRequest?) -> Void) {
        guard let url = request.url, url.scheme == "https",
              Self.permittedHosts.contains(url.host ?? ""), url.user == nil, url.password == nil else {
            completionHandler(nil)
            return
        }
        completionHandler(request)
    }

    private var isLauncher: Bool {
        bridge?.webView?.url?.scheme == "capacitor" && bridge?.webView?.url?.host == "localhost"
    }

    private enum UpdatesFailure: Error { case invalidResponse }
    private static let privacyPolicyURL = "https://doublepi.dev/cox/privacy/"
    private static let manifestURL = "https://github.com/doublepi123/cox/releases/download/cox-mobile-latest/mobile-updates.json"
    private static let aliasReleaseURL = "https://github.com/doublepi123/cox/releases/tag/cox-mobile-latest"
    private static let testFlightURL = "https://apps.apple.com/app/testflight/id899247664"
    private static let maxManifestBytes = 1_048_576
    private static let permittedHosts: Set<String> = ["github.com", "release-assets.githubusercontent.com"]
    private static let versionPattern = try! NSRegularExpression(pattern: "^[0-9]+\\.[0-9]+\\.[0-9]+$")
}
