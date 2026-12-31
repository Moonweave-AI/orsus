// Deterministic tests for synthetic kCGEventSourceUserData tagging, person-input monitor filtering,
// AXSecureTextField classification, held-input release cleanup, and permissions reporting.
import CoreGraphics
import Foundation
import Testing
@testable import CuaNative

private final class RecordedEvents: @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [(type: CGEventType, userData: Int64, keyCode: Int64)] = []

    func append(_ event: CGEvent) {
        lock.withLock {
            entries.append((
                type: event.type,
                userData: event.getIntegerValueField(.eventSourceUserData),
                keyCode: event.getIntegerValueField(.keyboardEventKeycode)
            ))
        }
    }

    func snapshot() -> [(type: CGEventType, userData: Int64, keyCode: Int64)] {
        lock.withLock { entries }
    }
}

@Test func parsesAndFormats64BitSyntheticEventTags() throws {
    #expect(try parseSyntheticEventTag(nil) == defaultSyntheticEventTag)
    #expect(formatSyntheticEventTag(defaultSyntheticEventTag) == "0x4f525355535f4355")
    #expect(try parseSyntheticEventTag("0x4f525355535f4355") == defaultSyntheticEventTag)
    // High bit set (unsigned 64-bit > Int64.max) round-trips cleanly via bitPattern.
    let highBit = try parseSyntheticEventTag("0xf000000000000001")
    #expect(formatSyntheticEventTag(highBit) == "0xf000000000000001")

    for invalid in ["", "4f52", "0x", "0xZZZZ", "0x1234567890abcdef0"] {
        #expect(throws: NativeFailure.self) {
            try parseSyntheticEventTag(invalid)
        }
    }
}

@Test func stampsSyntheticTagIntoCGEventUserData() throws {
    let source = CGEventSource(stateID: .hidSystemState)
    let event = try #require(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: 10, y: 20), mouseButton: .left))
    TaggedDisplayInput.stampTag(event, tag: defaultSyntheticEventTag)
    #expect(event.getIntegerValueField(.eventSourceUserData) == defaultSyntheticEventTag)
}

@Test func detectsAXSecureTextFieldByRoleOrSubrole() {
    #expect(TaggedDisplayInput.isSecureElement(role: "AXSecureTextField", subrole: nil) == true)
    #expect(TaggedDisplayInput.isSecureElement(role: "AXTextField", subrole: "AXSecureTextField") == true)
    #expect(TaggedDisplayInput.isSecureElement(role: "AXTextField", subrole: "AXSearchField") == false)
    #expect(TaggedDisplayInput.isSecureElement(role: "AXButton", subrole: nil) == false)
    #expect(TaggedDisplayInput.isSecureElement(role: nil, subrole: nil) == false)
}

