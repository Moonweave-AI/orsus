// Transparent click-through synthetic cursor overlay synchronized with background SLEventPostToPid input.
import AppKit
import CoreGraphics
import Foundation

/// High-level action rendered alongside the synthetic agent cursor badge.
enum VirtualCursorAction: String, Sendable, Equatable {
    case idle
    case move
    case click
    case doubleClick
    case rightClick
    case scroll
    case drag
    case type

    var triggersRipple: Bool {
        switch self {
        case .click, .doubleClick, .rightClick:
            return true
        case .idle, .move, .scroll, .drag, .type:
            return false
        }
    }

    var badgeSuffix: String? {
        switch self {
        case .idle, .move: return nil
        case .click: return "Click"
        case .doubleClick: return "2x"
        case .rightClick: return "Menu"
        case .scroll: return "Scroll"
        case .drag: return "Drag"
        case .type: return "Type"
        }
    }
}

/// Immutable snapshot of the synthetic cursor state, readable in both GUI and headless test modes.
struct VirtualCursorSnapshot: Sendable, Equatable {
    var position: CGPoint
    var agentId: String
    var agentName: String
    var agentColor: String?
    var action: VirtualCursorAction
    var highlightRect: CGRect?
    var visible: Bool
    var rippleSequence: UInt64
}

/// Pure coordinate and animation geometry shared between the live overlay and unit tests.
enum VirtualCursorGeometry {
    static let defaultMargin: CGFloat = 72
    static let badgeWidth: CGFloat = 156
    static let badgeHeight: CGFloat = 44

    /// Smooth cubic ease-out interpolation from `start` to `end` for `progress` in `0...1`.
    static func interpolate(from start: CGPoint, to end: CGPoint, progress: Double) -> CGPoint {
        let clamped = min(max(progress, 0), 1)
        let eased = 1.0 - pow(1.0 - clamped, 3.0)
        return CGPoint(
            x: start.x + (end.x - start.x) * eased,
            y: start.y + (end.y - start.y) * eased
        )
    }

    /// Convert a Quartz top-left global rectangle into an AppKit bottom-left screen rectangle.
    static func appKitRect(_ quartzRect: CGRect, mainDisplayHeight: CGFloat) -> CGRect {
        CGRect(
            x: quartzRect.origin.x,
            y: mainDisplayHeight - quartzRect.origin.y - quartzRect.size.height,
            width: quartzRect.size.width,
            height: quartzRect.size.height
        )
    }

    /// Compute the minimal Quartz screen rectangle covering the cursor, agent badge, ripple, and highlight rect.
    static func coverageQuartzRect(for cursor: CGPoint, highlightRect: CGRect?) -> CGRect {
        let cursorBox = CGRect(
            x: cursor.x - defaultMargin,
            y: cursor.y - defaultMargin,
            width: defaultMargin + badgeWidth + 24,
            height: defaultMargin + badgeHeight + 24
        )
        guard let highlightRect,
              highlightRect.origin.x.isFinite, highlightRect.origin.y.isFinite,
              highlightRect.size.width.isFinite, highlightRect.size.height.isFinite,
              highlightRect.size.width > 0, highlightRect.size.height > 0 else {
            return cursorBox
        }
        return cursorBox.union(highlightRect.insetBy(dx: -8, dy: -8))
    }

    /// Parse a `#RRGGBB` hex string into an `NSColor`, falling back to a deterministic per-agent accent color.
    static func resolveAgentColor(_ hex: String?, agentId: String = "default") -> NSColor {
        if let hex {
            let trimmed = hex.trimmingCharacters(in: .whitespacesAndNewlines)
            let digits = trimmed.hasPrefix("#") ? String(trimmed.dropFirst()) : trimmed
            if digits.count == 6, let rgb = UInt32(digits, radix: 16) {
                let r = CGFloat((rgb >> 16) & 0xFF) / 255.0
                let g = CGFloat((rgb >> 8) & 0xFF) / 255.0
                let b = CGFloat(rgb & 0xFF) / 255.0
                return NSColor(calibratedRed: r, green: g, blue: b, alpha: 1.0)
            }
        }
        let palette: [(CGFloat, CGFloat, CGFloat)] = [
            (0.22, 0.56, 0.98),
            (0.55, 0.36, 0.96),
            (0.10, 0.72, 0.54),
            (0.95, 0.52, 0.16),
            (0.90, 0.28, 0.48),
        ]
        let hash = agentId.unicodeScalars.reduce(UInt32(0)) { ($0 &* 31) &+ $1.value }
        let pick = palette[Int(hash) % palette.count]
        return NSColor(calibratedRed: pick.0, green: pick.1, blue: pick.2, alpha: 1.0)
    }

