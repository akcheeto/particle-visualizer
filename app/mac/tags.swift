// Reads song files: their tags, and where in them the sound itself is.
import Foundation

final class Reader {
  private let file: Int32
  let size: Int
  init?(_ path: String) {
    file = open(path, O_RDONLY)
    if file < 0 { return nil }
    size = Int(lseek(file, 0, SEEK_END))
  }
  deinit { close(file) }
  func read(_ at: Int, _ count: Int) -> [UInt8] {
    guard at >= 0, count > 0, at < size else { return [] }
    var out = [UInt8](repeating: 0, count: min(count, size - at)), got = 0
    while got < out.count {
      let n = out.withUnsafeMutableBytes { pread(file, $0.baseAddress! + got, $0.count - got, off_t(at + got)) }
      if n <= 0 { break }
      got += n
    }
    return got == out.count ? out : Array(out.prefix(got))
  }
}
private func big(_ b: ArraySlice<UInt8>) -> Int { b.reduce(0) { $0 << 8 | Int($1) } }
private func small(_ b: ArraySlice<UInt8>) -> Int { b.reversed().reduce(0) { $0 << 8 | Int($1) } }
private func sevens(_ b: ArraySlice<UInt8>) -> Int { b.reduce(0) { $0 << 7 | Int($1 & 127) } }
private func name(_ b: ArraySlice<UInt8>) -> String { String(decoding: b, as: Unicode.ASCII.self) }

/// The atoms of an MP4 file between two places: their kind, and where their contents start and end.
private func atoms(_ file: Reader, _ from: Int, _ to: Int) -> [(kind: [UInt8], from: Int, to: Int)] {
  var out: [([UInt8], Int, Int)] = [], at = from
  while at + 8 <= to {
    let head = file.read(at, 16)
    if head.count < 8 { break }
    var size = big(head[0..<4]), start = at + 8
    if size == 1 { if head.count < 16 { break }; size = big(head[8..<16]); start = at + 16 } else if size == 0 { size = to - at }
    if size < start - at { break }
    out.append((Array(head[4..<8]), start, min(to, at + size)))
    at += size
  }
  return out
}
/// The chunks of a WAV or AIFF file.
private func chunks(_ file: Reader) -> [(kind: String, from: Int, to: Int)] {
  let head = file.read(0, 12)
  guard head.count == 12, ["RIFF", "FORM"].contains(name(head[0..<4])) else { return [] }
  let order = head[0] == UInt8(ascii: "F") ? big : small
  var out: [(String, Int, Int)] = [], at = 12
  while at + 8 <= file.size {
    let c = file.read(at, 8), size = order(c[4..<8])
    out.append((name(c[0..<4]), at + 8, min(file.size, at + 8 + size)))
    at += 8 + size + (size & 1)
  }
  return out
}

/// Where the sound is in a file, leaving out its tags. Nil when it can't be told apart.
func soundIn(_ file: Reader, _ kind: String) -> [(Int, Int)]? {
  /// Past any ID3 tags at the front.
  func front() -> Int {
    var at = 0
    while at + 10 <= file.size {
      let head = file.read(at, 10)
      if name(head[0..<3]) != "ID3" { break }
      at += sevens(head[6..<10]) + 10 + (head[5] & 0x10 != 0 ? 10 : 0)
    }
    return min(at, file.size)
  }
  var found: [(Int, Int)] = []
  switch kind {
  case "mp3":
    let from = front()
    var to = file.size
    if to - from >= 128, name(file.read(to - 128, 3)[...]) == "TAG" { to -= 128 }
    if to - from >= 32 {
      let foot = file.read(to - 32, 32)
      if name(foot[0..<8]) == "APETAGEX" {
        let size = small(foot[12..<16]) + (foot[23] & 0x80 != 0 ? 32 : 0)
        if size > 0, size <= to - from { to -= size }
      }
    }
    if to > from { found = [(from, to - from)] }
  case "m4a", "mp4":
    var at = 0
    while at + 8 <= file.size {
      let head = file.read(at, 16), sound = name(head[4..<8]) == "mdat"
      var size = big(head[0..<4]), skip = 8
      if size == 1 { if head.count < 16 { return nil }; size = big(head[8..<16]); skip = 16 } else if size == 0 { size = file.size - at }
      if size < skip { return nil }
      if at + size > file.size {   // cut short: only the sound may be
        if !sound { return nil }
        size = file.size - at
      }
      if sound { found.append((at + skip, size - skip)) }
      at += size
    }
  case "wav", "aif", "aiff":
    let head = file.read(0, 12), wave = kind == "wav"
    guard head.count == 12, name(head[0..<4]) == (wave ? "RIFF" : "FORM"), (wave ? ["WAVE"] : ["AIFF", "AIFC"]).contains(name(head[8..<12])) else { return nil }
    found = chunks(file).filter { $0.kind == (wave ? "data" : "SSND") }.map { ($0.from, $0.to - $0.from) }
  case "flac":
    var at = front()
    if name(file.read(at, 4)[...]) != "fLaC" { return nil }
    at += 4
    while true {
      let head = file.read(at, 4)
      if head.count < 4 { return nil }
      at += 4 + big(head[1..<4])
      if at > file.size { return nil }
      if head[0] & 0x80 != 0 { break }
    }
    if file.size > at { found = [(at, file.size - at)] }
  default: break
  }
  return found.isEmpty ? nil : found
}

