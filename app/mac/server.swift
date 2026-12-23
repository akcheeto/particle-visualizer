// The Mac half of the visualizer's local server. It answers the same requests
// as capture.c does on Windows, where they are listed, and these two:
//
//   GET /visual?path=P    what was saved about a song the last time it was
//   GET /visual?song=NAME read, for one anywhere or one in the Crate. A song
//                         with nothing saved gets a 404. Either way Song-Hash
//                         says what the song is.
//   POST /visual?hash=H   what the page has just read from a song, to save
//
// Everything it keeps is in ~/Library/Application Support/Particle Vis.
// It only listens on this Mac and refuses requests that other websites could forge.
import Cocoa

private(set) var port = 47123
let home = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Particle Vis").path
let crate = home + "/Crate"
private let files = FileManager.default

/// The request's own connection.
final class Client {
  let socket: Int32
  init(_ socket: Int32) { self.socket = socket }

  func send(_ data: UnsafeRawBufferPointer) -> Bool {
    var at = 0
    while at < data.count {
      let n = Darwin.send(socket, data.baseAddress! + at, data.count - at, 0)
      if n <= 0 { return false }
      at += n
    }
    return true
  }
  @discardableResult func send(_ data: Data) -> Bool { data.isEmpty || data.withUnsafeBytes(send) }

  @discardableResult func head(_ status: String, _ type: String, _ size: Int?, _ more: String = "") -> Bool {
    send(Data(("HTTP/1.1 \(status)\r\nContent-Type: \(type)\r\n" + (size.map { "Content-Length: \($0)\r\n" } ?? "") + more
      + "Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n").utf8))
  }
  func reply(_ status: String, _ type: String, _ body: Data, _ more: String = "") { if head(status, type, body.count, more) { send(body) } }
  func json(_ body: Any) { reply("200 OK", "application/json; charset=utf-8", (try? JSONSerialization.data(withJSONObject: body)) ?? Data("null".utf8)) }
  func say(_ status: String, _ text: String, _ more: String = "") { reply(status, "text/plain; charset=utf-8", Data(text.utf8), more) }
  func missing(_ text: String = "Not found") { say("404 Not Found", text) }
  func fail(_ text: String) { say("500 Internal Server Error", text) }

  func file(_ path: String) {
    let from = open(path, O_RDONLY)
    guard from >= 0 else { return fail("This song is no longer there.") }
    defer { close(from) }
    guard head("200 OK", "application/octet-stream", Int(lseek(from, 0, SEEK_END))) else { return }
    lseek(from, 0, SEEK_SET)
    var block = [UInt8](repeating: 0, count: 1 << 18)
    while true {
      let n = read(from, &block, block.count)
      if n <= 0 || !block.withUnsafeBytes({ send(UnsafeRawBufferPointer(rebasing: $0[..<n])) }) { return }
    }
  }

  /// The page never sends more than its request, so readable means closed.
  var hungUp: Bool {
    var byte: UInt8 = 0
    let n = recv(socket, &byte, 1, MSG_PEEK | MSG_DONTWAIT)
    return n == 0 || (n < 0 && errno != EAGAIN && errno != EWOULDBLOCK)
  }
}