    /// Detect whether the current process should avoid AppKit panel creation (tests, CI, or headless sessions).
    static func isHeadlessEnvironment(
        environment: [String: String] = ProcessInfo.processInfo.environment,
        hasUnlockedGuiSession: Bool? = nil,
        screenCount: Int? = nil
    ) -> Bool {
        if environment["ORSUS_CUA_HEADLESS"] == "1"
            || environment["DSH_CUA_HEADLESS"] == "1"
            || environment["ORSUS_CUA_DISABLE_OVERLAY"] == "1" {
            return true
        }
        if let ci = environment["CI"]?.lowercased(), ci == "1" || ci == "true" {
            return true
        }
        if environment["XCTestConfigurationFilePath"] != nil || environment["SWIFT_TESTING_ENABLED"] != nil {
            return true
        }
        if hasUnlockedGuiSession == false {
            return true
        }
        if let screenCount, screenCount == 0 {
            return true
        }
        return false
    }
}

/// Custom transparent view drawing the target highlight, click ripple, pointer arrow, and agent badge.
@MainActor final class VirtualCursorView: NSView {
    var cursorLocalPoint: CGPoint = .zero
    var highlightLocalRect: CGRect?
    var agentId: String = "default"
    var agentName: String = "Orsus"
    var agentColorHex: String?
    var action: VirtualCursorAction = .idle
    var rippleProgress: CGFloat?

    override var isOpaque: Bool { false }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.clear.setFill()
        dirtyRect.fill()

        guard let context = NSGraphicsContext.current?.cgContext else { return }
        context.saveGState()
        context.setAllowsAntialiasing(true)
        context.setShouldAntialias(true)
        let accent = VirtualCursorGeometry.resolveAgentColor(agentColorHex, agentId: agentId)

        if let highlight = highlightLocalRect, highlight.width > 0, highlight.height > 0 {
            let path = NSBezierPath(roundedRect: highlight, xRadius: 6, yRadius: 6)
            accent.withAlphaComponent(0.14).setFill()
            path.fill()
            accent.withAlphaComponent(0.85).setStroke()
            path.lineWidth = 2
            path.stroke()
        }

        if let progress = rippleProgress, progress >= 0, progress <= 1 {
            let radius = 6.0 + progress * 24.0
            let alpha = max(0.0, (1.0 - progress) * 0.8)
            let ringRect = CGRect(
                x: cursorLocalPoint.x - radius,
                y: cursorLocalPoint.y - radius,
                width: radius * 2,
                height: radius * 2
            )
            let ring = NSBezierPath(ovalIn: ringRect)
            accent.withAlphaComponent(alpha * 0.25).setFill()
            ring.fill()
            accent.withAlphaComponent(alpha).setStroke()
            ring.lineWidth = 2.2
            ring.stroke()
        }

        drawPointer(at: cursorLocalPoint, accent: accent)
        drawAgentBadge(near: cursorLocalPoint, accent: accent)
        context.restoreGState()
    }

    private func drawPointer(at tip: CGPoint, accent: NSColor) {
        // AppKit coordinates have Y increasing upward, so the pointer extends down-right from `tip`.
        let pointer = NSBezierPath()
        pointer.move(to: tip)
        pointer.line(to: CGPoint(x: tip.x, y: tip.y - 19))
        pointer.line(to: CGPoint(x: tip.x + 5.2, y: tip.y - 14.5))
        pointer.line(to: CGPoint(x: tip.x + 9.2, y: tip.y - 21.5))
        pointer.line(to: CGPoint(x: tip.x + 12.2, y: tip.y - 20.0))
        pointer.line(to: CGPoint(x: tip.x + 8.4, y: tip.y - 13.0))
        pointer.line(to: CGPoint(x: tip.x + 14.5, y: tip.y - 12.8))
        pointer.close()

        accent.withAlphaComponent(0.96).setFill()
        pointer.fill()
        NSColor.white.setStroke()
        pointer.lineWidth = 1.6
        pointer.lineJoinStyle = .round
        pointer.stroke()
    }

    private func drawAgentBadge(near tip: CGPoint, accent: NSColor) {
        let label = action.badgeSuffix.map { "\(agentName) · \($0)" } ?? agentName
        let attributes: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 11, weight: .medium),
            .foregroundColor: NSColor.white,
        ]
        let textSize = (label as NSString).size(withAttributes: attributes)
        let pillWidth = min(max(textSize.width + 18, 52), VirtualCursorGeometry.badgeWidth)
        let pillHeight: CGFloat = 22
        let pillRect = CGRect(
            x: tip.x + 16,
            y: tip.y - 28,
            width: pillWidth,
            height: pillHeight
        )
        let pill = NSBezierPath(roundedRect: pillRect, xRadius: pillHeight / 2, yRadius: pillHeight / 2)
        NSColor(calibratedRed: 0.11, green: 0.16, blue: 0.26, alpha: 0.92).setFill()
        pill.fill()
        accent.withAlphaComponent(0.85).setStroke()
        pill.lineWidth = 1.0
        pill.stroke()

        let textRect = CGRect(
            x: pillRect.minX + 9,
            y: pillRect.minY + (pillHeight - textSize.height) / 2,
            width: pillWidth - 18,
            height: textSize.height
        )
        (label as NSString).draw(in: textRect, withAttributes: attributes)
    }
}

