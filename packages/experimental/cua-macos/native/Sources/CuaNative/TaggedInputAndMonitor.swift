// Tagged 3-tier display input, held-input tracking and cleanup, target AX/secure-field inspection,
// and a listen-only CGEventTap person-input monitor ignoring synthetic agent events.
import Foundation
import AppKit
import ApplicationServices
import CoreGraphics
import Darwin
import Dispatch

/// Default 64-bit `kCGEventSourceUserData` tag ("ORSUS_CU") stamped onto synthetic Tier-3 HID events.
let defaultSyntheticEventTag: Int64 = 0x4F52_5355_535F_4355

/// Target metadata returned by `inspectDisplayTarget`.
struct DisplayTargetInspection: Sendable, Equatable {
    let pid: Int32?
    let bundleID: String?
    let appName: String?
    let executablePath: String?
    let role: String?
    let subrole: String?
    let title: String?
    let identifier: String?
    let bounds: WindowBounds?
    let isSecureField: Bool

    var json: JSONValue {
        var appObject: [String: JSONValue] = [:]
        if let pid { appObject["pid"] = .number(Double(pid)) }
        if let bundleID { appObject["bundleId"] = .string(bundleID) }
        if let appName { appObject["name"] = .string(appName) }
        if let executablePath { appObject["executablePath"] = .string(executablePath) }
        return .object([
            "app": .object(appObject),
            "role": role.map(JSONValue.string) ?? .null,
            "subrole": subrole.map(JSONValue.string) ?? .null,
            "title": title.map(JSONValue.string) ?? .null,
            "identifier": identifier.map(JSONValue.string) ?? .null,
            "bounds": bounds?.json ?? .null,
            "isSecureField": .bool(isSecureField),
        ])
    }
}

/// Pure representation of an observed raw input event for deterministic monitor filtering tests.
enum PersonMonitorRawEvent: Sendable, Equatable {
    case mouseMoved(x: Double, y: Double, userData: Int64, timestampMs: Double)
    case mouseButton(button: String, pressed: Bool, x: Double, y: Double, userData: Int64, timestampMs: Double)
    case key(key: String, pressed: Bool, userData: Int64, timestampMs: Double)

    var userData: Int64 {
        switch self {
        case .mouseMoved(_, _, let tag, _): return tag
        case .mouseButton(_, _, _, _, let tag, _): return tag
        case .key(_, _, let tag, _): return tag
        }
    }
}

/// Filtered non-synthetic person input event queued for `pollPersonEvents`.
enum PersonMonitorEvent: Sendable, Equatable {
    case pointerMove(dx: Double, dy: Double, x: Double, y: Double, timestampMs: Double)
    case pointerButton(button: String, pressed: Bool, x: Double, y: Double, timestampMs: Double)
    case key(key: String, pressed: Bool, timestampMs: Double)

    var json: JSONValue {
        switch self {
        case .pointerMove(let dx, let dy, let x, let y, let ts):
            return .object([
                "kind": .string("pointer-move"),
                "dx": .number(dx),
                "dy": .number(dy),
                "x": .number(x),
                "y": .number(y),
                "timestampMs": .number(ts),
            ])
        case .pointerButton(let button, let pressed, let x, let y, let ts):
            return .object([
                "kind": .string("pointer-button"),
                "button": .string(button),
                "pressed": .bool(pressed),
                "x": .number(x),
                "y": .number(y),
                "timestampMs": .number(ts),
            ])
        case .key(let key, let pressed, let ts):
            return .object([
                "kind": .string("key"),
                "key": .string(key),
                "pressed": .bool(pressed),
                "timestampMs": .number(ts),
            ])
        }
    }
}

/// Snapshot of held Tier-3 HID buttons and modifier keys drained by `releaseHeldInputs`.
struct HeldInputSnapshot: Sendable, Equatable {
    let buttons: [String]
    let modifiers: [CGKeyCode]
    let lastPoint: CGPoint
}

/// Thread-safe tracker for depressed Tier-3 HID mouse buttons and modifier keys.
final class HeldInputState: @unchecked Sendable {
    private let lock = NSLock()
    private var buttons: Set<String> = []
    private var modifiers: Set<CGKeyCode> = []
    private var lastPoint: CGPoint = .zero

    func recordButtonDown(_ button: String, at point: CGPoint) {
        lock.withLock {
            buttons.insert(button)
            lastPoint = point
        }
    }

    func recordButtonUp(_ button: String, at point: CGPoint) {
        lock.withLock {
            buttons.remove(button)
            lastPoint = point
        }
    }

    func updatePoint(_ point: CGPoint) {
        lock.withLock { lastPoint = point }
    }

    func recordModifierDown(_ keyCode: CGKeyCode) {
        lock.withLock { _ = modifiers.insert(keyCode) }
    }

    func recordModifierUp(_ keyCode: CGKeyCode) {
        lock.withLock { _ = modifiers.remove(keyCode) }
    }

    func snapshot() -> HeldInputSnapshot {
        lock.withLock {
            HeldInputSnapshot(
                buttons: buttons.sorted(),
                modifiers: modifiers.sorted(),
                lastPoint: lastPoint
            )
        }
    }

    func drain() -> HeldInputSnapshot {
        lock.withLock {
            let result = HeldInputSnapshot(
                buttons: buttons.sorted(),
                modifiers: modifiers.sorted(),
                lastPoint: lastPoint
            )
            buttons.removeAll()
            modifiers.removeAll()
            return result
        }
    }
}

/// Parse a `0x...` hex synthetic event tag into its 64-bit `Int64` bit pattern for `CGEvent.setIntegerValueField`.
func parseSyntheticEventTag(_ raw: String?) throws -> Int64 {
    guard let raw else { return defaultSyntheticEventTag }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard trimmed.hasPrefix("0x") || trimmed.hasPrefix("0X") else {
        throw RequestParameters.invalid("syntheticEventTag must be a 0x-prefixed 64-bit hex string")
    }
    let hex = String(trimmed.dropFirst(2))
    guard !hex.isEmpty, hex.count <= 16, let bits = UInt64(hex, radix: 16) else {
        throw RequestParameters.invalid("syntheticEventTag must be a valid 64-bit hex string")
    }
    return Int64(bitPattern: bits)
}

/// Format an `Int64` event tag as a canonical lowercase `0x...` hex string.
func formatSyntheticEventTag(_ tag: Int64) -> String {
    String(format: "0x%016llx", UInt64(bitPattern: tag))
}