/// The tags the visualizer shows and filters by. djgrab writes "#techno# #prog-house#" in the genre.
struct Tags {
  var title = "", artist = "", genre = "", grouping = "", bpm = "", key = ""

  init(_ path: String) {
    guard let file = Reader(path) else { return }
    switch (path as NSString).pathExtension.lowercased() {
    case "mp3", "aac": id3(file, 0, file.size)
    case "wav", "aif", "aiff": if let tag = chunks(file).first(where: { $0.kind.lowercased() == "id3 " }) { id3(file, tag.from, tag.to) }
    case "m4a", "mp4": mp4(file)
    case "flac": flac(file)
    default: break
    }
  }

  private mutating func id3(_ file: Reader, _ from: Int, _ to: Int) {
    let head = file.read(from, 14)
    guard head.count == 14, name(head[0..<3]) == "ID3", head[3] >= 3 else { return }
    let four = head[3] == 4, size = { (b: ArraySlice<UInt8>) in four ? sevens(b) : big(b) }
    let end = min(to, from + 10 + sevens(head[6..<10]))
    var at = from + 10
    if head[5] & 0x40 != 0 { at += four ? sevens(head[10..<14]) : 4 + big(head[10..<14]) }
    while at + 10 <= end {
      let frame = file.read(at, 10)
      if frame.count < 10 || frame[0] == 0 { break }
      let length = size(frame[4..<8]), body = at + 10
      if body + length > end { break }
      // Only what is asked for is read. A cover picture can be megabytes.
      let text = { Tags.text(file.read(body, min(length, 4096))) }
      switch name(frame[0..<4]) {
      case "TIT2": title = text()
      case "TPE1": artist = text()
      case "TCON": genre = text()
      case "TIT1", "GRP1": grouping = text()
      case "TBPM": bpm = text()
      case "TKEY": key = text()
      default: break
      }
      at = body + length
    }
  }
  /// Text of an ID3 frame: the first byte says how it is written.
  private static func text(_ raw: [UInt8]) -> String {
    guard let kind = raw.first else { return "" }
    let bytes = Data(raw.dropFirst())
    let read: String?
    switch kind {
    case 1: read = String(data: bytes, encoding: .utf16)
    case 2: read = String(data: bytes, encoding: .utf16BigEndian)
    case 3: read = String(decoding: bytes, as: UTF8.self)
    default: read = String(data: bytes, encoding: .isoLatin1)
    }
    return clean(read ?? "")
  }
  /// Several values in one field are set apart by a zero.
  private static func clean(_ text: String) -> String { text.split(separator: "\0").joined(separator: " ").trimmingCharacters(in: .whitespaces) }

  private mutating func mp4(_ file: Reader) {
    var from = 0, to = file.size
    for step in ["moov", "udta", "meta", "ilst"] {
      guard let next = atoms(file, from, to).first(where: { $0.kind == Array(step.utf8) }) else { return }
      from = next.from + (step == "meta" ? 4 : 0)
      to = next.to
    }
    for item in atoms(file, from, to) {
      let parts = { atoms(file, item.from, item.to) }
      let data = { () -> [UInt8] in parts().first { $0.kind == Array("data".utf8) }.map { file.read($0.from + 8, min($0.to - $0.from - 8, 4096)) } ?? [] }
      let text = { Tags.clean(String(decoding: data(), as: UTF8.self)) }
      switch item.kind {
      case [0xa9] + Array("nam".utf8): title = text()
      case [0xa9] + Array("ART".utf8): artist = text()
      case [0xa9] + Array("gen".utf8): genre = text()
      case [0xa9] + Array("grp".utf8): grouping = text()
      case Array("tmpo".utf8): bpm = String(big(data()[...]))
      case Array("----".utf8):
        if let label = parts().first(where: { $0.kind == Array("name".utf8) }),
           name(file.read(label.from + 4, 32).prefix(label.to - label.from - 4)).lowercased() == "initialkey" { key = text() }
      default: break
      }
    }
    if bpm == "0" { bpm = "" }
  }

  private mutating func flac(_ file: Reader) {
    guard name(file.read(0, 4)[...]) == "fLaC" else { return }
    var at = 4
    while true {
      let head = file.read(at, 4)
      if head.count < 4 { return }
      let size = big(head[1..<4])
      if head[0] & 0x7f == 4 {
        let block = file.read(at + 4, size)
        var p = 0
        let field = { () -> ArraySlice<UInt8>? in
          guard p + 4 <= block.count else { return nil }
          let n = small(block[p..<p + 4])
          guard p + 4 + n <= block.count else { return nil }
          defer { p += 4 + n }
          return block[p + 4..<p + 4 + n]
        }
        _ = field()   // who wrote it
        p += 4        // how many there are
        while let comment = field() {
          let pair = String(decoding: comment, as: UTF8.self).split(separator: "=", maxSplits: 1).map(String.init)
          guard pair.count == 2 else { continue }
          switch pair[0].uppercased() {
          case "TITLE": title = pair[1]
          case "ARTIST": artist = pair[1]
          case "GENRE": genre += (genre.isEmpty ? "" : " ") + pair[1]
          case "GROUPING": grouping = pair[1]
          case "BPM": bpm = pair[1]
          case "INITIALKEY", "KEY": key = pair[1]
          default: break
          }
        }
        return
      }
      if head[0] & 0x80 != 0 { return }
      at += 4 + size
    }
  }
}
