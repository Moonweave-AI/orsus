// Verify VirtualCursorOverlay geometry, click-through NSPanel settings, and headless fallback.
import AppKit
import CoreGraphics
import Testing
@testable import CuaNative

@Test func interpolationUsesSmoothEaseOutBounds() {
    let start = CGPoint(x: 10, y: 20)
    let end = CGPoint(x: 110, y: 220)
    let atZero = VirtualCursorGeometry.interpolate(from: start, to: end, progress: 0)
    let atHalf = VirtualCursorGeometry.interpolate(from: start, to: end, progress: 0.5)
    let atOne = VirtualCursorGeometry.interpolate(from: start, to: end, progress: 1)

    #expect(atZero == start)
    #expect(atOne == end)
    // Cubic ease-out at t=0.5 is 1 - 0.125 = 0.875.
    #expect(abs(atHalf.x - 97.5) < 1e-6)
    #expect(abs(atHalf.y - 195.0) < 1e-6)
}

@Test func quartzRectConvertsToAppKitBottomLeftCoordinates() {
    let quartz = CGRect(x: 100, y: 50, width: 200, height: 80)
    let appKit = VirtualCursorGeometry.appKitRect(quartz, mainDisplayHeight: 900)
    #expect(appKit == CGRect(x: 100, y: 770, width: 200, height: 80))
}

@Test func coverageRectIncludesCursorAndHighlight() {
    let cursor = CGPoint(x: 300, y: 200)
    let highlight = CGRect(x: 500, y: 400, width: 120, height: 40)
    let coverage = VirtualCursorGeometry.coverageQuartzRect(for: cursor, highlightRect: highlight)
    #expect(coverage.contains(cursor))
    #expect(coverage.contains(highlight))
}

@Test func headlessEnvironmentDetectionHonorsEnvFlagsAndMissingScreens() {
    #expect(VirtualCursorGeometry.isHeadlessEnvironment(environment: ["ORSUS_CUA_HEADLESS": "1"]))
    #expect(VirtualCursorGeometry.isHeadlessEnvironment(environment: ["CI": "true"]))
    #expect(VirtualCursorGeometry.isHeadlessEnvironment(environment: [:], hasUnlockedGuiSession: false, screenCount: 1))
    #expect(VirtualCursorGeometry.isHeadlessEnvironment(environment: [:], hasUnlockedGuiSession: true, screenCount: 0))
    #expect(!VirtualCursorGeometry.isHeadlessEnvironment(environment: [:], hasUnlockedGuiSession: true, screenCount: 1))
}

@MainActor @Test func headlessOverlayTracksPositionRippleAndHideWithoutWindowServer() {
    let overlay = VirtualCursorOverlay(headless: true, autoHideDelay: 0)
    #expect(overlay.headless)
    #expect(!overlay.snapshot.visible)

    let highlight = CGRect(x: 40, y: 50, width: 120, height: 32)
    overlay.present(at: CGPoint(x: 100, y: 66), action: .click, agentName: "Orsus", highlightRect: highlight)
    #expect(overlay.snapshot.visible)
    #expect(overlay.snapshot.position == CGPoint(x: 100, y: 66))
    #expect(overlay.snapshot.action == .click)
    #expect(overlay.snapshot.highlightRect == highlight)
    #expect(overlay.snapshot.rippleSequence == 1)

    overlay.present(at: CGPoint(x: 200, y: 120), action: .move, agentName: "Researcher")
    #expect(overlay.snapshot.rippleSequence == 1)
    #expect(overlay.snapshot.agentName == "Researcher")

    overlay.hide()
    #expect(!overlay.snapshot.visible)
    #expect(overlay.snapshot.action == .idle)
    #expect(overlay.snapshot.highlightRect == nil)
}
