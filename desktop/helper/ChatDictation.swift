// Chat Dictation: the macOS half of Dictate anywhere (desktop/lib/dictate-anywhere.mjs is the other).
// Electron can't watch a modifier key on its own, read another app's selection or post ⌘V, so this
// small helper does, and talks to Chat's main process in JSON lines over stdin/stdout:
//
//   out (events)   {"event":"ready","trusted":bool,"responsible":bool}   once, at start
//                  {"event":"trust","trusted":bool}                      when Accessibility changes
//                  {"event":"down","mode":"dictate"|"ask","app":{pid,name,bundleId}}
//                  {"event":"mode","mode":"ask"}                         Shift joined the hold
//                  {"event":"up","mode":…,"ms":1234}                     a hold to keep
//                  {"event":"cancel","reason":"short"|"chord"}           a hold to throw away
//   in (requests)  {"id":1,"cmd":"status"|"prompt"|"frontmost"|"selection"|"paste", …}
//   out (answers)  {"id":1,"ok":true, …} or {"id":1,"ok":false,"error":"…"}
//
// The key: Right Option, watched by a listen-only CGEventTap (it never swallows a key). A hold
// starts on key-down, so recording can start at once; a hold shorter than 300 ms, or one that a key,
// a click or another modifier joins (⌥-click, ⌥⌘…), is cancelled. Shift held at any point makes it
// "ask". The rules are `Hold` below; `--self-test` runs them.
//
// Accessibility: macOS gives this helper its own entry ("Chat Dictation"), not Chat's: at start it
// re-execs itself with responsibility disclaimed (the private but long-stable
// responsibility_spawnattrs_setdisclaim, as Chromium, Qt and LLDB use), so TCC judges this binary
// and not the app that launched it. Its signature, and with it the grant, then changes only when
// this file does; rebuilding or reinstalling Chat doesn't touch it.
import AppKit
import ApplicationServices
import Carbon.HIToolbox

// MARK: - The hold (pure: no clock, no events; fed by the tap and by --self-test)

enum Mode: String { case dictate, ask }

enum KeyInput: Equatable {
  /// A modifier changed: whether Right Option, either Shift, and any other modifier are down now.
  case flags(trigger: Bool, shift: Bool, others: Bool)
  case key
  case click
}

enum HoldEvent: Equatable {
  case down(Mode)
  case mode(Mode)
  case up(Mode, ms: Int)
  case cancel(String)
}

struct Hold {
  /// Shorter holds are taps, not dictation (Hex's MINIMUM_HOLD_DURATION).
  static let minimum = 0.3
  private var pressedAt: Double?
  private var mode = Mode.dictate
  /// The hold was thrown away (or was never ours); nothing more until Right Option comes up.
  private var dead = false
  private var trigger = false

  var holding: Bool { pressedAt != nil }

  mutating func feed(_ input: KeyInput, at t: Double) -> [HoldEvent] {
    switch input {
    case let .flags(down, shift, others):
      let wasDown = trigger
      trigger = down
      if let start = pressedAt {
        if !down {
          pressedAt = nil
          if dead { return [] }
          if t - start < Hold.minimum { return [.cancel("short")] }
          return [.up(mode, ms: Int(((t - start) * 1000).rounded()))]
        }
        if dead { return [] }
        if others {
          dead = true
          return [.cancel("chord")]
        }
        if shift && mode == .dictate {
          mode = .ask
          return [.mode(.ask)]
        }
        return []
      }
      guard down && !wasDown else { return [] }
      pressedAt = t
      // ⌘⌥, ⌃⌥ and the like belong to other apps: watch the release, say nothing.
      dead = others
      if dead { return [] }
      mode = shift ? .ask : .dictate
      return [.down(mode)]
    case .key, .click:
      guard pressedAt != nil, !dead else { return [] }
      dead = true
      return [.cancel("chord")]
    }
  }
}

// MARK: - Output

let outLock = NSLock()

func emit(_ object: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: object) else { return }
  outLock.lock()
  defer { outLock.unlock() }
  FileHandle.standardOutput.write(data + Data([0x0A]))
}

