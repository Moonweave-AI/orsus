// Full-display ScreenCaptureKit capture with Orsus PID-tree exclusion, in-memory frame cache for fast zoom crops,
// display enumeration, pointer-display lookup, and display hotplug/reconfiguration tracking.
import Foundation
import AppKit
import CoreGraphics
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

/// Metadata describing one active macOS display in Quartz global logical points.
struct DisplayDescriptor: Sendable, Equatable {
    let id: String
    let displayID: CGDirectDisplayID
    let name: String
    let bounds: WindowBounds
    let scaleFactor: Double
    let primary: Bool

    var json: JSONValue {
        .object([
            "id": .string(id),
            "name": .string(name),
            "bounds": bounds.json,
            "scaleFactor": .number(scaleFactor),
            "primary": .bool(primary),
        ])
    }
}

/// Pure testable window descriptor used to verify PID-based capture exclusion without live WindowServer windows.
struct CaptureWindowDescriptor: Sendable, Equatable {
    let windowID: CGWindowID
    let ownerPID: Int32?
}

/// Cached full-resolution display frame retained in memory for fast zoom crops without recapturing.
struct CachedDisplayFrame: @unchecked Sendable {
    let displayId: String
    let image: CGImage
    let bounds: WindowBounds
    let scaleFactor: Double
    let capturedAtMs: Double
}

/// Encoded display image or crop output ready for JSONL serialization.
struct EncodedDisplayImage: Sendable {
    let mimeType: String
    let bytes: Data
    let width: Int
    let height: Int
}

/// Snapshot of display reconfiguration events observed via `CGDisplayRegisterReconfigurationCallback`.
struct DisplayReconfigurationState: Sendable, Equatable {
    let count: UInt64
    let lastChangedAtMs: Double?
}

private final class DisplayCaptureCompletion: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<CGImage, any Error>?
    private var result: Result<CGImage, NativeFailure>?
    private var cancelled = false
    var isCancelled: Bool { lock.withLock { cancelled } }

    func install(_ continuation: CheckedContinuation<CGImage, any Error>) {
        let existing: Result<CGImage, NativeFailure>? = lock.withLock {
            if let existing = self.result { return existing }
            self.continuation = continuation
            return nil
        }
        if let existing { Self.resume(continuation, existing) }
    }

    func finish(_ result: Result<CGImage, NativeFailure>) {
        let pending: CheckedContinuation<CGImage, any Error>? = lock.withLock {
            guard self.result == nil else { return nil }
            self.result = result
            let pending = self.continuation
            self.continuation = nil
            return pending
        }
        if let pending { Self.resume(pending, result) }
    }

    func cancel() {
        lock.withLock { cancelled = true }
        finish(.failure(NativeFailure(code: "NATIVE_CANCELLED", message: "Display capture cancelled; late frames are discarded")))
    }

    private static func resume(_ continuation: CheckedContinuation<CGImage, any Error>, _ result: Result<CGImage, NativeFailure>) {
        switch result {
        case .success(let image): continuation.resume(returning: image)
        case .failure(let error): continuation.resume(throwing: error)
        }
    }
}

private func displayReconfigurationCallback(
    _ display: CGDirectDisplayID,
    _ flags: CGDisplayChangeSummaryFlags,
    _ userInfo: UnsafeMutableRawPointer?
) {
    guard let userInfo else { return }
    let controller = Unmanaged<DisplayCapture>.fromOpaque(userInfo).takeUnretainedValue()
    controller.handleDisplayReconfiguration(display: display, flags: flags)
}

/// Manages active display discovery, PID-excluding ScreenCaptureKit screenshots, bounded in-memory frame cache,
/// zero-recapture zoom crops, and display reconfiguration tracking.
final class DisplayCapture: @unchecked Sendable {
    private static let encoderQueue = DispatchQueue(label: "orsus.cua.display-encode")
    private let lock = NSLock()
    private var cacheOrder: [String] = []
    private var cachedFrames: [String: CachedDisplayFrame] = [:]
    private var maxCachedFrames: Int = 2
    private var reconfigurationCount: UInt64 = 0
    private var lastReconfiguredAtMs: Double?
    private var registeredCallback = false

    init(registerReconfigurationCallback: Bool = true) {
        if registerReconfigurationCallback {
            let status = CGDisplayRegisterReconfigurationCallback(
                displayReconfigurationCallback,
                Unmanaged.passUnretained(self).toOpaque()
            )
            registeredCallback = (status == .success)
        }
    }