func startServer() -> Bool {
  try? files.createDirectory(atPath: crate, withIntermediateDirectories: true)
  for candidate in 47123..<47143 {
    let server = socket(AF_INET, SOCK_STREAM, 0)
    var at = sockaddr_in(), yes: Int32 = 1
    at.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    at.sin_family = sa_family_t(AF_INET)
    at.sin_port = in_port_t(candidate).bigEndian
    at.sin_addr.s_addr = inet_addr("127.0.0.1")
    setsockopt(server, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
    let bound = withUnsafePointer(to: &at) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(server, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
    }
    guard bound == 0, listen(server, 16) == 0 else { close(server); continue }
    port = candidate
    Thread.detachNewThread {
      while true {
        let s = accept(server, nil, nil)
        if s < 0 { usleep(50000); continue }
        // A thread each: a few of them stay open for as long as the window does.
        Thread.detachNewThread { autoreleasepool { serve(Client(s)) }; shutdown(s, SHUT_WR); close(s) }
      }
    }
    return true
  }
  return false
}

private func serve(_ client: Client) {
  var patience = timeval(tv_sec: 5, tv_usec: 0)
  setsockopt(client.socket, SOL_SOCKET, SO_RCVTIMEO, &patience, socklen_t(MemoryLayout<timeval>.size))
  var request = Data(), block = [UInt8](repeating: 0, count: 1 << 16)
  let end = Data("\r\n\r\n".utf8)
  func more() -> Bool {
    let n = recv(client.socket, &block, block.count, 0)
    if n > 0 { request.append(contentsOf: block[..<n]) }
    return n > 0
  }
  while request.range(of: end) == nil { if request.count > 16384 || !more() { return } }
  let split = request.range(of: end)!
  let lines = String(decoding: request[..<split.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
  let first = lines[0].split(separator: " ")
  guard first.count == 3 else { return }
  var headers: [String: String] = [:]
  for line in lines.dropFirst() {
    guard let colon = line.firstIndex(of: ":") else { continue }
    headers[line[..<colon].lowercased()] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
  }
  // The address must be this one, so a website can't point its own name here,
  // and the request must not come from another site's page.
  let from = headers["sec-fetch-site"], posting = first[0] == "POST"
  guard headers["host"] == "127.0.0.1:\(port)", from != "cross-site", from != "same-site", posting ? from == "same-origin" : first[0] == "GET" else {
    return client.say("403 Forbidden", "Forbidden")
  }
  let target = String(first[1]), mark = target.firstIndex(of: "?") ?? target.endIndex
  let path = String(target[..<mark])
  var query: [String: String] = [:]
  for part in target[mark...].dropFirst().split(separator: "&") {
    let pair = part.split(separator: "=", maxSplits: 1)
    if pair.count == 2 { query[String(pair[0])] = pair[1].removingPercentEncoding }
  }
  if !posting { return answer(client, path, query) }

  let want = Int(headers["content-length"] ?? "") ?? 0
  request.removeSubrange(..<split.upperBound)
  if path == "/settings" {
    guard (2...4096).contains(want) else { return client.say("400 Bad Request", "Bad size") }
    while request.count < want { if !more() { return } }   // cut off: keep what was saved before
    guard request.first == UInt8(ascii: "{"), request[request.startIndex + want - 1] == UInt8(ascii: "}") else { return client.say("400 Bad Request", "Not settings") }
    if save(request.prefix(want), to: home + "/Settings.json") { client.say("200 OK", "Saved") } else { client.fail("Not saved") }
  } else if path == "/visual" {
    guard let hash = query["hash"], isHash(hash), (32...16 << 20).contains(want) else { return client.say("400 Bad Request", "Bad request") }
    while request.count < want { if !more() { return } }
    if keepSaved(request.prefix(want), hash) { client.say("200 OK", "Saved") } else { client.fail("Not saved") }
  } else if path.hasPrefix("/crate/") {
    // A song added from the page. It is written beside its final name and then
    // renamed. A song already there by that name is kept as it is.
    guard let name = plainName(path.dropFirst(7)) else { return client.say("400 Bad Request", "Bad name") }
    guard (1...1 << 30).contains(want), request.count <= want else { return client.say("400 Bad Request", "Bad size") }
    let part = crate + "/.\(name).part"
    files.createFile(atPath: part, contents: nil)
    guard let out = FileHandle(forWritingAtPath: part) else { return client.fail("Could not write") }
    var got = request.count
    do {
      try out.write(contentsOf: request)
      while got < want {
        request.removeAll(keepingCapacity: true)
        guard more() else { throw CocoaError(.fileReadUnknown) }
        try out.write(contentsOf: request)
        got += request.count
      }
      try out.close()
    } catch { try? files.removeItem(atPath: part); return client.fail("Not saved") }
    if (try? files.moveItem(atPath: part, toPath: crate + "/" + name)) != nil { client.say("200 OK", "Saved") }
    else { try? files.removeItem(atPath: part); client.say("200 OK", "Already there") }
  } else { client.missing() }
}

private func answer(_ client: Client, _ path: String, _ query: [String: String]) {
  switch path {
  case "/": sendPage(client, resource("page.html"))
  case "/settings":
    if let text = files.contents(atPath: home + "/Settings.json") { client.reply("200 OK", "application/json", text) } else { client.missing("None") }
  case "/versions": client.reply("200 OK", "application/json; charset=utf-8", files.contents(atPath: home + "/Versions/versions.json") ?? Data("[]".utf8))
  case "/sources":
    client.json([
      "apps": offered().map { ["name": $0.name, "file": $0.file, "pid": Int($0.pid), "active": $0.active] as [String: Any] },
      "inputs": inputs().enumerated().map { ["name": $1.name, "input": $0] as [String: Any] },
    ])
  case "/audio":
    if let input = query["input"].flatMap(Int.init) { record(client, .input(input)) }
    else if let pid = query["pid"].flatMap(Int32.init) { record(client, pid == 0 ? .everything : .program(pid)) }
    else { client.missing() }
  case "/playing":
    if let song = nowPlaying(query["pid"].flatMap(Int32.init) ?? 0) { client.json(["title": song.title, "artist": song.artist]) } else { client.json([:] as [String: String]) }
  case "/crate": client.json(crateSongs())
  case "/open-crate":
    NSWorkspace.shared.open(URL(fileURLWithPath: crate, isDirectory: true))
    client.say("200 OK", "ok")
  case "/drives": client.json(drives())
  case "/folder":
    if let folder = folderPath(query["path"]) { client.json(listing(folder)) } else { client.missing("No such folder") }
  case "/tree":
    if let folder = folderPath(query["path"]) { client.json(tree(folder)) } else { client.missing("No such folder") }
  case "/file":
    if let song = musicPath(query["path"]) { client.file(song) } else { client.missing("Not a music file") }
  case "/visual":
    guard let song = query["path"] != nil ? musicPath(query["path"]) : query["song"].flatMap(crateSong), let hash = songHash(song) else { return client.missing() }
    if let saved = savedSong(hash) { client.reply("200 OK", "application/octet-stream", saved, "Song-Hash: \(hash)\r\n") }
    else { client.say("404 Not Found", "Not read yet", "Song-Hash: \(hash)\r\n") }
  case "/alive":
    // The page notices when this closes. The program ends with its window.
    if client.head("200 OK", "application/octet-stream", nil) { while !client.hungUp { usleep(500000) } }
  default:
    if path.hasPrefix("/v/") {
      let id = path.dropFirst(3)
      guard !id.isEmpty, id.count <= 64, id.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }),
            let page = files.contents(atPath: home + "/Versions/\(id).html") else { return client.missing("That build is not saved") }
      sendPage(client, page)
    } else if path.hasPrefix("/song/") {
      if let song = path.dropFirst(6).removingPercentEncoding.flatMap(crateSong) { client.file(song) } else { client.missing() }
    } else if path.hasPrefix("/stem/") {
      let parts = path.dropFirst(6).split(separator: "/", maxSplits: 1)
      guard parts.count == 2, ["drums", "bass", "vocals", "other"].contains(parts[0]), let name = plainName(parts[1]) else { return client.missing() }
      client.file(crate + "/Stems/\((name as NSString).deletingPathExtension)/\(parts[0]).ogg")
    } else { client.missing() }
  }
}

/// A plain song name from a request. It can't step out of its folder.
private func plainName(_ from: Substring) -> String? {
  guard let name = from.removingPercentEncoding, !name.hasPrefix("."), !name.contains("/"), !name.contains("\0"), isSong(name) else { return nil }
  return name
}

func save(_ data: Data, to path: String) -> Bool {
  // Through a second file, so a crash leaves either the old one or the new one, whole.
  (try? data.write(to: URL(fileURLWithPath: path), options: .atomic)) != nil
}

// ---- the page and its versions ------------------------------------------------------

private func resource(_ name: String) -> Data { Bundle.main.resourceURL.flatMap { try? Data(contentsOf: $0.appendingPathComponent(name)) } ?? Data() }

/// Every page goes out with the version switch (versions.js) put in its head.
private func sendPage(_ client: Client, _ page: Data) {
  guard let head = page.range(of: Data("<head>".utf8)) else { return client.fail("The page is missing from this build.") }
  client.reply("200 OK", "text/html; charset=utf-8",
    page[..<head.upperBound] + Data("<script>".utf8) + resource("versions.js") + Data("</script>".utf8) + page[head.upperBound...])
}

/// Each build leaves a copy of its page, for switching between builds in Settings.
func keepThisVersion() {
  let folder = home + "/Versions", list = folder + "/versions.json"
  try? files.createDirectory(atPath: folder, withIntermediateDirectories: true)
  guard let own = try? JSONSerialization.jsonObject(with: resource("version.json")) as? [String: String], let id = own["id"] else { return }
  var all = files.contents(atPath: list).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [[String: String]] } ?? []
  if all.contains(where: { $0["id"] == id }) && files.fileExists(atPath: "\(folder)/\(id).html") { return }
  all.removeAll { $0["id"] == id }
  all.append(own)
  if save(resource("page.html"), to: "\(folder)/\(id).html"), let text = try? JSONSerialization.data(withJSONObject: all) { _ = save(text, to: list) }
}