func eventJSON(_ e: HoldEvent) -> [String: Any] {
  switch e {
  case let .down(mode): return ["event": "down", "mode": mode.rawValue, "app": frontmostApp() ?? NSNull()]
  case let .mode(mode): return ["event": "mode", "mode": mode.rawValue]
  case let .up(mode, ms): return ["event": "up", "mode": mode.rawValue, "ms": ms]
  case let .cancel(reason): return ["event": "cancel", "reason": reason]
  }
}

// MARK: - Responsibility (who macOS asks Accessibility about)

let RTLD_DEFAULT_HANDLE = UnsafeMutableRawPointer(bitPattern: -2)
typealias DisclaimFn = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32
typealias ResponsibleFn = @convention(c) (pid_t) -> pid_t
let DISCLAIMED_ENV = "CHAT_DICTATION_DISCLAIMED"

/// Whether macOS holds this process responsible for itself (nil when it can't be told).
func responsibleForSelf() -> Bool? {
  guard let sym = dlsym(RTLD_DEFAULT_HANDLE, "responsibility_get_pid_responsible_for_pid") else { return nil }
  let fn = unsafeBitCast(sym, to: ResponsibleFn.self)
  return fn(getpid()) == getpid()
}

/// Replaces this process with itself, responsibility disclaimed (same pid, same stdin/stdout).
/// Returns only if that couldn't be done; the helper then runs under the launching app's grant.
func reexecDisclaimed() {
  guard getenv(DISCLAIMED_ENV) == nil, let sym = dlsym(RTLD_DEFAULT_HANDLE, "responsibility_spawnattrs_setdisclaim") else { return }
  let disclaim = unsafeBitCast(sym, to: DisclaimFn.self)
  var attr: posix_spawnattr_t?
  guard posix_spawnattr_init(&attr) == 0 else { return }
  defer { posix_spawnattr_destroy(&attr) }
  guard disclaim(&attr, 1) == 0, posix_spawnattr_setflags(&attr, Int16(POSIX_SPAWN_SETEXEC)) == 0 else { return }
  let path = Bundle.main.executablePath ?? CommandLine.arguments[0]
  setenv(DISCLAIMED_ENV, "1", 1)
  let argv: [UnsafeMutablePointer<CChar>?] = CommandLine.arguments.map { strdup($0) } + [nil]
  var env: [UnsafeMutablePointer<CChar>?] = []
  var p = environ
  while let s = p.pointee {
    env.append(strdup(s))
    p += 1
  }
  env.append(nil)
  var pid: pid_t = 0
  let rc = posix_spawn(&pid, path, nil, &attr, argv, env)
  // Only reached on failure.
  unsetenv(DISCLAIMED_ENV)
  FileHandle.standardError.write("chat-dictation: couldn't disclaim responsibility (\(rc)); running as is\n".data(using: .utf8)!)
}

// MARK: - The app in front, its selection, and pasting

func frontmostApp() -> [String: Any]? {
  guard let app = NSWorkspace.shared.frontmostApplication else { return nil }
  return ["pid": Int(app.processIdentifier), "name": app.localizedName ?? "", "bundleId": app.bundleIdentifier ?? ""]
}

func trusted(prompt: Bool = false) -> Bool {
  let key = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
  return AXIsProcessTrustedWithOptions([key: prompt] as CFDictionary)
}

let SELECTION_MAX = 20_000

/// The selected text in the focused element of app `pid`, or nil (none, or the app doesn't say).
func selectedText(pid: pid_t) -> String? {
  let app = AXUIElementCreateApplication(pid)
  AXUIElementSetMessagingTimeout(app, 0.6)
  // Chromium and Electron apps build their accessibility tree only when asked.
  AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
  var focused: CFTypeRef?
  guard AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &focused) == .success,
        let element = focused, CFGetTypeID(element) == AXUIElementGetTypeID() else { return nil }
  var value: CFTypeRef?
  guard AXUIElementCopyAttributeValue(element as! AXUIElement, kAXSelectedTextAttribute as CFString, &value) == .success,
        let text = value as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
  return String(text.prefix(SELECTION_MAX))
}

/// Marks our own synthetic keys, so the tap never takes them for the person's.
let MARKER: Int64 = 0x43_48_41_54 // "CHAT"