    deinit {
        if registeredCallback {
            CGDisplayRemoveReconfigurationCallback(
                displayReconfigurationCallback,
                Unmanaged.passUnretained(self).toOpaque()
            )
        }
    }

    // MARK: - Pure Testable Helpers

    /// Filter window descriptors whose owning PID belongs to `excludedPids`.
    static func filterExcludedWindows(
        _ windows: [CaptureWindowDescriptor],
        excludedPids: Set<Int32>
    ) -> [CaptureWindowDescriptor] {
        guard !excludedPids.isEmpty else { return [] }
        return windows.filter { descriptor in
            guard let pid = descriptor.ownerPID else { return false }
            return excludedPids.contains(pid)
        }
    }

    /// Filter ScreenCaptureKit windows whose owning application PID belongs to `excludedPids`.
    static func filterExcludedSCWindows(_ windows: [SCWindow], excludedPids: Set<Int32>) -> [SCWindow] {
        guard !excludedPids.isEmpty else { return [] }
        let descriptors = windows.map {
            CaptureWindowDescriptor(windowID: $0.windowID, ownerPID: $0.owningApplication?.processID)
        }
        let excludedIDs = Set(filterExcludedWindows(descriptors, excludedPids: excludedPids).map(\.windowID))
        return windows.filter { excludedIDs.contains($0.windowID) }
    }

    /// Select the display containing `pointer`, falling back to the primary display or first active display.
    static func selectDisplayUnderPointer(
        pointer: CGPoint?,
        displays: [DisplayDescriptor]
    ) -> DisplayDescriptor? {
        if let pointer {
            if let hit = displays.first(where: { display in
                let b = display.bounds
                return pointer.x >= b.x && pointer.x < b.x + b.width
                    && pointer.y >= b.y && pointer.y < b.y + b.height
            }) {
                return hit
            }
        }
        return displays.first(where: \.primary) ?? displays.first
    }

    /// Whether a `CGDisplayChangeSummaryFlags` notification represents a completed display topology or mode change.
    static func isCompletedDisplayChange(_ flags: CGDisplayChangeSummaryFlags) -> Bool {
        guard !flags.contains(.beginConfigurationFlag) else { return false }
        let significant: CGDisplayChangeSummaryFlags = [
            .movedFlag, .setMainFlag, .setModeFlag, .addFlag, .removeFlag,
            .enabledFlag, .disabledFlag, .mirrorFlag, .unMirrorFlag, .desktopShapeChangedFlag,
        ]
        return !flags.intersection(significant).isEmpty
    }