/// Non-intrusive macOS synthetic cursor overlay backed by a click-through floating NSPanel.
/// Never moves, warps, or steals the user's physical mouse pointer.
@MainActor final class VirtualCursorOverlay {
    static let shared = VirtualCursorOverlay()

    let headless: Bool
    private let autoHideDelay: TimeInterval
    private var panel: NSPanel?
    private var contentView: VirtualCursorView?
    private var animationTimer: Timer?
    private var hideTimer: Timer?
    private var startPoint: CGPoint = .zero
    private var targetPoint: CGPoint = .zero
    private var animationStart: Date?
    private var rippleStart: Date?

    private(set) var snapshot: VirtualCursorSnapshot
    private(set) var agentSnapshots: [String: VirtualCursorSnapshot] = [:]

    init(headless: Bool? = nil, autoHideDelay: TimeInterval = 2.5) {
        let detectedHeadless: Bool
        if let headless {
            detectedHeadless = headless
        } else {
            let guiSession = NativePlatform.sessionLocked() == false
            let screens = NSApp != nil ? NSScreen.screens.count : 0
            detectedHeadless = VirtualCursorGeometry.isHeadlessEnvironment(
                hasUnlockedGuiSession: guiSession,
                screenCount: screens
            )
        }
        self.headless = detectedHeadless
        self.autoHideDelay = autoHideDelay
        self.snapshot = VirtualCursorSnapshot(
            position: .zero,
            agentId: "default",
            agentName: "Orsus",
            agentColor: nil,
            action: .idle,
            highlightRect: nil,
            visible: false,
            rippleSequence: 0
        )
    }

    /// Create and configure the transparent, borderless, click-through screenSaver-level panel.
    static func configurePanel(_ panel: NSPanel) {
        panel.ignoresMouseEvents = true
        panel.level = .screenSaver
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
    }

    /// Present or update the synthetic cursor at `quartzPoint` (global macOS Quartz points) without moving the hardware mouse.
    func present(
        at quartzPoint: CGPoint,
        action: VirtualCursorAction,
        agentName: String = "Orsus",
        highlightRect: CGRect? = nil,
        agentId: String = "default",
        agentColor: String? = nil
    ) {
        guard quartzPoint.x.isFinite, quartzPoint.y.isFinite else { return }
        let prior = agentSnapshots[agentId] ?? snapshot
        let previousPoint = prior.visible ? prior.position : quartzPoint
        let nextRipple = action.triggersRipple ? prior.rippleSequence &+ 1 : prior.rippleSequence
        let nextSnapshot = VirtualCursorSnapshot(
            position: quartzPoint,
            agentId: agentId,
            agentName: agentName,
            agentColor: agentColor,
            action: action,
            highlightRect: highlightRect,
            visible: true,
            rippleSequence: nextRipple
        )
        snapshot = nextSnapshot
        agentSnapshots[agentId] = nextSnapshot
        guard !headless else { return }
        guard let panel = ensurePanel(), let view = contentView else { return }

        startPoint = previousPoint
        targetPoint = quartzPoint
        animationStart = Date()
        if action.triggersRipple {
            rippleStart = animationStart
        }
        view.agentId = agentId
        view.agentName = agentName
        view.agentColorHex = agentColor
        view.action = action
        renderFrame(at: Date(), panel: panel, view: view)
        panel.orderFrontRegardless()
        startAnimationTimer()
        scheduleAutoHide()
    }

    /// Hide the synthetic cursor overlay cleanly without affecting the active application or focus.
    func hide() {
        animationTimer?.invalidate()
        animationTimer = nil
        hideTimer?.invalidate()
        hideTimer = nil
        snapshot.visible = false
        snapshot.action = .idle
        snapshot.highlightRect = nil
        panel?.orderOut(nil)
    }

