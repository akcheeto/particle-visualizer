// Particle Vis for the Mac: the window, with the page in it. The page is drawn
// by WebKit, which is part of macOS, so there is nothing to install. The local
// server that gives the page its sound and songs is in server.swift.
import Cocoa
import WebKit

final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
  private var window: NSWindow!
  private var view: WKWebView!
  private var awake: NSObjectProtocol?   // keeps the screen on while it is filled
  private var busy: NSObjectProtocol?    // keeps macOS from slowing the program down
  private var asked: String?             // a song to open, until the page is there to hear of it
  private var ready = false

  func applicationDidFinishLaunching(_ notification: Notification) {
    keepThisVersion()
    watchPlayers()
    guard startServer() else {
      let alert = NSAlert()
      alert.messageText = "Particle Vis could not open a local connection."
      alert.runModal()
      NSApp.terminate(nil)
      return
    }
    buildMenu()
    // Behind other windows, sound still has to be played and listened to.
    busy = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep, reason: "Sound")

    let config = WKWebViewConfiguration()
    config.preferences.inactiveSchedulingPolicy = .none
    config.mediaTypesRequiringUserActionForPlayback = []   // songs start without a click first
    config.userContentController.add(self, name: "fullScreen")
    config.userContentController.add(self, name: "ready")
    view = WKWebView(frame: .zero, configuration: config)
    view.navigationDelegate = self
    view.uiDelegate = self
    view.underPageBackgroundColor = NSColor(red: 4 / 255, green: 5 / 255, blue: 10 / 255, alpha: 1)

    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 800),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    window.title = "Particle Vis"
    window.appearance = NSAppearance(named: .darkAqua)
    window.backgroundColor = view.underPageBackgroundColor
    window.collectionBehavior = [.fullScreenPrimary]
    window.minSize = NSSize(width: 480, height: 300)
    window.isReleasedWhenClosed = false
    window.delegate = self
    window.contentView = view
    window.center()
    window.setFrameAutosaveName("Particle Vis")
    view.load(URLRequest(url: URL(string: "http://127.0.0.1:\(port)/")!))
    if CommandLine.arguments.contains("--behind") {   // for tests: under every other window, without taking the keyboard
      window.orderBack(nil)
    } else {
      window.makeKeyAndOrderFront(nil)
      NSApp.activate(ignoringOtherApps: true)
    }
  }

  // Out of sight at once, but give the page a moment to save its last change.
  func windowShouldClose(_ sender: NSWindow) -> Bool {
    window.orderOut(nil)
    view.load(URLRequest(url: URL(string: "about:blank")!))
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { NSApp.terminate(nil) }
    return false
  }
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
    window.makeKeyAndOrderFront(nil)
    return false
  }

  // A song opened with this program: from Finder, dropped on its icon in the Dock,
  // or with open -a. With --paused, it waits for Play.
  func application(_ application: NSApplication, open urls: [URL]) {
    asked = urls.first { musicPath($0.path) != nil }?.path ?? asked
    openAsked()
  }
  private func openAsked() {
    guard ready, let path = asked else { return }
    asked = nil
    let tags = Tags(path)
    let song: [String: Any] = ["path": path, "title": tags.title, "artist": tags.artist, "paused": CommandLine.arguments.contains("--paused")]
    guard let detail = try? JSONSerialization.data(withJSONObject: song) else { return }
    view.evaluateJavaScript("dispatchEvent(new CustomEvent('macopen', { detail: \(String(decoding: detail, as: UTF8.self)) }))", completionHandler: nil)
  }

  // The page says when it can open songs. It asks for full screen (F, or a double-click), and hears when that changes.
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    if message.name == "ready" { ready = true; openAsked() } else { window.toggleFullScreen(nil) }
  }
  func windowDidEnterFullScreen(_ notification: Notification) {
    awake = ProcessInfo.processInfo.beginActivity(options: [.idleDisplaySleepDisabled, .userInitiated], reason: "Full screen")
    tellPage(true)
  }
  func windowDidExitFullScreen(_ notification: Notification) {
    if let awake { ProcessInfo.processInfo.endActivity(awake) }
    awake = nil
    tellPage(false)
  }
  private func tellPage(_ full: Bool) {
    view.evaluateJavaScript("dispatchEvent(new CustomEvent('macfullscreen', { detail: \(full) }))", completionHandler: nil)
  }

  // "Add files" in the crate.
  func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo,
               completionHandler: @escaping ([URL]?) -> Void) {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
  }
  // The window only ever shows this program's own page.
  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    let url = action.request.url
    decisionHandler(url?.host == "127.0.0.1" || url?.scheme == "about" || url?.scheme == "blob" ? .allow : .cancel)
  }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

  private func buildMenu() {
    let main = NSMenu()
    func add(_ title: String, _ items: [(String, Selector, String)]) -> NSMenu {
      let item = NSMenuItem(), menu = NSMenu(title: title)
      for (name, action, key) in items { menu.addItem(withTitle: name, action: action, keyEquivalent: key) }
      item.submenu = menu
      main.addItem(item)
      return menu
    }
    _ = add("Particle Vis", [
      ("About Particle Vis", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), ""),
      ("Hide Particle Vis", #selector(NSApplication.hide(_:)), "h"),
      ("Quit Particle Vis", #selector(NSApplication.terminate(_:)), "q"),
    ])
    // Undo and redo stay with the page, which steps its sliders with them.
    _ = add("Edit", [
      ("Cut", #selector(NSText.cut(_:)), "x"), ("Copy", #selector(NSText.copy(_:)), "c"),
      ("Paste", #selector(NSText.paste(_:)), "v"), ("Select All", #selector(NSText.selectAll(_:)), "a"),
    ])
    let windows = add("Window", [
      ("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"), ("Close", #selector(NSWindow.performClose(_:)), "w"),
    ])
    let full = windows.addItem(withTitle: "Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
    full.keyEquivalentModifierMask = [.command, .control]
    NSApp.mainMenu = main
  }
}

signal(SIGPIPE, SIG_IGN)   // a page that hangs up is not an error
if CommandLine.arguments.contains("--no-window") {   // for tests: serve only, until stopped
  keepThisVersion()
  guard startServer() else { exit(1) }
  print("http://127.0.0.1:\(port)/")
  fflush(stdout)
  RunLoop.main.run()
} else {
  let app = NSApplication.shared, delegate = App()
  app.delegate = delegate
  app.setActivationPolicy(.regular)
  app.run()
}
