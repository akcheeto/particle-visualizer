// Records what the Mac is playing: one program, everything but this program,
// or an input. Programs are recorded through Core Audio process taps, which
// need macOS 14.4. Nothing has to be installed, and what you hear stays as it is.
import AVFoundation
import Cocoa
import CoreAudio

let rate = 48000.0
struct SoundError: Error { let message: String }

// ---- Core Audio properties --------------------------------------------------

private func address(_ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> AudioObjectPropertyAddress {
  AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
}
private func value<T>(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ empty: T) -> T? {
  var at = address(selector), size = UInt32(MemoryLayout<T>.size), out = empty
  return withUnsafeMutablePointer(to: &out) { AudioObjectGetPropertyData(object, &at, 0, nil, &size, $0) } == noErr ? out : nil
}
private func text(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector) -> String? {
  var at = address(selector), size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size), out: Unmanaged<CFString>?
  let status = withUnsafeMutablePointer(to: &out) { AudioObjectGetPropertyData(object, &at, 0, nil, &size, $0) }
  return status == noErr ? out?.takeRetainedValue() as String? : nil
}
private func objects(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> [AudioObjectID] {
  var at = address(selector, scope), size: UInt32 = 0
  guard AudioObjectGetPropertyDataSize(object, &at, 0, nil, &size) == noErr, size > 0 else { return [] }
  var out = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
  guard AudioObjectGetPropertyData(object, &at, 0, nil, &size, &out) == noErr else { return [] }
  return Array(out.prefix(Int(size) / MemoryLayout<AudioObjectID>.size))
}
private let system = AudioObjectID(kAudioObjectSystemObject)

// ---- what can be recorded -----------------------------------------------------

/// Browsers and many other programs play their sound from a helper process.
/// macOS knows which program each helper works for.
private let owner: (pid_t) -> pid_t = {
  typealias Ask = @convention(c) (pid_t) -> pid_t
  guard let found = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_get_pid_responsible_for_pid") else { return { $0 } }
  let ask = unsafeBitCast(found, to: Ask.self)
  return { let pid = ask($0); return pid > 0 ? pid : $0 }
}()

struct Program { let pid: pid_t, name: String, file: String; var active: Bool, parts: [AudioObjectID] }

/// Every program that has opened a sound output, with the processes that play for it.
func programs() -> [Program] {
  var found: [pid_t: Program] = [:]
  for object in objects(system, kAudioHardwarePropertyProcessObjectList) {
    guard let process: pid_t = value(object, kAudioProcessPropertyPID, 0), process > 0 else { continue }
    let playing = (value(object, kAudioProcessPropertyIsRunningOutput, UInt32(0)) ?? 0) != 0
    var pid = owner(process)
    // Firefox's helper answers for itself, but carries the browser's own name.
    if NSRunningApplication(processIdentifier: pid)?.activationPolicy != .regular, let file = text(object, kAudioProcessPropertyBundleID), !file.isEmpty,
       let app = NSRunningApplication.runningApplications(withBundleIdentifier: file).first(where: { $0.activationPolicy == .regular }) { pid = app.processIdentifier }
    if found[pid] != nil {
      found[pid]!.parts.append(object)
      found[pid]!.active = found[pid]!.active || playing
      continue
    }
    let app = NSRunningApplication(processIdentifier: pid)
    let file = app?.bundleIdentifier ?? text(object, kAudioProcessPropertyBundleID) ?? ""
    let name = app?.localizedName ?? file
    found[pid] = Program(pid: pid, name: name, file: file.isEmpty ? name : file, active: playing, parts: [object])
  }
  return found.values.sorted { $0.pid < $1.pid }
}
/// Those worth offering: not this program, and no part of macOS that isn't playing anything.
func offered() -> [Program] {
  programs().filter { $0.pid != getpid() && !$0.name.isEmpty
    && ($0.active || NSRunningApplication(processIdentifier: $0.pid)?.activationPolicy == .regular) }
}

struct Input { let device: AudioObjectID, name: String }
func inputs() -> [Input] {
  objects(system, kAudioHardwarePropertyDevices).compactMap { device in
    guard !objects(device, kAudioDevicePropertyStreams, kAudioObjectPropertyScopeInput).isEmpty,
          let name = text(device, kAudioObjectPropertyName), !name.hasPrefix(tapName) else { return nil }
    return Input(device: device, name: name)
  }
}

// ---- recording ------------------------------------------------------------------

private let tapName = "Particle Vis tap"
enum Source { case program(pid_t), everything, input(Int) }

/// Records one source until it is let go of. `take` hands over what has come in, as 48 kHz stereo floats.
final class Recording {
  private var tap = AudioObjectID(kAudioObjectUnknown), device = AudioObjectID(kAudioObjectUnknown), made = false
  private var proc: AudioDeviceIOProcID?
  private let queue = DispatchQueue(label: "sound", qos: .userInteractive), ready = NSCondition()
  private var waiting = Data()
  private var converter: AVAudioConverter?
  private let source: Source, setup: String

  /// What this recording was built on. When it changes, the recording has to be made again.
  private static func setup(_ source: Source) -> String {
    let output = value(system, kAudioHardwarePropertyDefaultOutputDevice, AudioObjectID(0)) ?? 0
    let speed = value(output, kAudioDevicePropertyNominalSampleRate, Float64(0)) ?? 0
    switch source {
    case .program(let pid): return "\(parts(pid)) \(output) \(speed)"
    case .everything: return "\(parts(getpid())) \(output) \(speed)"
    case .input(let index):
      let all = inputs()
      return index < all.count ? "\(all[index].device) \(value(all[index].device, kAudioDevicePropertyNominalSampleRate, Float64(0)) ?? 0)" : ""
    }
  }
  private static func parts(_ pid: pid_t) -> [AudioObjectID] { programs().first { $0.pid == pid }?.parts.sorted() ?? [] }
  var outdated: Bool { Recording.setup(source) != setup }

  init(_ source: Source) throws {
    self.source = source
    setup = Recording.setup(source)
    do {
      if case .input(let index) = source { try openInput(index) } else { try openTap() }
      try start()
    } catch { close(); throw error }
  }
  deinit { close() }

  private func check(_ status: OSStatus, _ step: String) throws {
    if status != noErr { throw SoundError(message: "macOS would not \(step) this source (\(status)).") }
  }

  private func openTap() throws {
    let what: CATapDescription
    if case .program(let pid) = source {
      let parts = Recording.parts(pid)
      if parts.isEmpty { throw SoundError(message: "This program has closed its sound output.") }
      what = CATapDescription(stereoMixdownOfProcesses: parts)
    } else {
      // The songs this window plays belong to this program.
      what = CATapDescription(stereoGlobalTapButExcludeProcesses: Recording.parts(getpid()))
    }
    what.name = tapName
    what.uuid = UUID()
    what.isPrivate = true
    what.muteBehavior = .unmuted
    try check(AudioHardwareCreateProcessTap(what, &tap), "open")
    // A tap is read through a device made for it. That device is private too, so no other program sees it.
    let wrapper: [String: Any] = [
      kAudioAggregateDeviceNameKey: tapName,
      kAudioAggregateDeviceUIDKey: UUID().uuidString,
      kAudioAggregateDeviceIsPrivateKey: true,
      kAudioAggregateDeviceIsStackedKey: false,
      kAudioAggregateDeviceTapAutoStartKey: true,
      kAudioAggregateDeviceTapListKey: [[kAudioSubTapUIDKey: what.uuid.uuidString, kAudioSubTapDriftCompensationKey: true]],
    ]
    try check(AudioHardwareCreateAggregateDevice(wrapper as CFDictionary, &device), "open")
    made = true
  }

  private func openInput(_ index: Int) throws {
    let all = inputs()
    guard index >= 0, index < all.count else { throw SoundError(message: "This input is no longer there.") }
    let answer = DispatchSemaphore(value: 0)
    var allowed = false
    AVCaptureDevice.requestAccess(for: .audio) { allowed = $0; answer.signal() }
    answer.wait()
    if !allowed { throw SoundError(message: "Let Particle Vis use inputs in System Settings, under Privacy & Security, Microphone. Then pick this input again.") }
    device = all[index].device
  }

  private func start() throws {
    let format = tap == kAudioObjectUnknown ? nil : value(tap, kAudioTapPropertyFormat, AudioStreamBasicDescription())
    let speed = format?.mSampleRate ?? value(device, kAudioDevicePropertyNominalSampleRate, Float64(0)) ?? 0
    guard speed > 0 else { throw SoundError(message: "macOS would not start this source.") }
    let stereo = { AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: $0, channels: 2, interleaved: true)! }
    if speed != rate { converter = AVAudioConverter(from: stereo(speed), to: stereo(rate)) }
    let heard = stereo(speed)
    try check(AudioDeviceCreateIOProcIDWithBlock(&proc, device, queue) { [weak self] _, input, _, _, _ in self?.hear(input, heard) }, "start")
    try check(AudioDeviceStart(device, proc), "start")
  }

  /// The first two channels, or the only one twice.
  private func hear(_ input: UnsafePointer<AudioBufferList>, _ format: AVAudioFormat) {
    var channels: [(UnsafePointer<Float>, Int)] = [], frames = Int.max
    for buffer in UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: input)) {
      guard let data = buffer.mData, buffer.mNumberChannels > 0 else { continue }
      let wide = Int(buffer.mNumberChannels), samples = UnsafePointer(data.assumingMemoryBound(to: Float.self))
      frames = min(frames, Int(buffer.mDataByteSize) / 4 / wide)
      for c in 0..<wide where channels.count < 2 { channels.append((samples + c, wide)) }
    }
    guard let (left, a) = channels.first, frames > 0, frames < 1 << 20,
          let block = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)), let out = block.floatChannelData?[0] else { return }
    let (right, b) = channels.last!
    for i in 0..<frames { out[2 * i] = left[i * a]; out[2 * i + 1] = right[i * b] }
    block.frameLength = AVAudioFrameCount(frames)
    guard let converter else { add(block); return }
    let room = AVAudioFrameCount(Double(frames) * rate / format.sampleRate) + 64
    guard let even = AVAudioPCMBuffer(pcmFormat: converter.outputFormat, frameCapacity: room) else { return }
    var given = false
    converter.convert(to: even, error: nil) { _, status in
      status.pointee = given ? .noDataNow : .haveData
      defer { given = true }
      return given ? nil : block
    }
    add(even)
  }
  private func add(_ block: AVAudioPCMBuffer) {
    guard block.frameLength > 0, let samples = block.floatChannelData?[0] else { return }
    ready.lock()
    if waiting.count > 48000 * 8 { waiting.removeAll() }   // the page has stopped reading: drop what is a second old
    waiting.append(UnsafeBufferPointer(start: samples, count: Int(block.frameLength) * 2))
    ready.signal()
    ready.unlock()
  }

  func take(within seconds: Double) -> Data {
    ready.lock()
    defer { ready.unlock() }
    if waiting.isEmpty { ready.wait(until: Date(timeIntervalSinceNow: seconds)) }
    defer { waiting = Data() }
    return waiting
  }

  func close() {
    if let proc { AudioDeviceStop(device, proc); AudioDeviceDestroyIOProcID(device, proc) }
    if made { AudioHardwareDestroyAggregateDevice(device) }
    if tap != kAudioObjectUnknown { AudioHardwareDestroyProcessTap(tap) }
    proc = nil; made = false; tap = AudioObjectID(kAudioObjectUnknown)
  }
}

// ---- the song now playing ---------------------------------------------------------

/// Spotify and Music tell every program on the Mac when their song changes.
private var players: [String: (title: String, artist: String, playing: Bool)] = [:]
private let playersLock = NSLock()
func watchPlayers() {
  for (name, file) in [("com.spotify.client.PlaybackStateChanged", "com.spotify.client"), ("com.apple.Music.playerInfo", "com.apple.Music")] {
    DistributedNotificationCenter.default().addObserver(forName: Notification.Name(name), object: nil, queue: .main) { note in
      let info = note.userInfo ?? [:]
      playersLock.lock()
      players[file] = (info["Name"] as? String ?? "", info["Artist"] as? String ?? "", info["Player State"] as? String == "Playing")
      playersLock.unlock()
    }
  }
}
/// The song a program says it is playing. 0 is any program.
func nowPlaying(_ pid: pid_t) -> (title: String, artist: String)? {
  let file = pid == 0 ? nil : NSRunningApplication(processIdentifier: pid)?.bundleIdentifier ?? "-"
  playersLock.lock()
  defer { playersLock.unlock() }
  let song = file.map { players[$0] } ?? players.values.first { $0.playing }
  return song.flatMap { $0.title.isEmpty ? nil : ($0.title, $0.artist) }
}