/// The key that types "v" with ⌘ held in the current layout (Dvorak and others move it), else ANSI V.
func pasteKeyCode() -> CGKeyCode {
  guard let source = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue(),
        let raw = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) else { return CGKeyCode(kVK_ANSI_V) }
  let data = Unmanaged<CFData>.fromOpaque(raw).takeUnretainedValue()
  guard let bytes = CFDataGetBytePtr(data) else { return CGKeyCode(kVK_ANSI_V) }
  let layout = UnsafeRawPointer(bytes).assumingMemoryBound(to: UCKeyboardLayout.self)
  let commandState = UInt32((cmdKey >> 8) & 0xFF)
  for code in 0..<128 {
    var dead: UInt32 = 0
    var length = 0
    var chars = [UniChar](repeating: 0, count: 4)
    let status = UCKeyTranslate(layout, UInt16(code), UInt16(kUCKeyActionDown), commandState, UInt32(LMGetKbdType()),
                                OptionBits(kUCKeyTranslateNoDeadKeysBit), &dead, 4, &length, &chars)
    if status == noErr && length == 1 && chars[0] == 0x76 { return CGKeyCode(code) }
  }
  return CGKeyCode(kVK_ANSI_V)
}

func postCommandV() {
  let source = CGEventSource(stateID: .privateState)
  source?.userData = MARKER
  let key = pasteKeyCode()
  guard let down = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: true),
        let up = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: false) else { return }
  down.flags = .maskCommand
  up.flags = .maskCommand
  down.post(tap: .cghidEventTap)
  usleep(3000)
  up.post(tap: .cghidEventTap)
}

/// How long the person's clipboard stays replaced by the words (Hex: 500 ms).
let RESTORE_AFTER = 0.5

/// Puts `text` on the clipboard and posts ⌘V, then puts the person's clipboard back unless
/// something else changed it first. When the app in front is no longer `pid`, it doesn't paste
/// and leaves the words on the clipboard instead, so they aren't lost.
func paste(_ text: String, pid: pid_t?) -> [String: Any] {
  // Testing: say what would happen, touch nothing.
  if getenv("CHAT_DICTATION_DRY_PASTE") != nil {
    let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
    return pid == nil || front == pid ? ["pasted": true, "dry": true] : ["pasted": false, "reason": "app-changed", "dry": true]
  }
  let board = NSPasteboard.general
  if let pid, let front = NSWorkspace.shared.frontmostApplication, front.processIdentifier != pid {
    board.clearContents()
    board.setString(text, forType: .string)
    return ["pasted": false, "reason": "app-changed", "copied": true]
  }
  if !trusted() {
    board.clearContents()
    board.setString(text, forType: .string)
    return ["pasted": false, "reason": "untrusted", "copied": true]
  }
  let saved: [NSPasteboardItem] = (board.pasteboardItems ?? []).map { item in
    let copy = NSPasteboardItem()
    for type in item.types {
      if let data = item.data(forType: type) { copy.setData(data, forType: type) }
    }
    return copy
  }
  board.clearContents()
  let item = NSPasteboardItem()
  item.setString(text, forType: .string)
  // nspasteboard.org: clipboard managers leave transient items out of their history.
  item.setData(Data(), forType: NSPasteboard.PasteboardType("org.nspasteboard.TransientType"))
  item.setData(Data(), forType: NSPasteboard.PasteboardType("org.nspasteboard.AutoGeneratedType"))
  board.writeObjects([item])
  let ours = board.changeCount
  postCommandV()
  DispatchQueue.main.asyncAfter(deadline: .now() + RESTORE_AFTER) {
    guard board.changeCount == ours else { return }
    board.clearContents()
    if !saved.isEmpty { board.writeObjects(saved) }
  }
  return ["pasted": true]
}

// MARK: - The tap

var hold = Hold()
let debug = getenv("CHAT_DICTATION_DEBUG_TAP") != nil
var tap: CFMachPort?