private func personEventTapCallback(
    _ proxy: CGEventTapProxy,
    _ type: CGEventType,
    _ event: CGEvent,
    _ userInfo: UnsafeMutableRawPointer?
) -> Unmanaged<CGEvent>? {
    guard let userInfo else { return Unmanaged.passUnretained(event) }
    let monitor = Unmanaged<PersonInputMonitor>.fromOpaque(userInfo).takeUnretainedValue()
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        monitor.reenableTap()
        return Unmanaged.passUnretained(event)
    }
    monitor.handleCGEvent(type: type, event: event)
    return Unmanaged.passUnretained(event)
}

/// Listen-only `CGEventTap` monitor that ignores synthetic agent events carrying `syntheticEventTag`
/// and queues genuine non-synthetic person pointer and keyboard events for low-latency polling.
final class PersonInputMonitor: @unchecked Sendable {
    private let lock = NSLock()
    private var syntheticTag: Int64 = defaultSyntheticEventTag
    private var maxQueuedEvents: Int = 512
    private var queue: [PersonMonitorEvent] = []
    private var droppedCount: Int = 0
    private var previousPointer: CGPoint?
    private var running: Bool = false
    private var tapPort: CFMachPort?
    private var runLoopSource: CFRunLoopSource?
    private var runLoop: CFRunLoop?
    private var thread: Thread?

    deinit {
        stop()
    }

    /// Pure classifier filtering out any event whose `userData` matches `syntheticTag`.
    static func classifyEvent(
        _ raw: PersonMonitorRawEvent,
        syntheticTag: Int64,
        previousPointer: inout CGPoint?
    ) -> PersonMonitorEvent? {
        guard raw.userData != syntheticTag else { return nil }
        switch raw {
        case .mouseMoved(let x, let y, _, let ts):
            let current = CGPoint(x: x, y: y)
            let dx = previousPointer.map { x - Double($0.x) } ?? 0
            let dy = previousPointer.map { y - Double($0.y) } ?? 0
            previousPointer = current
            return .pointerMove(dx: dx, dy: dy, x: x, y: y, timestampMs: ts)
        case .mouseButton(let button, let pressed, let x, let y, _, let ts):
            previousPointer = CGPoint(x: x, y: y)
            return .pointerButton(button: button, pressed: pressed, x: x, y: y, timestampMs: ts)
        case .key(let key, let pressed, _, let ts):
            return .key(key: key, pressed: pressed, timestampMs: ts)
        }
    }

    /// Update the configured synthetic tag and ring-buffer bound (also used by deterministic unit tests).
    func configure(syntheticTag: Int64, maxQueuedEvents: Int = 512) {
        lock.withLock {
            self.syntheticTag = syntheticTag
            self.maxQueuedEvents = max(1, maxQueuedEvents)
        }
    }

    /// Enqueue a raw event if its `userData` does not match the active `syntheticTag`.
    @discardableResult
    func ingest(_ raw: PersonMonitorRawEvent) -> Bool {
        lock.withLock {
            guard let classified = Self.classifyEvent(raw, syntheticTag: syntheticTag, previousPointer: &previousPointer) else {
                return false
            }
            if queue.count >= maxQueuedEvents {
                queue.removeFirst()
                droppedCount += 1
            }
            queue.append(classified)
            return true
        }
    }

    /// Start the live listen-only `CGEventTap` on a dedicated `CFRunLoop` thread.
    func start(syntheticTag: Int64, maxQueuedEvents: Int = 512) throws -> (started: Bool, alreadyRunning: Bool) {
        let alreadyActive: Bool = lock.withLock {
            self.syntheticTag = syntheticTag
            self.maxQueuedEvents = max(1, maxQueuedEvents)
            return running
        }
        if alreadyActive { return (true, true) }

        let startupSemaphore = DispatchSemaphore(value: 0)
        let startupOutcome = StartupOutcomeBox()
        let monitor = self

        let worker = Thread {
            let monitoredTypes: [CGEventType] = [
                .mouseMoved,
                .leftMouseDown, .leftMouseUp,
                .rightMouseDown, .rightMouseUp,
                .otherMouseDown, .otherMouseUp,
                .leftMouseDragged, .rightMouseDragged, .otherMouseDragged,
                .keyDown, .keyUp,
            ]
            var mask: CGEventMask = 0
            for type in monitoredTypes {
                mask |= CGEventMask(1) << CGEventMask(type.rawValue)
            }

            guard let tap = CGEvent.tapCreate(
                tap: .cgSessionEventTap,
                place: .headInsertEventTap,
                options: .listenOnly,
                eventsOfInterest: mask,
                callback: personEventTapCallback,
                userInfo: Unmanaged.passUnretained(monitor).toOpaque()
            ) else {
                startupOutcome.setFailure(NativeFailure(
                    code: "PERMISSION_DENIED",
                    message: "Input Monitoring (CGEventTap) permission is required to monitor person input"
                ))
                startupSemaphore.signal()
                return
            }

            let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
            let loop = CFRunLoopGetCurrent()
            guard let source, let loop else {
                CFMachPortInvalidate(tap)
                startupOutcome.setFailure(NativeFailure(
                    code: "NATIVE_ERROR",
                    message: "Could not create run-loop source for person input event tap"
                ))
                startupSemaphore.signal()
                return
            }

            monitor.lock.withLock {
                monitor.tapPort = tap
                monitor.runLoopSource = source
                monitor.runLoop = loop
                monitor.running = true
                monitor.previousPointer = CGEvent(source: nil)?.location
            }
            CFRunLoopAddSource(loop, source, .commonModes)
            CGEvent.tapEnable(tap: tap, enable: true)
            startupSemaphore.signal()
            CFRunLoopRun()

            CFRunLoopRemoveSource(loop, source, .commonModes)
            CFMachPortInvalidate(tap)
            monitor.lock.withLock {
                monitor.tapPort = nil
                monitor.runLoopSource = nil
                monitor.runLoop = nil
                monitor.running = false
                monitor.thread = nil
            }
        }
        worker.name = "orsus.cua.person-monitor"
        lock.withLock { self.thread = worker }
        worker.start()

        let waited = startupSemaphore.wait(timeout: .now() + .seconds(3))
        if waited == .timedOut {
            stop()
            throw NativeFailure(code: "NATIVE_TIMEOUT", message: "Person input monitor did not start within 3s")
        }
        if let failure = startupOutcome.failure() {
            lock.withLock { self.thread = nil }
            throw failure
        }
        return (true, false)
    }

    /// Stop the listen-only `CGEventTap` and discard queued events.
    func stop() {
        let state: (CFMachPort?, CFRunLoop?) = lock.withLock {
            let pair = (tapPort, runLoop)
            queue.removeAll()
            droppedCount = 0
            previousPointer = nil
            running = false
            return pair
        }
        if let tap = state.0 {
            CGEvent.tapEnable(tap: tap, enable: false)
        }
        if let loop = state.1 {
            CFRunLoopStop(loop)
        }
    }

