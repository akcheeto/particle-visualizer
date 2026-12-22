// Songs on this Mac: the Crate, any music folder or USB stick, their tags, and
// what was saved about them when they were first read. Nothing here ever writes
// to a music folder or a stick.
import Foundation

private let files = FileManager.default

func isSong(_ name: String) -> Bool { ["mp3", "flac", "wav", "m4a", "aac", "ogg", "opus"].contains((name as NSString).pathExtension.lowercased()) }
private func isMusic(_ name: String) -> Bool { isSong(name) || ["aif", "aiff"].contains((name as NSString).pathExtension.lowercased()) }

/// A full path from a request that doesn't climb out of itself.
private func fullPath(_ path: String?) -> String? {
  guard let path, path.hasPrefix("/"), !path.contains("\0"), !path.components(separatedBy: "/").contains("..") else { return nil }
  return path.count > 1 && path.hasSuffix("/") ? String(path.dropLast()) : path
}
func folderPath(_ path: String?) -> String? {
  var folder: ObjCBool = false
  guard let path = fullPath(path), files.fileExists(atPath: path, isDirectory: &folder), folder.boolValue else { return nil }
  return path
}
func musicPath(_ path: String?) -> String? { fullPath(path).flatMap { isMusic($0) && files.fileExists(atPath: $0) ? $0 : nil } }

// ---- the crate ------------------------------------------------------------------

/// NAME, or Genres/GENRE/NAME for a song in a genre folder.
func crateSong(_ id: String) -> String? {
  let parts = id.components(separatedBy: "/")
  guard isSong(id), parts.allSatisfy({ !$0.isEmpty && !$0.hasPrefix(".") }), parts.count == 1 || (parts.count == 3 && parts[0] == "Genres") else { return nil }
  let path = crate + "/" + id
  return files.fileExists(atPath: path) ? path : nil
}
func crateSongs() -> [[String: Any]] {
  func songs(_ folder: String, _ genre: String?) -> [[String: Any]] {
    names(folder).filter(isSong).map { name in
      let tags = Tags(folder + "/" + name)
      var song: [String: Any] = ["file": genre.map { "Genres/\($0)/\(name)" } ?? name, "title": tags.title, "artist": tags.artist,
        "bpm": tags.bpm, "key": tags.key, "tagged": tags.genre + " " + tags.grouping, "stems": NSNull()]
      if let genre { song["genre"] = genre }
      // The song file that came with the stems.
      else if let text = files.contents(atPath: "\(crate)/Stems/\((name as NSString).deletingPathExtension)/song.json"),
              let stems = try? JSONSerialization.jsonObject(with: text) { song["stems"] = stems }
      return song
    }
  }
  return songs(crate, nil) + names(crate + "/Genres").flatMap { songs(crate + "/Genres/" + $0, $0) }
}

// ---- a music folder anywhere, such as a DJ USB stick -------------------------------

private func names(_ folder: String) -> [String] { ((try? files.contentsOfDirectory(atPath: folder)) ?? []).filter { !$0.hasPrefix(".") }.sorted() }

/// The Music folder, and every other disk. `start` is where to begin reading when it isn't in "music" on that disk.
func drives() -> [[String: Any]] {
  let music = files.homeDirectoryForCurrentUser.path + "/Music/"
  var found: [[String: Any]] = [["root": music, "start": music, "label": "Music", "removable": false]]
  let keys: [URLResourceKey] = [.volumeLocalizedNameKey, .volumeIsRootFileSystemKey, .volumeIsInternalKey, .volumeIsLocalKey, .volumeIsReadOnlyKey]
  for disk in files.mountedVolumeURLs(includingResourceValuesForKeys: keys, options: .skipHiddenVolumes) ?? [] {
    guard let about = try? disk.resourceValues(forKeys: Set(keys)), about.volumeIsRootFileSystem != true, disk.path.hasPrefix("/Volumes/") else { continue }
    // A disk image that a program came in can't be written to. A stick can.
    found.append(["root": disk.path + "/", "label": about.volumeLocalizedName ?? disk.lastPathComponent,
      "removable": about.volumeIsInternal != true && about.volumeIsLocal != false && about.volumeIsReadOnly != true])
  }
  return found
}