@Test func personMonitorIgnoresSyntheticEventsAndQueuesGenuinePersonInput() {
    let monitor = PersonInputMonitor()
    let tag: Int64 = defaultSyntheticEventTag
    monitor.configure(syntheticTag: tag, maxQueuedEvents: 16)

    // Synthetic Tier-3 pointer move, click, and keypress MUST be ignored.
    #expect(monitor.ingest(.mouseMoved(x: 100, y: 200, userData: tag, timestampMs: 1)) == false)
    #expect(monitor.ingest(.mouseButton(button: "left", pressed: true, x: 100, y: 200, userData: tag, timestampMs: 2)) == false)
    #expect(monitor.ingest(.key(key: "a", pressed: true, userData: tag, timestampMs: 3)) == false)

    // Genuine untagged person events MUST be queued with accurate deltas.
    #expect(monitor.ingest(.mouseMoved(x: 300, y: 400, userData: 0, timestampMs: 10)) == true)
    #expect(monitor.ingest(.mouseMoved(x: 330, y: 440, userData: 0, timestampMs: 11)) == true)
    #expect(monitor.ingest(.mouseButton(button: "left", pressed: true, x: 330, y: 440, userData: 0, timestampMs: 12)) == true)
    #expect(monitor.ingest(.key(key: "Escape", pressed: true, userData: 0, timestampMs: 13)) == true)

    let polled = monitor.poll(maxEvents: 64)
    #expect(polled.droppedCount == 0)
    #expect(polled.events == [
        .pointerMove(dx: 0, dy: 0, x: 300, y: 400, timestampMs: 10),
        .pointerMove(dx: 30, dy: 40, x: 330, y: 440, timestampMs: 11),
        .pointerButton(button: "left", pressed: true, x: 330, y: 440, timestampMs: 12),
        .key(key: "Escape", pressed: true, timestampMs: 13),
    ])

    // Subsequent poll is empty.
    #expect(monitor.poll().events.isEmpty)

    // Bounded ring buffer tracks dropped events cleanly.
    monitor.configure(syntheticTag: tag, maxQueuedEvents: 2)
    monitor.ingest(.key(key: "a", pressed: true, userData: 0, timestampMs: 20))
    monitor.ingest(.key(key: "b", pressed: true, userData: 0, timestampMs: 21))
    monitor.ingest(.key(key: "c", pressed: true, userData: 0, timestampMs: 22))
    let bounded = monitor.poll(maxEvents: 10)
    #expect(bounded.droppedCount == 1)
    #expect(bounded.events == [
        .key(key: "b", pressed: true, timestampMs: 21),
        .key(key: "c", pressed: true, timestampMs: 22),
    ])
}

@Test func releaseHeldInputsEmitsTaggedUpEventsAndClearsState() throws {
    let recorded = RecordedEvents()
    let driver = TaggedDisplayInput(postHIDEvent: { event in recorded.append(event) })
    driver.heldInputs.recordButtonDown("left", at: CGPoint(x: 50, y: 60))
    driver.heldInputs.recordButtonDown("right", at: CGPoint(x: 50, y: 60))
    driver.heldInputs.recordModifierDown(55) // Command
    driver.heldInputs.recordModifierDown(56) // Shift

    let result = try driver.releaseHeldInputs(tag: defaultSyntheticEventTag)
    #expect(result["releasedButtons"] == .array([.string("left"), .string("right")]))
    #expect(result["releasedModifiers"] == .array([.number(55), .number(56)]))
    #expect(driver.heldInputs.snapshot().buttons.isEmpty)
    #expect(driver.heldInputs.snapshot().modifiers.isEmpty)

    let events = recorded.snapshot()
    #expect(events.count == 4)
    #expect(events.allSatisfy { $0.userData == defaultSyntheticEventTag })
    #expect(events.contains(where: { $0.type == .leftMouseUp }))
    #expect(events.contains(where: { $0.type == .rightMouseUp }))
    #expect(events.filter({ $0.keyCode == 55 || $0.keyCode == 56 }).count == 2)
}

@Test func checkScreenPermissionsReturnsStructuredFlags() {
    let permissions = TaggedDisplayInput.checkPermissions()
    guard case .bool = permissions["screenRecording"],
          case .bool = permissions["accessibility"],
          case .bool = permissions["listenEvent"] else {
        Issue.record("checkScreenPermissions returned non-boolean permission flags: \(permissions)")
        return
    }
    switch permissions["sessionLocked"] {
    case .bool, .null:
        break
    default:
        Issue.record("sessionLocked must be boolean or null: \(permissions)")
    }
}

private final class AlivePIDSet: @unchecked Sendable {
    private let lock = NSLock()
    private var pids: Set<Int32>
    init(_ initial: Set<Int32>) { self.pids = initial }
    func contains(_ pid: Int32) -> Bool { lock.withLock { pids.contains(pid) } }
    func remove(_ pid: Int32) { lock.withLock { _ = pids.remove(pid) } }
}