    /// Drain up to `maxEvents` queued genuine person input events.
    func poll(maxEvents: Int = 256) -> (events: [PersonMonitorEvent], droppedCount: Int, running: Bool) {
        let limit = max(1, maxEvents)
        return lock.withLock {
            let take = min(limit, queue.count)
            let drained = Array(queue.prefix(take))
            if take > 0 { queue.removeFirst(take) }
            let dropped = droppedCount
            droppedCount = 0
            return (drained, dropped, running)
        }
    }

    func reenableTap() {
        let tap = lock.withLock { tapPort }
        if let tap {
            CGEvent.tapEnable(tap: tap, enable: true)
        }
    }

    func handleCGEvent(type: CGEventType, event: CGEvent) {
        let userData = event.getIntegerValueField(.eventSourceUserData)
        let loc = event.location
        let ts = Date().timeIntervalSince1970 * 1000.0
        let raw: PersonMonitorRawEvent?
        switch type {
        case .mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged:
            raw = .mouseMoved(x: Double(loc.x), y: Double(loc.y), userData: userData, timestampMs: ts)
        case .leftMouseDown:
            raw = .mouseButton(button: "left", pressed: true, x: Double(loc.x), y: Double(loc.y), userData: userData, timestampMs: ts)
        case .leftMouseUp:
            raw = .mouseButton(button: "left", pressed: false, x: Double(loc.x), y: Double(loc.y), userData: userData, timestampMs: ts)
        case .rightMouseDown:
            raw = .mouseButton(button: "right", pressed: true, x: Double(loc.x), y: Double(loc.y), userData: userData, timestampMs: ts)
        case .rightMouseUp:
            raw = .mouseButton(button: "right", pressed: false, x: Double(loc.x), y: Double(loc.y), userData: userData, timestampMs: ts)
        case .otherMouseDown:
            raw = .mouseButton(button: "middle", pressed: true, x: Double(loc.x), y: Double(loc.y), userData: userData, timestampMs: ts)
        case .otherMouseUp:
            raw = .mouseButton(button: "middle", pressed: false, x: Double(loc.x), y: Double(loc.y), userData: userData, timestampMs: ts)
        case .keyDown:
            let code = CGKeyCode(event.getIntegerValueField(.keyboardEventKeycode))
            raw = .key(key: TaggedDisplayInput.keyName(for: code), pressed: true, userData: userData, timestampMs: ts)
        case .keyUp:
            let code = CGKeyCode(event.getIntegerValueField(.keyboardEventKeycode))
            raw = .key(key: TaggedDisplayInput.keyName(for: code), pressed: false, userData: userData, timestampMs: ts)
        default:
            raw = nil
        }
        if let raw {
            _ = ingest(raw)
        }
    }
}

private final class StartupOutcomeBox: @unchecked Sendable {
    private let lock = NSLock()
    private var error: NativeFailure?
    func setFailure(_ failure: NativeFailure) { lock.withLock { error = failure } }
    func failure() -> NativeFailure? { lock.withLock { error } }
}

/// Remembered background window targeted by the agent so subsequent keyboard actions stay out of the person's active window.
struct RememberedDisplayTarget: Sendable, Equatable {
    let pid: Int32
    let windowID: UInt32
    let bounds: WindowBounds
}

/// Coordinates target AX inspection, `AXSecureTextField` refusal, 3-tier display input,
/// synthetic `kCGEventSourceUserData` event tagging, and held-input cleanup.
final class TaggedDisplayInput: @unchecked Sendable {
    typealias HIDPoster = @Sendable (CGEvent) -> Void
    typealias TopWindowResolver = @Sendable (CGPoint) -> WindowInfo?
    typealias FrontPIDResolver = @Sendable () -> Int32?
    typealias WindowLister = @Sendable () -> [WindowInfo]
    typealias ProcessAliveCheck = @Sendable (Int32) -> Bool

    let heldInputs = HeldInputState()
    private let postHIDEvent: HIDPoster
    private let resolveTopWindow: TopWindowResolver
    private let resolveFrontPID: FrontPIDResolver
    private let listWindows: WindowLister
    private let isProcessAlive: ProcessAliveCheck
    private let targetLock = NSLock()
    private var lastTarget: RememberedDisplayTarget?

    init(
        postHIDEvent: @escaping HIDPoster = { event in event.post(tap: .cghidEventTap) },
        resolveTopWindow: @escaping TopWindowResolver = { point in TaggedDisplayInput.topWindow(at: point) },
        resolveFrontPID: @escaping FrontPIDResolver = { NativePlatform.frontPID() },
        listWindows: @escaping WindowLister = { NativePlatform.windows() },
        isProcessAlive: @escaping ProcessAliveCheck = { pid in pid > 0 && (kill(pid, 0) == 0 || errno == EPERM) }
    ) {
        self.postHIDEvent = postHIDEvent
        self.resolveTopWindow = resolveTopWindow
        self.resolveFrontPID = resolveFrontPID
        self.listWindows = listWindows
        self.isProcessAlive = isProcessAlive
    }

    /// Record the background window most recently inspected or clicked by the agent (excluding this helper process).
    func recordTargetWindow(pid: Int32, windowID: UInt32, bounds: WindowBounds) {
        guard pid > 0, pid != getpid() else { return }
        targetLock.withLock {
            lastTarget = RememberedDisplayTarget(pid: pid, windowID: windowID, bounds: bounds)
        }
    }

    /// Return the remembered agent-targeted window if its owning process is still running.
    func rememberedTarget() -> RememberedDisplayTarget? {
        targetLock.withLock {
            guard let target = lastTarget else { return nil }
            if !isProcessAlive(target.pid) {
                lastTarget = nil
                return nil
            }
            return target
        }
    }

    /// Return the PID of the remembered agent-targeted window when alive.
    func rememberedTargetPID() -> Int32? {
        rememberedTarget()?.pid
    }

    /// Resolve which PID should receive background keyboard input without disturbing the user's active window.
    func resolveKeyboardTargetPID(at point: CGPoint?) -> Int32? {
        if let point, let window = resolveTopWindow(point) {
            recordTargetWindow(pid: window.pid, windowID: window.windowID, bounds: window.bounds)
            return window.pid
        }
        if let rememberedPID = rememberedTargetPID() {
            return rememberedPID
        }
        return resolveFrontPID()
    }

    // MARK: - Pure Testable Helpers

