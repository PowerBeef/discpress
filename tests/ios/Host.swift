import CryptoKit
import SwiftUI
import WebKit

// Test host only. The production HTML is an unmodified bundle resource.
@main struct DeviceHost: App {
    @State private var downloaded = false

    var body: some Scene {
        WindowGroup {
            Browser(downloaded: $downloaded)
                .ignoresSafeArea(.keyboard)
                .overlay(alignment: .top) {
                    if downloaded {
                        Text("Download captured").accessibilityIdentifier("captured")
                    }
                }
        }
    }
}

struct Browser: UIViewRepresentable {
    @Binding var downloaded: Bool

    func makeCoordinator() -> Bridge { Bridge { downloaded = true } }

    func makeUIView(context: Context) -> WKWebView {
        let bridge = context.coordinator
        let config = WKWebViewConfiguration()
        let controller = config.userContentController
        controller.add(bridge, name: "probe")
        controller.addUserScript(WKUserScript(source: Bridge.probe, injectionTime: .atDocumentStart,
                                               forMainFrameOnly: true))
        let view = WKWebView(frame: .zero, configuration: config)
        view.uiDelegate = bridge
        view.navigationDelegate = bridge
        let page = bridge.directory.appendingPathComponent("discpress.html")
        bridge.record("html", bridge.digest(page))
        let load = { view.loadFileURL(page, allowingReadAccessTo: bridge.directory) }
        // Use the real persistent store. A DVD relaunch must recover the previous output.
        if ProcessInfo.processInfo.arguments.contains("--fresh") {
            config.websiteDataStore.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(),
                                              modifiedSince: .distantPast) { _ = load() }
        } else {
            _ = load()
        }
        return view
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

@MainActor final class Bridge: NSObject, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandler, WKDownloadDelegate {
    let directory = Bundle.main.resourceURL!.appendingPathComponent("Fixtures")
    private let destination = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".chd")
    private let scenario = ProcessInfo.processInfo.environment["DISC_TEST"] ?? "unknown"
    private let captured: () -> Void

    init(captured: @escaping () -> Void) { self.captured = captured }

    // Force the download path instead of presenting a share sheet on a personal device.
    static let probe = #"""
    (() => {
      const send = (event, value) => window.webkit.messageHandlers.probe.postMessage([event, String(value)]);
      const fail = message => send('error', message);
      window.addEventListener('error', e => fail(e.message));
      window.addEventListener('unhandledrejection', e => fail(e.reason));
      document.addEventListener('securitypolicyviolation', e => fail(e.violatedDirective));
      console.error = (...args) => fail(args.join(' '));
      localStorage.setItem('chdman-web-ios-tip', '1');
      localStorage.setItem('chdman-web-debug', JSON.stringify({shareMax: 1}));
      document.addEventListener('DOMContentLoaded', () => {
        let start, last;
        document.addEventListener('click', e => {
          if (e.target.closest('.job-foot .primary')) start = performance.now();
        }, true);
        const sample = () => {
          const states = Array.from(document.querySelectorAll('.job'), job => job.dataset.state);
          const status = [innerWidth, innerHeight, document.documentElement.scrollWidth,
            states.join(','), document.querySelector('#dockText').innerText,
            document.querySelector('#chipStore')?.innerText].join(' | ');
          if (status !== last) send('state', last = status);
          if (start && states.includes('done')) {
            send('conversionMs', Math.round(performance.now() - start));
            start = null;
          }
        };
        new MutationObserver(sample).observe(document.body, {subtree: true, childList: true,
          attributes: true, attributeFilter: ['data-state', 'hidden']});
        sample();
      });
    })();
    """#

    func digest(_ file: URL) -> String {
        guard let data = try? Data(contentsOf: file, options: .mappedIfSafe) else { return "unreadable" }
        return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    func record(_ event: String, _ value: String) {
        let trace = URL.documentsDirectory.appendingPathComponent("trace.jsonl")
        do {
            let row = try JSONEncoder().encode(["test": scenario, "event": event, "value": value])
            var data = (try? Data(contentsOf: trace)) ?? Data()
            data.append(row)
            data.append(10)
            try data.write(to: trace, options: .atomic)
        } catch {
            fatalError("Failed to write the test trace: \(error)")
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let pair = message.body as? [String], pair.count == 2 else { return }
        record(pair[0], pair[1])
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor ([URL]?) -> Void) {
        let names: [String]
        switch scenario {
        case "cd": names = ["twine.cue", "twine.bin"]
        case "dvd": names = ["bench-dvd.iso"]
        case "queue": names = ["twine.cue", "twine.bin", "copy.cue", "copy.bin", "ax101.cue"]
        default: completionHandler(nil); return
        }
        completionHandler(names.map { directory.appendingPathComponent($0) })
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        switch action.request.url?.scheme {
        case "blob": decisionHandler(.download)
        case "file", "about": decisionHandler(.allow)
        default:
            record("error", "Unexpected navigation")
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping @MainActor (URL?) -> Void) {
        completionHandler(destination)
    }

    func downloadDidFinish(_ download: WKDownload) {
        record("download", digest(destination))
        captured()
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        record("error", error.localizedDescription)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        record("error", "WebKit content process terminated")
    }
}
