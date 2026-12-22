// BLAKE2b (RFC 7693) with a 16-byte result and no key.
struct Blake2b {
  private static let start: [UInt64] = [
    0x6a09e667f3bcc908, 0xbb67ae8584caa73b, 0x3c6ef372fe94f82b, 0xa54ff53a5f1d36f1,
    0x510e527fade682d1, 0x9b05688c2b3e6c1f, 0x1f83d9abfb41bd6b, 0x5be0cd19137e2179]
  private static let order: [[Int]] = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
    [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4], [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
    [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13], [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
    [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11], [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
    [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5], [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0]]
  private static let mixes = (0..<12).flatMap { order[$0 % 10] }
  private var state = start, waiting: [UInt8] = [], done: UInt64 = 0
  init() { state[0] ^= 0x01010000 ^ 16 }

  mutating func add(_ bytes: [UInt8]) {
    var from = 0
    if !waiting.isEmpty {
      from = min(128 - waiting.count, bytes.count)
      waiting += bytes[..<from]
      // The last block is mixed differently, so a full one waits until more comes.
      if waiting.count < 128 || from == bytes.count { return }
      waiting.withUnsafeBytes { take($0.baseAddress!, 1) }
      waiting.removeAll(keepingCapacity: true)
    }
    let blocks = max(0, (bytes.count - from - 1) / 128)
    bytes.withUnsafeBytes { if blocks > 0 { take($0.baseAddress! + from, blocks) } }
    waiting += bytes[(from + 128 * blocks)...]
  }
  mutating func finish(_ size: Int) -> [UInt8] {
    done += UInt64(waiting.count)
    waiting += [UInt8](repeating: 0, count: 128 - waiting.count)
    waiting.withUnsafeBytes { mix($0.baseAddress!, true) }
    return (0..<size).map { UInt8(truncatingIfNeeded: state[$0 / 8] >> UInt64(8 * ($0 % 8))) }
  }
  private mutating func take(_ blocks: UnsafeRawPointer, _ count: Int) {
    for i in 0..<count { done += 128; mix(blocks + 128 * i, false) }
  }
  private mutating func mix(_ block: UnsafeRawPointer, _ last: Bool) {
    let count = done
    state.withUnsafeMutableBufferPointer { h in
      withUnsafeTemporaryAllocation(of: UInt64.self, capacity: 32) { room in
        let v = room.baseAddress!, m = v + 16
        for i in 0..<16 { m[i] = UInt64(littleEndian: block.loadUnaligned(fromByteOffset: 8 * i, as: UInt64.self)) }
        for i in 0..<8 { v[i] = h[i]; v[i + 8] = Blake2b.start[i] }
        v[12] ^= count
        if last { v[14] = ~v[14] }
        func stir(_ a: Int, _ b: Int, _ c: Int, _ d: Int, _ x: UInt64, _ y: UInt64) {
          func turn(_ x: UInt64, _ n: UInt64) -> UInt64 { x >> n | x << (64 - n) }
          v[a] = v[a] &+ v[b] &+ x; v[d] = turn(v[d] ^ v[a], 32); v[c] = v[c] &+ v[d]; v[b] = turn(v[b] ^ v[c], 24)
          v[a] = v[a] &+ v[b] &+ y; v[d] = turn(v[d] ^ v[a], 16); v[c] = v[c] &+ v[d]; v[b] = turn(v[b] ^ v[c], 63)
        }
        Blake2b.mixes.withUnsafeBufferPointer { s in
          for r in 0..<12 {
            let k = 16 * r
            stir(0, 4, 8, 12, m[s[k]], m[s[k + 1]]); stir(1, 5, 9, 13, m[s[k + 2]], m[s[k + 3]])
            stir(2, 6, 10, 14, m[s[k + 4]], m[s[k + 5]]); stir(3, 7, 11, 15, m[s[k + 6]], m[s[k + 7]])
            stir(0, 5, 10, 15, m[s[k + 8]], m[s[k + 9]]); stir(1, 6, 11, 12, m[s[k + 10]], m[s[k + 11]])
            stir(2, 7, 8, 13, m[s[k + 12]], m[s[k + 13]]); stir(3, 4, 9, 14, m[s[k + 14]], m[s[k + 15]])
          }
        }
        for i in 0..<8 { h[i] ^= v[i] ^ v[i + 8] }
      }
    }
  }
}