    /// The frontmost visible window outside `excludedPids`, at `point` when one is given.
    /// - Parameters:
    ///   - point: Quartz global point; nil takes the frontmost window of any place.
    ///   - excludedPids: processes whose windows do not count.
    ///   - windows: ordinary windows ordered front to back.
    /// - Returns: the window, or nil when nothing else is there.
    static func windowBehind(at point: CGPoint?, excludedPids: Set<Int32>, windows: [WindowInfo]) -> WindowInfo? {
        windows.first { win in
            guard win.isOnScreen, win.pid != getpid(), !excludedPids.contains(win.pid) else { return false }
            guard let point else { return win.bounds.width >= 40 && win.bounds.height >= 40 }
            return point.x >= win.bounds.x && point.x < win.bounds.x + win.bounds.width
                && point.y >= win.bounds.y && point.y < win.bounds.y + win.bounds.height
        }
    }

    /// Whether an accessibility role or subrole represents a macOS secure text field.
    static func isSecureElement(role: String?, subrole: String?) -> Bool {
        role == "AXSecureTextField" || subrole == "AXSecureTextField"
    }

    /// Stamp a 64-bit synthetic event tag into `kCGEventSourceUserData` on `event`.
    static func stampTag(_ event: CGEvent, tag: Int64) {
        event.setIntegerValueField(.eventSourceUserData, value: tag)
    }

    /// Resolve a display-local point into Quartz global screen coordinates using the target display bounds.
    static func globalPoint(
        x: Double,
        y: Double,
        displayId: String?,
        displays: [DisplayDescriptor]
    ) throws -> CGPoint {
        if let displayId {
            guard let display = displays.first(where: { $0.id == displayId }) else {
                throw NativeFailure(code: "DISPLAY_NOT_FOUND", message: "Display \(displayId) is not attached")
            }
            return CGPoint(x: display.bounds.x + x, y: display.bounds.y + y)
        }
        if let primary = displays.first(where: \.primary) ?? displays.first {
            return CGPoint(x: primary.bounds.x + x, y: primary.bounds.y + y)
        }
        return CGPoint(x: x, y: y)
    }

    /// Map a macOS virtual key code back to a platform-neutral key identifier for person-input monitoring.
    static func keyName(for code: CGKeyCode) -> String {
        switch code {
        case 53: return "Escape"
        case 36: return "Return"
        case 48: return "Tab"
        case 49: return "Space"
        case 51: return "Delete"
        case 55: return "Command"
        case 56: return "Shift"
        case 57: return "CapsLock"
        case 58: return "Option"
        case 59: return "Control"
        case 63: return "Fn"
        case 115: return "Home"
        case 116: return "PageUp"
        case 117: return "ForwardDelete"
        case 119: return "End"
        case 121: return "PageDown"
        case 123: return "Left"
        case 124: return "Right"
        case 125: return "Down"
        case 126: return "Up"
        case 122: return "F1"
        case 120: return "F2"
        case 99: return "F3"
        case 118: return "F4"
        case 96: return "F5"
        case 97: return "F6"
        case 98: return "F7"
        case 100: return "F8"
        case 101: return "F9"
        case 109: return "F10"
        case 103: return "F11"
        case 111: return "F12"
        case 0: return "a"
        case 1: return "s"
        case 2: return "d"
        case 3: return "f"
        case 4: return "h"
        case 5: return "g"
        case 6: return "z"
        case 7: return "x"
        case 8: return "c"
        case 9: return "v"
        case 11: return "b"
        case 12: return "q"
        case 13: return "w"
        case 14: return "e"
        case 15: return "r"
        case 16: return "y"
        case 17: return "t"
        case 18: return "1"
        case 19: return "2"
        case 20: return "3"
        case 21: return "4"
        case 22: return "6"
        case 23: return "5"
        case 24: return "="
        case 25: return "9"
        case 26: return "7"
        case 27: return "-"
        case 28: return "8"
        case 29: return "0"
        case 30: return "]"
        case 31: return "o"
        case 32: return "u"
        case 33: return "["
        case 34: return "i"
        case 35: return "p"
        case 37: return "l"
        case 38: return "j"
        case 39: return "'"
        case 40: return "k"
        case 41: return ";"
        case 42: return "\\"
        case 43: return ","
        case 44: return "/"
        case 45: return "n"
        case 46: return "m"
        case 47: return "."
        case 50: return "`"
        default: return "key-\(code)"
        }
    }

    static func modifierKeyCode(_ name: String) throws -> (keyCode: CGKeyCode, flag: CGEventFlags) {
        switch name.lowercased() {
        case "command", "cmd": return (55, .maskCommand)
        case "shift": return (56, .maskShift)
        case "option", "alt": return (58, .maskAlternate)
        case "control", "ctrl": return (59, .maskControl)
        case "fn": return (63, .maskSecondaryFn)
        default: throw RequestParameters.invalid("Unsupported key modifier: \(name)")
        }
    }

    // MARK: - Permissions

    /// Check macOS Screen Recording, Accessibility, Input Monitoring (Listen Event), and lock state without prompting.
    static func checkPermissions() -> JSONValue {
        let locked = NativePlatform.sessionLocked()
        return .object([
            "screenRecording": .bool(CGPreflightScreenCaptureAccess()),
            "accessibility": .bool(AXIsProcessTrusted()),
            "listenEvent": .bool(CGPreflightListenEventAccess()),
            "sessionLocked": locked.map(JSONValue.bool) ?? .null,
        ])
    }

    // MARK: - Target Inspection & Secure-Field Refusal

