import UIKit
import WebKit
import ObjectiveC
import Capacitor

class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // before the web view loads anything: the emulator needs a cross-origin isolated page (see below)
        CrossOriginIsolation.enable()
        return true
    }

    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }

    func application(
        _ application: UIApplication,
        supportedInterfaceOrientationsFor window: UIWindow?
    ) -> UIInterfaceOrientationMask {
        ApplicationDelegateProxy.shared.application(application, supportedInterfaceOrientationsFor: window)
    }
}

/// Pocket Link's emulator runs on threads (SharedArrayBuffer), and WebKit only allows those on a page that is
/// cross-origin isolated. Capacitor serves the app's files itself (capacitor://localhost) and has no setting
/// for the two headers that turn isolation on, so this wraps its file server: every response it sends gets
/// Cross-Origin-Opener-Policy and Cross-Origin-Embedder-Policy (and a same-origin resource policy) added.
/// The page can then check `crossOriginIsolated`, and the game runs with threads like it does in Safari.
enum CrossOriginIsolation {
    static let headers = [
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Embedder-Policy": "require-corp",
        "Cross-Origin-Resource-Policy": "same-origin",
    ]
    // the wrapper for each task WebKit hands out, so "stop" reaches the same object "start" used
    fileprivate static let wrappers = NSMapTable<AnyObject, IsolatedSchemeTask>.weakToStrongObjects()
    private static var enabled = false

    static func enable() {
        guard !enabled else { return }
        enabled = true
        let handlerClass: AnyClass = WebViewAssetHandler.self
        typealias Handler = @convention(c) (AnyObject, Selector, WKWebView, WKURLSchemeTask) -> Void
        let startSelector = #selector(WKURLSchemeHandler.webView(_:start:))
        let stopSelector = #selector(WKURLSchemeHandler.webView(_:stop:))
        guard let start = class_getInstanceMethod(handlerClass, startSelector),
              let stop = class_getInstanceMethod(handlerClass, stopSelector) else { return }
        let originalStart = unsafeBitCast(method_getImplementation(start), to: Handler.self)
        let originalStop = unsafeBitCast(method_getImplementation(stop), to: Handler.self)
        let newStart: @convention(block) (AnyObject, WKWebView, WKURLSchemeTask) -> Void = { handler, webView, task in
            let wrapped = IsolatedSchemeTask(task)
            wrappers.setObject(wrapped, forKey: task as AnyObject)
            originalStart(handler, startSelector, webView, wrapped)
        }
        let newStop: @convention(block) (AnyObject, WKWebView, WKURLSchemeTask) -> Void = { handler, webView, task in
            let wrapped = wrappers.object(forKey: task as AnyObject)
            wrapped?.isStopped = true
            originalStop(handler, stopSelector, webView, wrapped ?? task)
        }
        method_setImplementation(start, imp_implementationWithBlock(newStart))
        method_setImplementation(stop, imp_implementationWithBlock(newStop))
    }
}

/// Passes everything through to WebKit's task, adding the isolation headers to the response.
final class IsolatedSchemeTask: NSObject, WKURLSchemeTask {
    let base: WKURLSchemeTask
    var isStopped = false

    init(_ base: WKURLSchemeTask) { self.base = base }

    var request: URLRequest { base.request }

    func didReceive(_ response: URLResponse) {
        guard !isStopped else { return }
        if let http = response as? HTTPURLResponse, let url = http.url {
            var fields: [String: String] = [:]
            for (key, value) in http.allHeaderFields {
                if let key = key as? String, let value = value as? String { fields[key] = value }
            }
            for (key, value) in CrossOriginIsolation.headers { fields[key] = value }
            if let isolated = HTTPURLResponse(url: url, statusCode: http.statusCode, httpVersion: "HTTP/1.1", headerFields: fields) {
                base.didReceive(isolated)
                return
            }
        }
        base.didReceive(response)
    }

    func didReceive(_ data: Data) {
        guard !isStopped else { return }
        base.didReceive(data)
    }

    func didFinish() {
        guard !isStopped else { return }
        base.didFinish()
    }

    func didFailWithError(_ error: Error) {
        guard !isStopped else { return }
        base.didFailWithError(error)
    }
}