@Test func keyboardTargetingRemembersBackgroundWindowAcrossUserForegroundSwitches() {
    let userFrontPID: Int32 = 9999
    let agentWindowPID: Int32 = 4100
    let alivePIDs = AlivePIDSet([agentWindowPID, userFrontPID])

    let driver = TaggedDisplayInput(
        resolveTopWindow: { point in
            if point.x >= 100 && point.x <= 500 && point.y >= 100 && point.y <= 400 {
                return WindowInfo(
                    windowID: 77,
                    pid: agentWindowPID,
                    appName: "AgentApp",
                    title: "Agent Workspace",
                    bounds: WindowBounds(x: 100, y: 100, width: 400, height: 300),
                    isOnScreen: true,
                    onCurrentSpace: true
                )
            }
            return nil
        },
        resolveFrontPID: { userFrontPID },
        isProcessAlive: { pid in alivePIDs.contains(pid) }
    )

    // Before targeting any window, falls back to frontmost PID.
    #expect(driver.resolveKeyboardTargetPID(at: nil) == userFrontPID)

    // Once the agent targets a background window, keyboard routing stays on that window even while user focuses another app.
    driver.recordTargetWindow(pid: agentWindowPID, windowID: 77, bounds: WindowBounds(x: 100, y: 100, width: 400, height: 300))
    #expect(driver.rememberedTargetPID() == agentWindowPID)
    #expect(driver.resolveKeyboardTargetPID(at: nil) == agentWindowPID)

    // If the remembered background process exits, target memory clears and falls back cleanly.
    alivePIDs.remove(agentWindowPID)
    #expect(driver.rememberedTargetPID() == nil)
    #expect(driver.resolveKeyboardTargetPID(at: nil) == userFrontPID)
}

@Test func partialDisplayCoordinatesDoNotInspectTheKeyboardDestination() {
    let input = TaggedDisplayInput()
    #expect(throws: NativeFailure.self) {
        try input.inspectTarget(x: 2, y: nil, displayId: nil, displays: [])
    }
    #expect(throws: NativeFailure.self) {
        try input.inspectTarget(x: nil, y: 4, displayId: nil, displays: [])
    }
}

@Test func cancelledHostInputStopsItsWorkerAndKeepsTheConnectionUsable() async throws {
    let latch = CancellationLatch()
    let (started, signal) = AsyncStream.makeStream(of: Bool.self)
    let request = Task {
        try await RequestCoordinator.runHostInput {
            signal.yield(true)
            defer { signal.finish() }
            let deadline = Date().addingTimeInterval(1)
            while Date() < deadline {
                try latch.check()
                Thread.sleep(forTimeInterval: 0.001)
            }
            return .null
        }
    }
    for await _ in started {
        request.cancel()
        break
    }
    do {
        _ = try await request.value
        Issue.record("A cancelled input kept running")
    } catch let failure as NativeFailure {
        #expect(failure.code == "NATIVE_CANCELLED")
    }
    try latch.check()
}

@Test func windowBehindSkipsExcludedAndHiddenWindows() {
    func window(_ id: UInt32, _ pid: Int32, x: Double, width: Double, onScreen: Bool = true) -> WindowInfo {
        WindowInfo(windowID: id, pid: pid, appName: "app-\(pid)", title: "", bounds: WindowBounds(x: x, y: 0, width: width, height: 300),
                   isOnScreen: onScreen, onCurrentSpace: nil)
    }
    let windows = [window(1, 900, x: 0, width: 800), window(2, 910, x: 0, width: 800, onScreen: false),
                   window(3, 920, x: 0, width: 200), window(4, 930, x: 0, width: 800)]
    #expect(TaggedDisplayInput.windowBehind(at: CGPoint(x: 100, y: 50), excludedPids: [900], windows: windows)?.pid == 920)
    #expect(TaggedDisplayInput.windowBehind(at: CGPoint(x: 500, y: 50), excludedPids: [900], windows: windows)?.pid == 930)
    #expect(TaggedDisplayInput.windowBehind(at: nil, excludedPids: [900], windows: windows)?.pid == 920)
    #expect(TaggedDisplayInput.windowBehind(at: nil, excludedPids: [900, 920, 930], windows: windows) == nil)
}