    /// Inspect a display point or the focused element of the background keyboard destination.
    func inspectTarget(
        x: Double?,
        y: Double?,
        displayId: String?,
        displays: [DisplayDescriptor],
        excludedPids: Set<Int32> = []
    ) throws -> DisplayTargetInspection {
        let global: CGPoint?
        switch (x, y) {
        case (.some(let x), .some(let y)):
            global = try Self.globalPoint(x: x, y: y, displayId: displayId, displays: displays)
        case (.none, .none):
            global = nil
        default:
            throw RequestParameters.invalid("inspectDisplayTarget requires both coordinates or neither")
        }
        // With excluded processes the answer is the window behind theirs, which is what a capture without them shows.
        let behind = excludedPids.isEmpty ? nil : Self.windowBehind(at: global, excludedPids: excludedPids, windows: listWindows())
        var pid: Int32? = !excludedPids.isEmpty ? behind?.pid : global == nil ? resolveKeyboardTargetPID(at: nil) : nil
        var role: String?
        var subrole: String?
        var title: String?
        var identifier: String?
        var bounds: WindowBounds?

        if AXIsProcessTrusted() {
            var hit: AXUIElement?
            if let global {
                let root = excludedPids.isEmpty ? AXUIElementCreateSystemWide() : pid.map { AXUIElementCreateApplication($0) }
                if let root { _ = AXUIElementCopyElementAtPosition(root, Float(global.x), Float(global.y), &hit) }
            } else if let pid {
                hit = Self.readAXElement(AXUIElementCreateApplication(pid), "AXFocusedUIElement")
            }
            if let hit {
                var hitPid: pid_t = 0
                if AXUIElementGetPid(hit, &hitPid) == .success, hitPid > 0 {
                    pid = hitPid
                }
                role = Self.readAXString(hit, "AXRole")
                subrole = Self.readAXString(hit, "AXSubrole")
                title = Self.readAXString(hit, "AXTitle") ?? Self.readAXString(hit, "AXDescription")
                identifier = Self.readAXString(hit, "AXIdentifier")
                bounds = Self.readAXBounds(hit)
            }
        }

        if let behind {
            if title == nil && !behind.title.isEmpty { title = behind.title }
            if bounds == nil { bounds = behind.bounds }
        } else if excludedPids.isEmpty, let global, let window = resolveTopWindow(global) {
            if pid == nil {
                pid = window.pid
                if title == nil && !window.title.isEmpty { title = window.title }
                if bounds == nil { bounds = window.bounds }
            }
        }

        var bundleID: String?
        var appName: String?
        var executablePath: String?
        if let pid {
            if let app = NSRunningApplication(processIdentifier: pid) {
                bundleID = app.bundleIdentifier
                appName = app.localizedName
                executablePath = app.executableURL?.path ?? NativePlatform.executablePath(pid)
            } else {
                executablePath = NativePlatform.executablePath(pid)
            }
        }

        return DisplayTargetInspection(
            pid: pid,
            bundleID: bundleID,
            appName: appName,
            executablePath: executablePath,
            role: role,
            subrole: subrole,
            title: title,
            identifier: identifier,
            bounds: bounds,
            isSecureField: Self.isSecureElement(role: role, subrole: subrole)
        )
    }

    /// Check focused and optional point-targeted AX elements and refuse immediately with `SECURE_FIELD_REFUSED` if secure.
    func requireNotSecureField(at point: CGPoint?) throws {
        guard AXIsProcessTrusted() else { return }
        let systemWide = AXUIElementCreateSystemWide()
        if let focused = Self.readAXElement(systemWide, "AXFocusedUIElement") {
            let role = Self.readAXString(focused, "AXRole")
            let subrole = Self.readAXString(focused, "AXSubrole")
            if Self.isSecureElement(role: role, subrole: subrole) {
                throw NativeFailure(
                    code: "SECURE_FIELD_REFUSED",
                    message: "Refused input because the focused element is a secure text field (AXSecureTextField)"
                )
            }
        }
        if let point {
            var hit: AXUIElement?
            if AXUIElementCopyElementAtPosition(systemWide, Float(point.x), Float(point.y), &hit) == .success, let hit {
                let role = Self.readAXString(hit, "AXRole")
                let subrole = Self.readAXString(hit, "AXSubrole")
                if Self.isSecureElement(role: role, subrole: subrole) {
                    throw NativeFailure(
                        code: "SECURE_FIELD_REFUSED",
                        message: "Refused input because the targeted element is a secure text field (AXSecureTextField)"
                    )
                }
            }
        }
    }

    // MARK: - Held Input Cleanup

    /// Release any mouse buttons and modifier keys currently tracked as held by Tier-3 HID gestures.
    func releaseHeldInputs(tag: Int64) throws -> JSONValue {
        let drained = heldInputs.drain()
        let releasePoint = CGEvent(source: nil)?.location ?? drained.lastPoint
        let source = CGEventSource(stateID: .hidSystemState)

        for buttonName in drained.buttons {
            let button = try WindowPointerInput.button(buttonName)
            let upType = WindowPointerInput.up(button)
            if let event = CGEvent(mouseEventSource: source, mouseType: upType, mouseCursorPosition: releasePoint, mouseButton: button) {
                Self.stampTag(event, tag: tag)
                postHIDEvent(event)
            }
        }
        for keyCode in drained.modifiers {
            if let event = CGEvent(keyboardEventSource: source, virtualKey: keyCode, keyDown: false) {
                event.flags = []
                Self.stampTag(event, tag: tag)
                postHIDEvent(event)
            }
        }
        return .object([
            "releasedButtons": .array(drained.buttons.map(JSONValue.string)),
            "releasedModifiers": .array(drained.modifiers.map { .number(Double($0)) }),
        ])
    }

    // MARK: - 3-Tier Display Input Dispatch

    /// Dispatch a display-level input operation via Tier 1 (AX), Tier 2 (per-process PIDEventPoster),
    /// or Tier 3 (tagged HID `CGEventPost`), enforcing `SECURE_FIELD_REFUSED` prior to text input.
    func dispatchDisplayInput(
        params: RequestParameters,
        displays: [DisplayDescriptor],
        textEventInterval: Double,
        cancellation: CancellationLatch
    ) throws -> JSONValue {
        try cancellation.check()
        try NativePlatform.requireUnlocked(NativePlatform.sessionLocked())

        let action = try params.string("action")
        let displayId = try params.optionalString("displayId")
        let preferredTier = params.contains("preferredTier") ? try params.integer("preferredTier", in: 1...3) : nil
        let tag = try parseSyntheticEventTag(try params.optionalString("syntheticEventTag"))

        let targetPoint: CGPoint?
        if params.contains("x") && params.contains("y") {
            targetPoint = try Self.globalPoint(x: params.number("x"), y: params.number("y"), displayId: displayId, displays: displays)
        } else {
            targetPoint = nil
        }

        if action == "typeText" || action == "setValue" {
            try requireNotSecureField(at: targetPoint)
        }

        // Tier 1: Accessibility (AXPress / AXValue)
        if preferredTier == nil || preferredTier == 1 {
            if let tier1Result = try tryTier1AX(action: action, params: params, point: targetPoint) {
                return tier1Result
            }
        }

        // Tier 2: Per-process background delivery (PIDEventPoster with synthetic tag)
        if preferredTier == nil || preferredTier == 2 {
            if let tier2Result = try tryTier2PID(
                action: action,
                params: params,
                displayId: displayId,
                displays: displays,
                point: targetPoint,
                tag: tag,
                textEventInterval: textEventInterval,
                cancellation: cancellation
            ) {
                return tier2Result
            }
        }

        // Tier 3: Tagged HID (`CGEventPost(tap: .cghidEventTap)`)
        try dispatchTier3HID(
            action: action,
            params: params,
            displayId: displayId,
            displays: displays,
            point: targetPoint,
            tag: tag,
            textEventInterval: textEventInterval,
            cancellation: cancellation
        )
        return .object([
            "dispatched": .bool(true),
            "verified": .bool(false),
            "tier": .number(3),
        ])
    }