func input(type: CGEventType, event: CGEvent) -> KeyInput? {
  switch type {
  case .flagsChanged:
    let raw = event.flags.rawValue
    let others = event.flags.contains(.maskCommand) || event.flags.contains(.maskControl)
      || event.flags.contains(.maskSecondaryFn) || raw & UInt64(NX_DEVICELALTKEYMASK) != 0
    return .flags(trigger: raw & UInt64(NX_DEVICERALTKEYMASK) != 0, shift: event.flags.contains(.maskShift), others: others)
  case .keyDown: return .key
  case .leftMouseDown, .rightMouseDown, .otherMouseDown: return .click
  default: return nil
  }
}

/// `at`: seconds since boot; the event's own timestamp, so a late callback doesn't shorten a hold.
func feed(_ input: KeyInput, at t: Double = ProcessInfo.processInfo.systemUptime) {
  for e in hold.feed(input, at: t) { emit(eventJSON(e)) }
}

/// The modifiers as they are now: after the tap was off a while, a release may have been missed.
func resync() {
  let flags = CGEventSource.flagsState(.combinedSessionState)
  let raw = flags.rawValue
  feed(.flags(trigger: raw & UInt64(NX_DEVICERALTKEYMASK) != 0, shift: flags.contains(.maskShift),
              others: flags.contains(.maskCommand) || flags.contains(.maskControl) || raw & UInt64(NX_DEVICELALTKEYMASK) != 0))
}

func startTap() -> Bool {
  if tap != nil { return true }
  let types: [CGEventType] = [.flagsChanged, .keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown]
  let mask = types.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << $1.rawValue) }
  let callback: CGEventTapCallBack = { _, type, event, _ in
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
      if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
      resync()
      return Unmanaged.passUnretained(event)
    }
    if event.getIntegerValueField(.eventSourceUserData) != MARKER, let i = input(type: type, event: event) {
      if debug { FileHandle.standardError.write("tap \(type.rawValue) flags=\(String(event.flags.rawValue, radix: 16)) ts=\(event.timestamp) up=\(ProcessInfo.processInfo.systemUptime) \(i)\n".data(using: .utf8)!) }
      // CGEventTimestamp is nanoseconds since boot, the clock systemUptime reads.
      feed(i, at: event.timestamp > 0 ? Double(event.timestamp) / 1e9 : ProcessInfo.processInfo.systemUptime)
    }
    return Unmanaged.passUnretained(event)
  }
  guard let port = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly,
                                     eventsOfInterest: mask, callback: callback, userInfo: nil) else { return false }
  let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, port, 0)
  CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
  CGEvent.tapEnable(tap: port, enable: true)
  tap = port
  return true
}

// MARK: - Requests

func answer(_ id: Any?, _ body: [String: Any]) {
  var out = body
  out["id"] = id ?? NSNull()
  if out["ok"] == nil { out["ok"] = true }
  emit(out)
}

func handle(_ line: String) {
  guard let data = line.data(using: .utf8),
        let req = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
        let cmd = req["cmd"] as? String else { return }
  let id = req["id"]
  let pid = (req["pid"] as? NSNumber).map { pid_t(truncating: $0) }
  switch cmd {
  case "status":
    answer(id, ["trusted": trusted(), "listening": tap != nil])
  case "prompt":
    answer(id, ["trusted": trusted(prompt: true)])
  case "frontmost":
    answer(id, ["app": frontmostApp() ?? NSNull()])
  case "selection":
    guard let pid else { return answer(id, ["ok": false, "error": "pid"]) }
    // Accessibility calls can wait on a busy app; off the main thread, so the tap keeps up.
    DispatchQueue.global(qos: .userInitiated).async {
      answer(id, ["text": trusted() ? (selectedText(pid: pid) ?? NSNull()) : NSNull()])
    }
  case "paste":
    guard let text = req["text"] as? String, !text.isEmpty else { return answer(id, ["ok": false, "error": "text"]) }
    answer(id, paste(text, pid: pid))
  default:
    answer(id, ["ok": false, "error": "unknown command"])
  }
}

// MARK: - Self-test of the hold's rules