/// One folder's songs and the folders in it, without going deeper.
func listing(_ folder: String) -> [String: Any] {
  var folders: [String] = [], songs: [String] = []
  for name in names(folder) {
    var isFolder: ObjCBool = false
    guard files.fileExists(atPath: folder + "/" + name, isDirectory: &isFolder) else { continue }
    // Serato and rekordbox keep their own files on the stick.
    if isFolder.boolValue { if !name.hasPrefix("_Serato_"), name.uppercased() != "PIONEER", !name.hasSuffix(".musiclibrary") { folders.append(name) } }
    else if isMusic(name) { songs.append(name) }
  }
  var read = [[String: String]](repeating: [:], count: songs.count)
  read.withUnsafeMutableBufferPointer { out in
    let out = UncheckedBuffer(out)
    DispatchQueue.concurrentPerform(iterations: songs.count) { i in
      let tags = Tags(folder + "/" + songs[i])
      out.base[i] = ["name": songs[i], "genre": tags.genre, "grouping": tags.grouping, "title": tags.title, "artist": tags.artist]
    }
  }
  return ["folders": folders, "songs": read]
}
private struct UncheckedBuffer: @unchecked Sendable {
  let base: UnsafeMutableBufferPointer<[String: String]>
  init(_ base: UnsafeMutableBufferPointer<[String: String]>) { self.base = base }
}

/// Every folder under this one, each keyed by where it sits below it.
func tree(_ top: String) -> [String: Any] {
  var out: [String: Any] = [:]
  func walk(_ below: String, _ depth: Int) {
    if depth > 12 || out.count > 5000 { return }
    let found = listing(below.isEmpty ? top : top + "/" + below)
    out[below] = found
    for name in found["folders"] as! [String] { walk(below.isEmpty ? name : below + "/" + name, depth + 1) }
  }
  walk("", 0)
  return out
}

// ---- what was saved about each song ------------------------------------------------

func isHash(_ text: String) -> Bool { text.count == 32 && text.allSatisfy { $0.isASCII && $0.isHexDigit && !$0.isUppercase } }

/// What a song is, whatever its name and tags: a hash of its sound alone.
/// It is 16 bytes of BLAKE2b over the audio inside the file.
func songHash(_ path: String) -> String? {
  guard let file = Reader(path) else { return nil }
  var hash = Blake2b()
  for (from, size) in soundIn(file, (path as NSString).pathExtension.lowercased()) ?? [(0, file.size)] {
    var at = from
    while at < from + size {
      let part = file.read(at, min(1 << 20, from + size - at))
      if part.isEmpty { return nil }
      hash.add(part)
      at += part.count
    }
  }
  return hash.finish(16).map { String(format: "%02x", $0) }.joined()
}

private let songs = home + "/Songs"
private func savedPath(_ hash: String) -> String { "\(songs)/\(hash.prefix(2))/\(hash).pvis" }
func keepSaved(_ data: Data, _ hash: String) -> Bool {
  try? files.createDirectory(atPath: "\(songs)/\(hash.prefix(2))", withIntermediateDirectories: true)
  return save(data, to: savedPath(hash))
}

/// What was saved about a song: here, or else in one of the places listed in
/// "Song libraries.txt", one to a line. Each is a folder, or host:folder on
/// another computer that ssh can reach. What comes from another computer is
/// kept here too, so it only has to travel once.
func savedSong(_ hash: String) -> Data? {
  if let own = files.contents(atPath: savedPath(hash)) { return own }
  let list = (try? String(contentsOfFile: home + "/Song libraries.txt", encoding: .utf8)) ?? "", name = "/\(hash.prefix(2))/\(hash).pvis"
  for place in list.components(separatedBy: .newlines).map({ $0.trimmingCharacters(in: .whitespaces) }) where !place.isEmpty && !place.hasPrefix("#") {
    if place.hasPrefix("/") {
      if let found = files.contents(atPath: place + name) { return found }
    } else if let colon = place.firstIndex(of: ":"), !place.hasPrefix("-"),
              let found = fetch(String(place[..<colon]), place[place.index(after: colon)...] + name) {
      _ = keepSaved(found, hash)
      return found
    }
  }
  return nil
}

private var away: [String: Date] = [:]   // computers that didn't answer, and when to ask again
private let awayLock = NSLock()
private func fetch(_ host: String, _ path: String) -> Data? {
  if awayLock.withLock({ away[host].map { $0 > Date() } ?? false }) { return nil }
  let ssh = Process(), out = Pipe()
  ssh.executableURL = URL(fileURLWithPath: "/usr/bin/ssh")
  ssh.arguments = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=3", host, "cat -- '" + path.replacingOccurrences(of: "'", with: "'\\''") + "'"]
  ssh.standardInput = FileHandle.nullDevice
  ssh.standardOutput = out
  ssh.standardError = FileHandle.nullDevice
  guard (try? ssh.run()) != nil else { return nil }
  let slow = DispatchWorkItem { ssh.terminate() }
  DispatchQueue.global().asyncAfter(deadline: .now() + 8, execute: slow)
  let data = out.fileHandleForReading.readDataToEndOfFile()
  ssh.waitUntilExit()
  slow.cancel()
  if ssh.terminationReason == .uncaughtSignal || ssh.terminationStatus == 255 { awayLock.withLock { away[host] = Date(timeIntervalSinceNow: 60) } }
  return ssh.terminationReason == .exit && ssh.terminationStatus == 0 && data.count > 32 ? data : nil
}