    private func tryTier1AX(
        action: String,
        params: RequestParameters,
        point: CGPoint?
    ) throws -> JSONValue? {
        guard AXIsProcessTrusted() else { return nil }
        let systemWide = AXUIElementCreateSystemWide()
        switch action {
        case "click":
            let button = try params.optionalString("mouseButton") ?? "left"
            let clickCount = params.contains("clickCount") ? try params.integer("clickCount", in: 1...2) : 1
            let modifiers = try params.modifiers()
            guard button == "left", clickCount == 1, modifiers.isEmpty, let point else { return nil }
            var hit: AXUIElement?
            guard AXUIElementCopyElementAtPosition(systemWide, Float(point.x), Float(point.y), &hit) == .success, let hit else {
                return nil
            }
            if Self.readAXBool(hit, "AXEnabled") == false { return nil }
            var actionNamesRef: CFArray?
            guard AXUIElementCopyActionNames(hit, &actionNamesRef) == .success,
                  let names = actionNamesRef as? [String], names.contains("AXPress") else {
                return nil
            }
            guard AXUIElementPerformAction(hit, "AXPress" as CFString) == .success else { return nil }
            if let window = resolveTopWindow(point) {
                recordTargetWindow(pid: window.pid, windowID: window.windowID, bounds: window.bounds)
            }
            return .object(["dispatched": .bool(true), "verified": .bool(false), "tier": .number(1)])

        case "setValue":
            let value = try params.string("value")
            var element: AXUIElement?
            if let point {
                _ = AXUIElementCopyElementAtPosition(systemWide, Float(point.x), Float(point.y), &element)
            } else {
                element = Self.readAXElement(systemWide, "AXFocusedUIElement")
            }
            guard let element else { return nil }
            if Self.isSecureElement(role: Self.readAXString(element, "AXRole"), subrole: Self.readAXString(element, "AXSubrole")) {
                throw NativeFailure(
                    code: "SECURE_FIELD_REFUSED",
                    message: "Refused setValue because target is a secure text field (AXSecureTextField)"
                )
            }
            var settable: DarwinBoolean = false
            guard AXUIElementIsAttributeSettable(element, "AXValue" as CFString, &settable) == .success, settable.boolValue else {
                return nil
            }
            guard AXUIElementSetAttributeValue(element, "AXValue" as CFString, value as CFString) == .success else { return nil }
            return .object(["dispatched": .bool(true), "verified": .bool(false), "tier": .number(1)])

        default:
            return nil
        }
    }