func selfTest() -> Int32 {
  typealias Step = (Double, KeyInput)
  let opt = { (down: Bool) in KeyInput.flags(trigger: down, shift: false, others: false) }
  let optShift = { (down: Bool) in KeyInput.flags(trigger: down, shift: true, others: false) }
  let cases: [(String, [Step], [HoldEvent])] = [
    ("hold and let go", [(0, opt(true)), (1.2, opt(false))], [.down(.dictate), .up(.dictate, ms: 1200)]),
    ("a tap is ignored", [(0, opt(true)), (0.12, opt(false))], [.down(.dictate), .cancel("short")]),
    ("exactly 300 ms counts", [(0, opt(true)), (0.3, opt(false))], [.down(.dictate), .up(.dictate, ms: 300)]),
    ("a key during the hold", [(0, opt(true)), (0.5, .key), (0.9, opt(false))], [.down(.dictate), .cancel("chord")]),
    ("a click during the hold", [(0, opt(true)), (0.1, .click), (0.2, opt(false))], [.down(.dictate), .cancel("chord")]),
    ("⌘ joins: a chord", [(0, opt(true)), (0.2, .flags(trigger: true, shift: false, others: true)), (0.6, opt(false))],
     [.down(.dictate), .cancel("chord")]),
    ("⌘ held first: not ours", [(0, .flags(trigger: true, shift: false, others: true)), (1, opt(false))], []),
    ("Shift first: ask", [(0, .flags(trigger: false, shift: true, others: false)), (0.1, optShift(true)), (2, optShift(false))],
     [.down(.ask), .up(.ask, ms: 1900)]),
    ("Shift joins: ask", [(0, opt(true)), (0.4, optShift(true)), (0.8, opt(true)), (1.5, opt(false))],
     [.down(.dictate), .mode(.ask), .up(.ask, ms: 1500)]),
    ("keys after a cancel stay quiet", [(0, opt(true)), (0.4, .key), (0.5, .key), (0.6, .click), (1, opt(false))],
     [.down(.dictate), .cancel("chord")]),
    ("keys while idle do nothing", [(0, .key), (0.1, .click), (0.2, .flags(trigger: false, shift: true, others: false))], []),
    ("a repeat flags event mid-hold", [(0, opt(true)), (0.5, opt(true)), (1, opt(false))], [.down(.dictate), .up(.dictate, ms: 1000)]),
    ("two holds in a row", [(0, opt(true)), (0.5, opt(false)), (1, optShift(true)), (1.6, opt(false))],
     [.down(.dictate), .up(.dictate, ms: 500), .down(.ask), .up(.ask, ms: 600)]),
  ]
  var failed = 0
  for (name, steps, expected) in cases {
    var h = Hold()
    let got = steps.flatMap { h.feed($0.1, at: $0.0) }
    if got != expected {
      failed += 1
      print("FAIL \(name): expected \(expected), got \(got)")
    } else {
      print("ok   \(name)")
    }
  }
  print(failed == 0 ? "all \(cases.count) passed" : "\(failed) of \(cases.count) failed")
  return failed == 0 ? 0 : 1
}

// MARK: - Start

let args = CommandLine.arguments
if args.contains("--self-test") { exit(selfTest()) }
if !args.contains("--no-disclaim") { reexecDisclaimed() }
if args.contains("--probe") {
  // One line about this process, then exit: what the build script and the tests check.
  emit(["event": "probe", "trusted": trusted(), "responsible": responsibleForSelf() ?? NSNull(),
        "pasteKey": Int(pasteKeyCode()), "app": frontmostApp() ?? NSNull()])
  exit(0)
}

signal(SIGPIPE, SIG_IGN)
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)

var lastTrusted = trusted()
if lastTrusted { _ = startTap() }
emit(["event": "ready", "trusted": lastTrusted, "listening": tap != nil, "responsible": responsibleForSelf() ?? NSNull()])

// Accessibility can be granted or taken away at any time in System Settings.
Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { _ in
  let now = trusted()
  if now && tap == nil { _ = startTap() }
  if now != lastTrusted {
    lastTrusted = now
    emit(["event": "trust", "trusted": now, "listening": tap != nil])
  }
}

// Requests come one JSON object per line; the pipe closing means Chat is gone.
Thread.detachNewThread {
  while let line = readLine(strippingNewline: true) {
    DispatchQueue.main.async { handle(line) }
  }
  exit(0)
}

app.run()