// ---- sound --------------------------------------------------------------------------------

private func record(_ client: Client, _ source: Source) {
  var recording: Recording?
  do { recording = try Recording(source) }
  catch { return client.fail((error as? SoundError)?.message ?? "macOS would not open this source.") }
  var one: Int32 = 1, small: Int32 = 32768
  setsockopt(client.socket, IPPROTO_TCP, TCP_NODELAY, &one, socklen_t(MemoryLayout<Int32>.size))
  setsockopt(client.socket, SOL_SOCKET, SO_SNDBUF, &small, socklen_t(MemoryLayout<Int32>.size))
  guard client.head("200 OK", "application/octet-stream", nil) else { return }

  // A program that goes quiet may stop sending anything at all. Fill the gap
  // with silence so time on the page keeps moving.
  let now = { Double(DispatchTime.now().uptimeNanoseconds) / 1e9 }
  var last = now(), checked = last
  while true {
    let heard: Data
    if let recording { heard = recording.take(within: 0.02) } else { usleep(20000); heard = Data() }
    if !heard.isEmpty {
      if !client.send(heard) { return }
      last = now()
    } else if now() - last > 0.1 {
      // Stay 80 ms behind, so silence never runs ahead of returning sound.
      let frames = min(4800, Int((now() - last - 0.08) * rate))
      if !client.send(Data(count: frames * 8)) { return }
      last = now() - 0.08
    }
    if now() - checked > 0.5 {
      if client.hungUp { return }
      // A browser starts a new process for a new tab, and headphones get
      // plugged in. Neither should need a click here.
      if recording?.outdated ?? true {
        recording?.close()
        recording = try? Recording(source)
      }
      checked = now()
    }
  }
}