    private func tryTier2PID(
        action: String,
        params: RequestParameters,
        displayId: String?,
        displays: [DisplayDescriptor],
        point: CGPoint?,
        tag: Int64,
        textEventInterval: Double,
        cancellation: CancellationLatch
    ) throws -> JSONValue? {
        let poster = PIDEventPoster(syntheticTag: tag)
        let latch = cancellation
        let pointer = WindowPointerInput(poster: poster, checkCancellation: { try latch.check() })
        let keyboard = KeyboardInput(poster: poster, textEventInterval: textEventInterval, checkCancellation: { try latch.check() })

        switch action {
        case "hover":
            guard let point, let window = resolveTopWindow(point),
                  let owner = try? NativePlatform.identity(window.pid) else { return nil }
            recordTargetWindow(pid: window.pid, windowID: window.windowID, bounds: window.bounds)
            let local = WindowPoint(x: Double(point.x) - window.bounds.x, y: Double(point.y) - window.bounds.y)
            guard let source = CGEventSource(stateID: .hidSystemState),
                  let move = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left) else {
                return nil
            }
            move.flags = []
            try poster.stampWindow(move, pid: owner.pid, windowID: window.windowID, point: local)
            try poster.stamp(move, field: 1, value: 0)
            try poster.stamp(move, field: 7, value: 3)
            try poster.stamp(move, field: 58, value: Int64(bitPattern: DispatchTime.now().uptimeNanoseconds))
            try latch.check()
            poster.post(move, to: owner.pid)
            return .object(["dispatched": .bool(true), "verified": .bool(false), "tier": .number(2)])

        case "click":
            guard let point, let window = resolveTopWindow(point),
                  let owner = try? NativePlatform.identity(window.pid) else { return nil }
            recordTargetWindow(pid: window.pid, windowID: window.windowID, bounds: window.bounds)
            let local = WindowPoint(x: Double(point.x) - window.bounds.x, y: Double(point.y) - window.bounds.y)
            let route = WindowRoute(owner: owner, windowID: window.windowID, bounds: window.bounds)
            let button = try params.optionalString("mouseButton") ?? "left"
            let count = params.contains("clickCount") ? try params.integer("clickCount", in: 1...2) : 1
            let modifiers = try params.modifiers()
            try pointer.click(in: route, at: local, button: button, count: count, modifiers: modifiers)
            return .object(["dispatched": .bool(true), "verified": .bool(false), "tier": .number(2)])

        case "scroll":
            guard let point, let window = resolveTopWindow(point),
                  let owner = try? NativePlatform.identity(window.pid) else { return nil }
            recordTargetWindow(pid: window.pid, windowID: window.windowID, bounds: window.bounds)
            let local = WindowPoint(x: Double(point.x) - window.bounds.x, y: Double(point.y) - window.bounds.y)
            let route = WindowRoute(owner: owner, windowID: window.windowID, bounds: window.bounds)
            let dx = params.contains("deltaLinesX") ? try params.integer("deltaLinesX", in: -10...10) : 0
            let dy = params.contains("deltaLinesY") ? try params.integer("deltaLinesY", in: -10...10) : 0
            try pointer.scroll(in: route, at: local, deltaLinesX: Int32(dx), deltaLinesY: Int32(dy))
            return .object(["dispatched": .bool(true), "verified": .bool(false), "tier": .number(2)])

        case "drag":
            let fromGlobal = try Self.globalPoint(x: params.number("fromX"), y: params.number("fromY"), displayId: displayId, displays: displays)
            let toGlobal = try Self.globalPoint(x: params.number("toX"), y: params.number("toY"), displayId: displayId, displays: displays)
            guard let window = resolveTopWindow(fromGlobal),
                  toGlobal.x >= window.bounds.x && toGlobal.x < window.bounds.x + window.bounds.width,
                  toGlobal.y >= window.bounds.y && toGlobal.y < window.bounds.y + window.bounds.height,
                  let owner = try? NativePlatform.identity(window.pid) else { return nil }
            recordTargetWindow(pid: window.pid, windowID: window.windowID, bounds: window.bounds)
            let start = WindowPoint(x: Double(fromGlobal.x) - window.bounds.x, y: Double(fromGlobal.y) - window.bounds.y)
            let end = WindowPoint(x: Double(toGlobal.x) - window.bounds.x, y: Double(toGlobal.y) - window.bounds.y)
            let route = WindowRoute(owner: owner, windowID: window.windowID, bounds: window.bounds)
            let durationMs = params.contains("durationMs") ? try params.integer("durationMs", in: 1...5000) : 400
            let steps = params.contains("steps") ? try params.integer("steps", in: 1...240) : 20
            let button = try params.optionalString("mouseButton") ?? "left"
            let modifiers = try params.modifiers()
            try pointer.drag(in: route, from: start, to: end, durationMs: durationMs, steps: steps, button: button, modifiers: modifiers)
            return .object(["dispatched": .bool(true), "verified": .bool(false), "tier": .number(2)])

        case "typeText":
            guard let targetPID = resolveKeyboardTargetPID(at: point) else { return nil }
            if AXIsProcessTrusted(), let focused = Self.readAXElement(AXUIElementCreateApplication(targetPID), "AXFocusedUIElement"),
               Self.isSecureElement(role: Self.readAXString(focused, "AXRole"), subrole: Self.readAXString(focused, "AXSubrole")) {
                throw NativeFailure(code: "SECURE_FIELD_REFUSED", message: "The destination application has a secure field focused")
            }
            try keyboard.typeText(params.string("text"), to: targetPID)
            return .object(["dispatched": .bool(true), "verified": .bool(false), "tier": .number(2)])

        case "pressKey":
            guard let targetPID = resolveKeyboardTargetPID(at: point) else { return nil }
            try keyboard.pressKey(params.string("key"), modifiers: params.modifiers(), to: targetPID)
            return .object(["dispatched": .bool(true), "verified": .bool(false), "tier": .number(2)])

        default:
            return nil
        }
    }

    private func dispatchTier3HID(
        action: String,
        params: RequestParameters,
        displayId: String?,
        displays: [DisplayDescriptor],
        point: CGPoint?,
        tag: Int64,
        textEventInterval: Double,
        cancellation: CancellationLatch
    ) throws {
        guard let source = CGEventSource(stateID: .hidSystemState) else {
            throw NativeFailure(code: "NATIVE_ERROR", message: "Could not create HID event source")
        }

        func emit(_ event: CGEvent) {
            Self.stampTag(event, tag: tag)
            postHIDEvent(event)
        }

        let restoresPhysicalCursor = (action == "click" || action == "drag" || action == "scroll")
        let savedCursor = restoresPhysicalCursor ? CGEvent(source: nil)?.location : nil
        defer {
            if let savedCursor,
               (try? cancellation.check()) != nil,
               let restore = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: savedCursor, mouseButton: .left) {
                emit(restore)
            }
        }

        switch action {
        case "hover":
            guard let point else { throw RequestParameters.invalid("hover requires x and y coordinates") }
            guard let move = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left) else {
                throw NativeFailure(code: "NATIVE_ERROR", message: "Could not create HID hover event")
            }
            heldInputs.updatePoint(point)
            emit(move)

        case "click":
            guard let point else { throw RequestParameters.invalid("click requires x and y coordinates") }
            let buttonName = try params.optionalString("mouseButton") ?? "left"
            let button = try WindowPointerInput.button(buttonName)
            let clickCount = params.contains("clickCount") ? try params.integer("clickCount", in: 1...2) : 1
            let modifiers = try params.modifiers()
            let flags = try KeyboardInput.modifierFlags(modifiers)
            if let move = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left) {
                move.flags = flags
                emit(move)
            }
            for index in 1...clickCount {
                try cancellation.check()
                guard let down = CGEvent(mouseEventSource: source, mouseType: WindowPointerInput.down(button), mouseCursorPosition: point, mouseButton: button),
                      let up = CGEvent(mouseEventSource: source, mouseType: WindowPointerInput.up(button), mouseCursorPosition: point, mouseButton: button) else {
                    throw NativeFailure(code: "NATIVE_ERROR", message: "Could not create HID click events")
                }
                down.flags = flags
                up.flags = flags
                down.setIntegerValueField(.mouseEventClickState, value: Int64(index))
                up.setIntegerValueField(.mouseEventClickState, value: Int64(index))
                var held = false
                defer {
                    if held {
                        emit(up)
                        heldInputs.recordButtonUp(buttonName, at: point)
                    }
                }
                heldInputs.recordButtonDown(buttonName, at: point)
                emit(down)
                held = true
                Thread.sleep(forTimeInterval: 0.008)
                try cancellation.check()
                emit(up)
                heldInputs.recordButtonUp(buttonName, at: point)
                held = false
                if index < clickCount { Thread.sleep(forTimeInterval: 0.060) }
            }

        case "drag":
            let start = try Self.globalPoint(x: params.number("fromX"), y: params.number("fromY"), displayId: displayId, displays: displays)
            let end = try Self.globalPoint(x: params.number("toX"), y: params.number("toY"), displayId: displayId, displays: displays)
            let durationMs = params.contains("durationMs") ? try params.integer("durationMs", in: 1...5000) : 400
            let steps = params.contains("steps") ? try params.integer("steps", in: 1...240) : 20
            let buttonName = try params.optionalString("mouseButton") ?? "left"
            let button = try WindowPointerInput.button(buttonName)
            let modifiers = try params.modifiers()
            let flags = try KeyboardInput.modifierFlags(modifiers)
            guard let down = CGEvent(mouseEventSource: source, mouseType: WindowPointerInput.down(button), mouseCursorPosition: start, mouseButton: button) else {
                throw NativeFailure(code: "NATIVE_ERROR", message: "Could not create HID drag down event")
            }
            down.flags = flags
            var currentPos = start
            var held = false
            defer {
                if held {
                    if let release = CGEvent(mouseEventSource: source, mouseType: WindowPointerInput.up(button), mouseCursorPosition: currentPos, mouseButton: button) {
                        release.flags = flags
                        emit(release)
                    }
                    heldInputs.recordButtonUp(buttonName, at: currentPos)
                }
            }
            heldInputs.recordButtonDown(buttonName, at: start)
            emit(down)
            held = true
            let stepInterval = WindowPointerInput.dragStepInterval(durationMs: durationMs, steps: steps)
            for stepIndex in 1...steps {
                try cancellation.check()
                let fraction = Double(stepIndex) / Double(steps)
                currentPos = CGPoint(
                    x: start.x + (end.x - start.x) * fraction,
                    y: start.y + (end.y - start.y) * fraction
                )
                heldInputs.updatePoint(currentPos)
                if let dragEvent = CGEvent(mouseEventSource: source, mouseType: WindowPointerInput.dragged(button), mouseCursorPosition: currentPos, mouseButton: button) {
                    dragEvent.flags = flags
                    emit(dragEvent)
                }
                if stepInterval > 0 { Thread.sleep(forTimeInterval: stepInterval) }
            }
            guard let up = CGEvent(mouseEventSource: source, mouseType: WindowPointerInput.up(button), mouseCursorPosition: end, mouseButton: button) else {
                throw NativeFailure(code: "NATIVE_ERROR", message: "Could not create HID drag up event")
            }
            up.flags = flags
            emit(up)
            heldInputs.recordButtonUp(buttonName, at: end)
            held = false

        case "scroll":
            guard let point else { throw RequestParameters.invalid("scroll requires x and y coordinates") }
            let dx = params.contains("deltaLinesX") ? try params.integer("deltaLinesX", in: -10...10) : 0
            let dy = params.contains("deltaLinesY") ? try params.integer("deltaLinesY", in: -10...10) : 0
            guard dx != 0 || dy != 0 else {
                throw RequestParameters.invalid("scroll requires at least one nonzero line delta")
            }
            if let move = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left) {
                heldInputs.updatePoint(point)
                emit(move)
            }
            guard let wheel = CGEvent(scrollWheelEvent2Source: source, units: .line, wheelCount: 2, wheel1: Int32(dy), wheel2: Int32(dx), wheel3: 0) else {
                throw NativeFailure(code: "NATIVE_ERROR", message: "Could not create HID scroll event")
            }
            wheel.location = point
            emit(wheel)

        case "typeText":
            let text = try params.string("text")
            for scalar in text.replacingOccurrences(of: "\r\n", with: "\n").unicodeScalars {
                try cancellation.check()
                let code: CGKeyCode
                switch scalar.value {
                case 10, 13: code = try KeyboardInput.keyCode("Return")
                case 9: code = try KeyboardInput.keyCode("Tab")
                default: code = 0
                }
                guard let down = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: true),
                      let up = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false) else {
                    throw NativeFailure(code: "NATIVE_ERROR", message: "Could not create HID keyboard event")
                }
                if code == 0 {
                    let units = Array(String(scalar).utf16)
                    units.withUnsafeBufferPointer { buffer in
                        if let base = buffer.baseAddress {
                            down.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: base)
                            up.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: base)
                        }
                    }
                }
                emit(down)
                if textEventInterval > 0 { Thread.sleep(forTimeInterval: textEventInterval) }
                emit(up)
                if textEventInterval > 0 { Thread.sleep(forTimeInterval: textEventInterval) }
            }

        case "pressKey":
            let key = try params.string("key")
            var modNames = try params.modifiers()
            let isPlus = key == "+" || key.lowercased() == "plus"
            if isPlus { modNames.append("shift") }
            let code = try KeyboardInput.keyCode(isPlus ? "=" : key)
            var mods: [(keyCode: CGKeyCode, flag: CGEventFlags)] = []
            for name in modNames {
                let resolved = try Self.modifierKeyCode(name)
                if !mods.contains(where: { $0.keyCode == resolved.keyCode }) {
                    mods.append(resolved)
                }
            }
            var flags: CGEventFlags = []
            var pressedMods: [CGKeyCode] = []
            defer {
                for modCode in pressedMods.reversed() {
                    if let up = CGEvent(keyboardEventSource: source, virtualKey: modCode, keyDown: false) {
                        up.flags = []
                        emit(up)
                    }
                    heldInputs.recordModifierUp(modCode)
                }
            }
            for mod in mods {
                try cancellation.check()
                flags.insert(mod.flag)
                guard let down = CGEvent(keyboardEventSource: source, virtualKey: mod.keyCode, keyDown: true) else {
                    throw NativeFailure(code: "NATIVE_ERROR", message: "Could not create HID modifier event")
                }
                down.flags = flags
                heldInputs.recordModifierDown(mod.keyCode)
                pressedMods.append(mod.keyCode)
                emit(down)
                Thread.sleep(forTimeInterval: 0.005)
            }
            guard let keyDown = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: true),
                  let keyUp = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false) else {
                throw NativeFailure(code: "NATIVE_ERROR", message: "Could not create HID key event")
            }
            keyDown.flags = flags
            keyUp.flags = flags
            try cancellation.check()
            emit(keyDown)
            Thread.sleep(forTimeInterval: 0.008)
            emit(keyUp)

        case "setValue":
            throw NativeFailure(code: "UNSUPPORTED", message: "setValue requires Accessibility (Tier 1) support on the target element")

        default:
            throw RequestParameters.invalid("Unsupported display input action: \(action)")
        }
    }

    // MARK: - Private AX / WindowServer Helpers

    private static func readAXString(_ element: AXUIElement, _ name: String) -> String? {
        var raw: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, name as CFString, &raw) == .success,
              let raw, CFGetTypeID(raw) == CFStringGetTypeID() else { return nil }
        return raw as? String
    }

    private static func readAXBool(_ element: AXUIElement, _ name: String) -> Bool? {
        var raw: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, name as CFString, &raw) == .success,
              let raw, CFGetTypeID(raw) == CFBooleanGetTypeID() else { return nil }
        return (raw as? NSNumber)?.boolValue
    }

    private static func readAXElement(_ element: AXUIElement, _ name: String) -> AXUIElement? {
        var raw: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, name as CFString, &raw) == .success,
              let raw, CFGetTypeID(raw) == AXUIElementGetTypeID() else { return nil }
        return unsafeDowncast(raw, to: AXUIElement.self)
    }

    private static func readAXBounds(_ element: AXUIElement) -> WindowBounds? {
        var posRaw: CFTypeRef?
        var sizeRaw: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, "AXPosition" as CFString, &posRaw) == .success,
              AXUIElementCopyAttributeValue(element, "AXSize" as CFString, &sizeRaw) == .success,
              let posRaw, let sizeRaw,
              CFGetTypeID(posRaw) == AXValueGetTypeID(), CFGetTypeID(sizeRaw) == AXValueGetTypeID() else {
            return nil
        }
        var pt = CGPoint.zero
        var sz = CGSize.zero
        let posVal = unsafeDowncast(posRaw, to: AXValue.self)
        let sizeVal = unsafeDowncast(sizeRaw, to: AXValue.self)
        guard AXValueGetValue(posVal, .cgPoint, &pt), AXValueGetValue(sizeVal, .cgSize, &sz),
              pt.x.isFinite, pt.y.isFinite, sz.width.isFinite, sz.height.isFinite,
              sz.width >= 0, sz.height >= 0 else {
            return nil
        }
        return WindowBounds(x: pt.x, y: pt.y, width: sz.width, height: sz.height)
    }

    private static func topWindow(at point: CGPoint) -> WindowInfo? {
        NativePlatform.windows().first { win in
            win.isOnScreen
                && point.x >= win.bounds.x && point.x < win.bounds.x + win.bounds.width
                && point.y >= win.bounds.y && point.y < win.bounds.y + win.bounds.height
        }
    }
}