    /// Encode a `CGImage` to PNG, JPEG, or WebP (falling back to PNG if ImageIO lacks a WebP encoder).
    static func encode(_ image: CGImage, format: String, quality: Double) throws -> EncodedDisplayImage {
        let normalizedQuality = min(max(quality / 100.0, 0.01), 1.0)
        let supportedTypes = (CGImageDestinationCopyTypeIdentifiers() as? [String]) ?? []
        let targetUTI: String
        let mimeType: String
        switch format {
        case "jpeg":
            targetUTI = UTType.jpeg.identifier
            mimeType = "image/jpeg"
        case "webp":
            if supportedTypes.contains("org.webmproject.webp") {
                targetUTI = "org.webmproject.webp"
                mimeType = "image/webp"
            } else {
                // ImageIO on macOS decodes WebP natively but may not ship a WebP encoder;
                // emit lossless PNG so the Host encoder converts cleanly to WebP via sharp.
                targetUTI = UTType.png.identifier
                mimeType = "image/png"
            }
        default:
            targetUTI = UTType.png.identifier
            mimeType = "image/png"
        }
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data as CFMutableData, targetUTI as CFString, 1, nil) else {
            throw NativeFailure(code: "NATIVE_ERROR", message: "Cannot create image encoder for \(mimeType)")
        }
        var properties: [CFString: Any] = [:]
        if mimeType == "image/jpeg" || mimeType == "image/webp" {
            properties[kCGImageDestinationLossyCompressionQuality] = normalizedQuality
        }
        CGImageDestinationAddImage(destination, image, properties.isEmpty ? nil : properties as CFDictionary)
        guard CGImageDestinationFinalize(destination) else {
            throw NativeFailure(code: "NATIVE_ERROR", message: "Image encoding failed for \(mimeType)")
        }
        return EncodedDisplayImage(mimeType: mimeType, bytes: Data(referencing: data), width: image.width, height: image.height)
    }

    /// Crop a `CGImage` to an integer pixel rectangle validated within image bounds.
    static func cropImage(_ image: CGImage, rect: CGRect) throws -> CGImage {
        let imageRect = CGRect(x: 0, y: 0, width: image.width, height: image.height)
        let quantized = CGRect(
            x: rect.origin.x.rounded(.down),
            y: rect.origin.y.rounded(.down),
            width: rect.size.width.rounded(.up),
            height: rect.size.height.rounded(.up)
        )
        let clipped = quantized.intersection(imageRect)
        guard !clipped.isNull, clipped.width >= 1, clipped.height >= 1 else {
            throw NativeFailure(code: "INVALID_ARGUMENT", message: "Crop rectangle lies outside the cached frame bounds")
        }
        guard let cropped = image.cropping(to: clipped) else {
            throw NativeFailure(code: "NATIVE_ERROR", message: "CoreGraphics failed to crop cached frame")
        }
        return cropped
    }

    // MARK: - Display Discovery & Reconfiguration

    /// Collect display human-readable names and backing scale factors from `NSScreen` on `@MainActor`.
    @MainActor static func screenMetadata() -> [CGDirectDisplayID: (name: String, scale: Double)] {
        var result: [CGDirectDisplayID: (String, Double)] = [:]
        for screen in NSScreen.screens {
            guard let number = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber else { continue }
            let id = CGDirectDisplayID(number.uint32Value)
            result[id] = (screen.localizedName, max(1.0, Double(screen.backingScaleFactor)))
        }
        return result
    }

    /// Enumerate currently active macOS displays in Quartz global coordinates.
    func listDisplays(screenMeta: [CGDirectDisplayID: (name: String, scale: Double)]) -> [DisplayDescriptor] {
        var count: UInt32 = 0
        guard CGGetActiveDisplayList(0, nil, &count) == .success, count > 0 else { return [] }
        var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
        guard CGGetActiveDisplayList(count, &ids, &count) == .success else { return [] }
        let mainID = CGMainDisplayID()
        return ids.prefix(Int(count)).map { displayID in
            let rect = CGDisplayBounds(displayID)
            let meta = screenMeta[displayID]
            let scale: Double
            if let metaScale = meta?.scale, metaScale.isFinite, metaScale >= 1.0 {
                scale = metaScale
            } else if let mode = CGDisplayCopyDisplayMode(displayID), mode.width > 0 {
                scale = max(1.0, Double(mode.pixelWidth) / Double(mode.width))
            } else {
                scale = 1.0
            }
            let name = meta?.name ?? (displayID == mainID ? "Main Display" : "Display \(displayID)")
            return DisplayDescriptor(
                id: String(displayID),
                displayID: displayID,
                name: name,
                bounds: WindowBounds(x: rect.origin.x, y: rect.origin.y, width: rect.size.width, height: rect.size.height),
                scaleFactor: scale,
                primary: displayID == mainID
            )
        }
    }

    /// Return the active display under the current pointer position, along with pointer location and reconfiguration count.
    func displayUnderPointer(screenMeta: [CGDirectDisplayID: (name: String, scale: Double)]) -> JSONValue {
        let displays = listDisplays(screenMeta: screenMeta)
        let pointer = CGEvent(source: nil)?.location
        let selected = Self.selectDisplayUnderPointer(pointer: pointer, displays: displays)
        let state = reconfigurationState()
        return .object([
            "display": selected?.json ?? .null,
            "pointer": pointer.map { .object(["x": .number(Double($0.x)), "y": .number(Double($0.y))]) } ?? .null,
            "reconfigurationCount": .number(Double(state.count)),
        ])
    }

    /// Handle a CoreGraphics display reconfiguration event and invalidate cached display frames.
    func handleDisplayReconfiguration(display _: CGDirectDisplayID, flags: CGDisplayChangeSummaryFlags) {
        guard Self.isCompletedDisplayChange(flags) else { return }
        let nowMs = Date().timeIntervalSince1970 * 1000.0
        lock.withLock {
            reconfigurationCount &+= 1
            lastReconfiguredAtMs = nowMs
            cachedFrames.removeAll()
            cacheOrder.removeAll()
        }
    }

    /// Read the current display reconfiguration counter and timestamp.
    func reconfigurationState() -> DisplayReconfigurationState {
        lock.withLock {
            DisplayReconfigurationState(count: reconfigurationCount, lastChangedAtMs: lastReconfiguredAtMs)
        }
    }

    // MARK: - Frame Cache & Zero-Recapture Crop

    /// Store a full-resolution `CGImage` in the bounded per-display cache.
    func cacheFrame(_ frame: CachedDisplayFrame, limit: Int) {
        let boundedLimit = max(1, limit)
        lock.withLock {
            maxCachedFrames = boundedLimit
            cachedFrames[frame.displayId] = frame
            cacheOrder.removeAll(where: { $0 == frame.displayId })
            cacheOrder.append(frame.displayId)
            while cacheOrder.count > maxCachedFrames {
                let evicted = cacheOrder.removeFirst()
                cachedFrames.removeValue(forKey: evicted)
            }
        }
    }

    /// Retrieve a cached full-resolution frame by display id (or the most recently cached display when omitted).
    func cachedFrame(displayId: String?) -> CachedDisplayFrame? {
        lock.withLock {
            if let displayId { return cachedFrames[displayId] }
            guard let latest = cacheOrder.last else { return nil }
            return cachedFrames[latest]
        }
    }

    /// Crop a region from the latest cached full-resolution frame without triggering a new ScreenCaptureKit capture.
    func cropLastFrame(
        displayId: String?,
        x: Double,
        y: Double,
        width: Double,
        height: Double,
        coordinateSpace: String,
        format: String,
        quality: Double
    ) throws -> JSONValue {
        guard let cached = cachedFrame(displayId: displayId) else {
            throw NativeFailure(code: "FRAME_NOT_CACHED", message: "No cached display frame is available; capture a display frame before cropping")
        }
        let scale = coordinateSpace == "display-points" ? cached.scaleFactor : 1.0
        let cropRect = CGRect(x: x * scale, y: y * scale, width: width * scale, height: height * scale)
        let cropped = try Self.cropImage(cached.image, rect: cropRect)
        let encoded = try autoreleasepool { try Self.encode(cropped, format: format, quality: quality) }
        return .object([
            "displayId": .string(cached.displayId),
            "mimeType": .string(encoded.mimeType),
            "data": .string(encoded.bytes.base64EncodedString()),
            "pixelWidth": .number(Double(encoded.width)),
            "pixelHeight": .number(Double(encoded.height)),
            "scaleFactor": .number(cached.scaleFactor),
            "cropRect": .object([
                "x": .number(cropRect.origin.x),
                "y": .number(cropRect.origin.y),
                "width": .number(Double(encoded.width)),
                "height": .number(Double(encoded.height)),
            ]),
        ])
    }

    // MARK: - Live ScreenCaptureKit Full-Display Capture

    /// Capture one full-display frame excluding every window owned by `excludedPids`, cache the full-res `CGImage`,
    /// and return encoded bytes with display geometry.
    func captureDisplay(
        requestedDisplayId: String?,
        excludedPids: Set<Int32>,
        format: String,
        quality: Double,
        maxCachedFrames: Int,
        screenMeta: [CGDirectDisplayID: (name: String, scale: Double)],
        cancellation: CancellationLatch
    ) async throws -> JSONValue {
        try cancellation.check()
        try NativePlatform.requireScreenRecording()
        let displays = listDisplays(screenMeta: screenMeta)
        let targetDisplay: DisplayDescriptor
        if let requestedDisplayId {
            guard let found = displays.first(where: { $0.id == requestedDisplayId }) else {
                throw NativeFailure(code: "DISPLAY_NOT_FOUND", message: "Display \(requestedDisplayId) is not attached")
            }
            targetDisplay = found
        } else {
            let pointer = CGEvent(source: nil)?.location
            guard let fallback = Self.selectDisplayUnderPointer(pointer: pointer, displays: displays) else {
                throw NativeFailure(code: "DISPLAY_UNAVAILABLE", message: "No active display is available for capture")
            }
            targetDisplay = fallback
        }

        let (image, excludedCount) = try await captureCGImage(
            display: targetDisplay,
            excludedPids: excludedPids,
            cancellation: cancellation
        )
        let capturedAtMs = Date().timeIntervalSince1970 * 1000.0
        cacheFrame(
            CachedDisplayFrame(
                displayId: targetDisplay.id,
                image: image,
                bounds: targetDisplay.bounds,
                scaleFactor: targetDisplay.scaleFactor,
                capturedAtMs: capturedAtMs
            ),
            limit: maxCachedFrames
        )

        let encoded: EncodedDisplayImage = try await withCheckedThrowingContinuation { continuation in
            Self.encoderQueue.async {
                do {
                    try cancellation.check()
                    let output = try autoreleasepool { try Self.encode(image, format: format, quality: quality) }
                    try cancellation.check()
                    continuation.resume(returning: output)
                } catch let failure as NativeFailure {
                    continuation.resume(throwing: failure)
                } catch {
                    continuation.resume(throwing: NativeFailure(code: "NATIVE_ERROR", message: error.localizedDescription))
                }
            }
        }

        let reconfig = reconfigurationState()
        return .object([
            "displayId": .string(targetDisplay.id),
            "mimeType": .string(encoded.mimeType),
            "data": .string(encoded.bytes.base64EncodedString()),
            "pixelWidth": .number(Double(encoded.width)),
            "pixelHeight": .number(Double(encoded.height)),
            "scaleFactor": .number(targetDisplay.scaleFactor),
            "bounds": targetDisplay.bounds.json,
            "coordinateSpace": .string("display-points"),
            "excludedWindowCount": .number(Double(excludedCount)),
            "capturedAt": .number(capturedAtMs),
            "reconfigurationCount": .number(Double(reconfig.count)),
        ])
    }

    private func captureCGImage(
        display: DisplayDescriptor,
        excludedPids: Set<Int32>,
        cancellation: CancellationLatch
    ) async throws -> (CGImage, Int) {
        let excludedBox = ExcludedCountBox()
        let completion = DisplayCaptureCompletion()
        let image: CGImage = try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                completion.install(continuation)
                do { try cancellation.check() } catch {
                    completion.finish(.failure(NativeFailure(code: "NATIVE_CANCELLED", message: "Display capture cancelled")))
                    return
                }
                SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: false) { content, error in
                    if completion.isCancelled {
                        completion.finish(.failure(NativeFailure(code: "NATIVE_CANCELLED", message: "Display capture cancelled")))
                        return
                    }
                    guard let content else {
                        let code = CGPreflightScreenCaptureAccess() ? "NATIVE_ERROR" : "PERMISSION_DENIED"
                        completion.finish(.failure(NativeFailure(code: code, message: error?.localizedDescription ?? "Failed to read shareable content")))
                        return
                    }
                    guard let scDisplay = content.displays.first(where: { $0.displayID == display.displayID }) else {
                        completion.finish(.failure(NativeFailure(code: "DISPLAY_NOT_FOUND", message: "Display \(display.id) disappeared before capture")))
                        return
                    }
                    let excludedWindows = Self.filterExcludedSCWindows(content.windows, excludedPids: excludedPids)
                    excludedBox.set(excludedWindows.count)
                    let filter = SCContentFilter(display: scDisplay, excludingWindows: excludedWindows)
                    let configuration = SCStreamConfiguration()
                    let pixelsWide = max(1, Int((display.bounds.width * display.scaleFactor).rounded()))
                    let pixelsHigh = max(1, Int((display.bounds.height * display.scaleFactor).rounded()))
                    configuration.width = pixelsWide
                    configuration.height = pixelsHigh
                    configuration.showsCursor = false
                    SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration) { cgImage, captureError in
                        if completion.isCancelled {
                            completion.finish(.failure(NativeFailure(code: "NATIVE_CANCELLED", message: "Display capture cancelled")))
                            return
                        }
                        guard let cgImage else {
                            let code = CGPreflightScreenCaptureAccess() ? "NATIVE_ERROR" : "PERMISSION_DENIED"
                            completion.finish(.failure(NativeFailure(code: code, message: captureError?.localizedDescription ?? "Display screenshot returned no image")))
                            return
                        }
                        completion.finish(.success(cgImage))
                    }
                }
            }
        } onCancel: {
            completion.cancel()
        }
        return (image, excludedBox.get())
    }
}

private final class ExcludedCountBox: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0
    func set(_ value: Int) { lock.withLock { count = value } }
    func get() -> Int { lock.withLock { count } }
}