    private func ensurePanel() -> NSPanel? {
        guard !headless, NSApp != nil, !NSScreen.screens.isEmpty else { return nil }
        if let existing = panel { return existing }
        let created = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 240, height: 140),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        Self.configurePanel(created)
        let view = VirtualCursorView(frame: created.contentLayoutRect)
        view.autoresizingMask = [.width, .height]
        created.contentView = view
        panel = created
        contentView = view
        return created
    }

    private func startAnimationTimer() {
        animationTimer?.invalidate()
        animationTimer = Timer.scheduledTimer(withTimeInterval: 1.0 / 60.0, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.tick()
            }
        }
    }

    private func tick() {
        guard let panel, let view = contentView, snapshot.visible else {
            animationTimer?.invalidate()
            animationTimer = nil
            return
        }
        let now = Date()
        let moveDone = animationStart.map { now.timeIntervalSince($0) >= 0.16 } ?? true
        let rippleDone = rippleStart.map { now.timeIntervalSince($0) >= 0.34 } ?? true
        renderFrame(at: now, panel: panel, view: view)
        if moveDone && rippleDone {
            animationTimer?.invalidate()
            animationTimer = nil
            rippleStart = nil
            view.rippleProgress = nil
            view.needsDisplay = true
        }
    }

    private func renderFrame(at now: Date, panel: NSPanel, view: VirtualCursorView) {
        let mainHeight = CGDisplayBounds(CGMainDisplayID()).height
        let moveProgress = animationStart.map { min(max(now.timeIntervalSince($0) / 0.16, 0), 1) } ?? 1.0
        let currentQuartz = VirtualCursorGeometry.interpolate(from: startPoint, to: targetPoint, progress: moveProgress)
        let quartzCoverage = VirtualCursorGeometry.coverageQuartzRect(
            for: currentQuartz,
            highlightRect: snapshot.highlightRect
        )
        let panelFrame = VirtualCursorGeometry.appKitRect(quartzCoverage, mainDisplayHeight: mainHeight)
        panel.setFrame(panelFrame, display: false)
        view.frame = NSRect(origin: .zero, size: panelFrame.size)

        let appKitCursor = WindowGeometry.appKitPoint(currentQuartz, mainDisplayHeight: mainHeight)
        view.cursorLocalPoint = CGPoint(
            x: appKitCursor.x - panelFrame.origin.x,
            y: appKitCursor.y - panelFrame.origin.y
        )
        if let highlightQuartz = snapshot.highlightRect {
            let appKitHighlight = VirtualCursorGeometry.appKitRect(highlightQuartz, mainDisplayHeight: mainHeight)
            view.highlightLocalRect = CGRect(
                x: appKitHighlight.origin.x - panelFrame.origin.x,
                y: appKitHighlight.origin.y - panelFrame.origin.y,
                width: appKitHighlight.size.width,
                height: appKitHighlight.size.height
            )
        } else {
            view.highlightLocalRect = nil
        }
        if let rippleStart {
            let elapsed = now.timeIntervalSince(rippleStart)
            view.rippleProgress = elapsed <= 0.34 ? CGFloat(elapsed / 0.34) : nil
        } else {
            view.rippleProgress = nil
        }
        view.needsDisplay = true
    }

    private func scheduleAutoHide() {
        hideTimer?.invalidate()
        guard autoHideDelay > 0 else { return }
        hideTimer = Timer.scheduledTimer(withTimeInterval: autoHideDelay, repeats: false) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.hide()
            }
        }
    }
}

/// Thread-safe bridge letting background SLEventPostToPid and AX workers drive the MainActor overlay without blocking.
final class VirtualCursorBridge: @unchecked Sendable {
    static let shared = VirtualCursorBridge()

    private let lock = NSLock()
    private var identity: AgentCursorIdentity

    init(agentName: String = "Orsus", agentId: String = "default", agentColor: String? = nil) {
        self.identity = AgentCursorIdentity(agentId: agentId, agentName: agentName, agentColor: agentColor)
    }

    /// Update the active Agent cursor identity transmitted from the current native IPC request.
    func setAgentIdentity(_ next: AgentCursorIdentity) {
        lock.withLock { identity = next }
    }

    /// Synchronize the click-through overlay with a background pointer or AX action at Quartz screen coordinates.
    func notify(quartzPoint: CGPoint, action: VirtualCursorAction, highlightRect: CGRect? = nil) {
        let current = lock.withLock { identity }
        Task { @MainActor in
            VirtualCursorOverlay.shared.present(
                at: quartzPoint,
                action: action,
                agentName: current.agentName,
                highlightRect: highlightRect,
                agentId: current.agentId,
                agentColor: current.agentColor
            )
        }
    }

    /// Hide the overlay when a client session disconnects.
    func hide() {
        Task { @MainActor in
            VirtualCursorOverlay.shared.hide()
        }
    }
}
