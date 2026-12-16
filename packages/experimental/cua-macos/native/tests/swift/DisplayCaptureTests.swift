// Deterministic tests for display enumeration, PID-tree capture exclusion, zero-pixel Orsus verification,
// zero-recapture zoom crops from the in-memory frame cache, and display reconfiguration tracking.
import CoreGraphics
import Foundation
import ImageIO
import Testing
@testable import CuaNative

private struct FixtureLayer {
    let windowID: CGWindowID
    let ownerPID: Int32
    let rect: CGRect
    let red: UInt8
    let green: UInt8
    let blue: UInt8
}

private func renderFixtureScene(width: Int, height: Int, layers: [FixtureLayer], excludedPids: Set<Int32>) throws -> CGImage {
    let descriptors = layers.map { CaptureWindowDescriptor(windowID: $0.windowID, ownerPID: $0.ownerPID) }
    let excludedIDs = Set(DisplayCapture.filterExcludedWindows(descriptors, excludedPids: excludedPids).map(\.windowID))
    let visible = layers.filter { !excludedIDs.contains($0.windowID) }

    let colorSpace = CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue
    guard let context = CGContext(
        data: nil,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: width * 4,
        space: colorSpace,
        bitmapInfo: bitmapInfo
    ) else {
        throw NativeFailure(code: "NATIVE_ERROR", message: "Failed to create fixture CGContext")
    }
    // Background desktop blue (#104080)
    context.setFillColor(red: 16.0 / 255.0, green: 64.0 / 255.0, blue: 128.0 / 255.0, alpha: 1.0)
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))

    for layer in visible {
        context.setFillColor(
            red: CGFloat(layer.red) / 255.0,
            green: CGFloat(layer.green) / 255.0,
            blue: CGFloat(layer.blue) / 255.0,
            alpha: 1.0
        )
        context.fill(layer.rect)
    }

    guard let image = context.makeImage() else {
        throw NativeFailure(code: "NATIVE_ERROR", message: "Failed to materialize fixture CGImage")
    }
    return image
}

private func decodeRGBA(_ data: Data) throws -> (width: Int, height: Int, pixels: [UInt8]) {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
          let cgImage = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
        throw NativeFailure(code: "NATIVE_ERROR", message: "Failed to decode encoded image bytes")
    }
    let width = cgImage.width
    let height = cgImage.height
    var bytes = [UInt8](repeating: 0, count: width * height * 4)
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue
    let drawn = bytes.withUnsafeMutableBytes { raw -> Bool in
        guard let ctx = CGContext(
            data: raw.baseAddress,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: colorSpace,
            bitmapInfo: bitmapInfo
        ) else { return false }
        ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))
        return true
    }
    guard drawn else { throw NativeFailure(code: "NATIVE_ERROR", message: "Failed to rasterize decoded image") }
    return (width, height, bytes)
}

@Test func filtersEntireOrsusElectronPidTreeOutOfWindowList() {
    let windows: [CaptureWindowDescriptor] = [
        CaptureWindowDescriptor(windowID: 1, ownerPID: 100), // Normal app
        CaptureWindowDescriptor(windowID: 2, ownerPID: 500), // Orsus Electron main
        CaptureWindowDescriptor(windowID: 3, ownerPID: 501), // Orsus Host child
        CaptureWindowDescriptor(windowID: 4, ownerPID: 502), // Orsus Renderer overlay
        CaptureWindowDescriptor(windowID: 5, ownerPID: 503), // Orsus GPU/helper
        CaptureWindowDescriptor(windowID: 6, ownerPID: 200), // Another user app
        CaptureWindowDescriptor(windowID: 7, ownerPID: nil), // Window without owner PID
    ]
    let excluded = DisplayCapture.filterExcludedWindows(windows, excludedPids: [500, 501, 502, 503])
    #expect(excluded.map(\.windowID) == [2, 3, 4, 5])
}

@Test func excludedOrsusWindowsProduceZeroPixelsInCapturedOutput() throws {
    let layers: [FixtureLayer] = [
        // Normal user app window (green #20A040)
        FixtureLayer(windowID: 10, ownerPID: 100, rect: CGRect(x: 4, y: 4, width: 24, height: 24), red: 32, green: 160, blue: 64),
        // Orsus Electron bar overlay (magenta #FF00FF)
        FixtureLayer(windowID: 11, ownerPID: 500, rect: CGRect(x: 0, y: 0, width: 64, height: 12), red: 255, green: 0, blue: 255),
        // Orsus renderer panel (yellow #FFFF00)
        FixtureLayer(windowID: 12, ownerPID: 502, rect: CGRect(x: 32, y: 20, width: 28, height: 36), red: 255, green: 255, blue: 0),
    ]

    let image = try renderFixtureScene(width: 64, height: 64, layers: layers, excludedPids: [500, 501, 502])
    let encoded = try DisplayCapture.encode(image, format: "png", quality: 100)
    #expect(encoded.mimeType == "image/png")
    let decoded = try decodeRGBA(encoded.bytes)
    #expect(decoded.width == 64)
    #expect(decoded.height == 64)

    var orsusPixels = 0
    var userAppPixels = 0
    for offset in stride(from: 0, to: decoded.pixels.count, by: 4) {
        let r = decoded.pixels[offset]
        let g = decoded.pixels[offset + 1]
        let b = decoded.pixels[offset + 2]
        if (r == 255 && g == 0 && b == 255) || (r == 255 && g == 255 && b == 0) {
            orsusPixels += 1
        }
        if r == 32 && g == 160 && b == 64 {
            userAppPixels += 1
        }
    }
    #expect(orsusPixels == 0)
    #expect(userAppPixels == 24 * 24)
}

@Test func cropsCachedFullResolutionFrameWithoutRecapturing() throws {
    let capture = DisplayCapture(registerReconfigurationCallback: false)
    // Missing cache fails loudly with FRAME_NOT_CACHED
    do {
        _ = try capture.cropLastFrame(displayId: "1", x: 0, y: 0, width: 10, height: 10, coordinateSpace: "pixels", format: "png", quality: 90)
        Issue.record("Expected FRAME_NOT_CACHED before any frame was cached")
    } catch let error as NativeFailure {
        #expect(error.code == "FRAME_NOT_CACHED")
    }

    // Build a 100x80 image where right half (x >= 50) is red (#E02020) and left half is background blue (#104080).
    let layers: [FixtureLayer] = [
        FixtureLayer(windowID: 1, ownerPID: 10, rect: CGRect(x: 50, y: 0, width: 50, height: 80), red: 224, green: 32, blue: 32),
    ]
    let fullImage = try renderFixtureScene(width: 100, height: 80, layers: layers, excludedPids: [])
    capture.cacheFrame(
        CachedDisplayFrame(
            displayId: "1",
            image: fullImage,
            bounds: WindowBounds(x: 0, y: 0, width: 50, height: 40),
            scaleFactor: 2.0,
            capturedAtMs: 1_700_000_000_000
        ),
        limit: 2
    )

    // Crop in display-points (x: 30, y: 10, w: 15, h: 15) -> pixels (60, 20, 30, 30), fully inside red half.
    let croppedJSON = try capture.cropLastFrame(
        displayId: "1",
        x: 30,
        y: 10,
        width: 15,
        height: 15,
        coordinateSpace: "display-points",
        format: "png",
        quality: 100
    )
    #expect(croppedJSON["displayId"] == .string("1"))
    #expect(croppedJSON["pixelWidth"] == .number(30))
    #expect(croppedJSON["pixelHeight"] == .number(30))
    let b64 = try #require(croppedJSON["data"].string)
    let bytes = try #require(Data(base64Encoded: b64))
    let decoded = try decodeRGBA(bytes)
    #expect(decoded.width == 30)
    #expect(decoded.height == 30)
    #expect(decoded.pixels[0] == 224)
    #expect(decoded.pixels[1] == 32)
    #expect(decoded.pixels[2] == 32)

    // JPEG encoding works too.
    let jpegJSON = try capture.cropLastFrame(
        displayId: nil,
        x: 0,
        y: 0,
        width: 20,
        height: 20,
        coordinateSpace: "pixels",
        format: "jpeg",
        quality: 85
    )
    #expect(jpegJSON["mimeType"] == .string("image/jpeg"))
    #expect(jpegJSON["pixelWidth"] == .number(20))
    #expect(jpegJSON["pixelHeight"] == .number(20))
}

@Test func resolvesDisplayUnderPointerAcrossMultiDisplayBoundsAndFallback() {
    let displays = [
        DisplayDescriptor(id: "1", displayID: 1, name: "Built-in", bounds: WindowBounds(x: 0, y: 0, width: 1512, height: 982), scaleFactor: 2, primary: true),
        DisplayDescriptor(id: "2", displayID: 2, name: "External Left", bounds: WindowBounds(x: -1920, y: 0, width: 1920, height: 1080), scaleFactor: 1, primary: false),
    ]
    #expect(DisplayCapture.selectDisplayUnderPointer(pointer: CGPoint(x: -500, y: 400), displays: displays)?.id == "2")
    #expect(DisplayCapture.selectDisplayUnderPointer(pointer: CGPoint(x: 100, y: 100), displays: displays)?.id == "1")
    #expect(DisplayCapture.selectDisplayUnderPointer(pointer: CGPoint(x: 9999, y: 9999), displays: displays)?.id == "1")
    #expect(DisplayCapture.selectDisplayUnderPointer(pointer: nil, displays: displays)?.id == "1")
}

@Test func tracksDisplayReconfigurationsAndInvalidatesCachedFrames() throws {
    let capture = DisplayCapture(registerReconfigurationCallback: false)
    let image = try renderFixtureScene(width: 16, height: 16, layers: [], excludedPids: [])
    capture.cacheFrame(
        CachedDisplayFrame(displayId: "1", image: image, bounds: WindowBounds(x: 0, y: 0, width: 16, height: 16), scaleFactor: 1, capturedAtMs: 1),
        limit: 2
    )
    #expect(capture.cachedFrame(displayId: "1") != nil)

    // Begin flag does not increment or clear cache.
    capture.handleDisplayReconfiguration(display: 1, flags: [.beginConfigurationFlag, .setModeFlag])
    #expect(capture.reconfigurationState().count == 0)
    #expect(capture.cachedFrame(displayId: "1") != nil)

    // Completed topology/mode change increments counter and clears stale cached frames.
    capture.handleDisplayReconfiguration(display: 1, flags: [.setModeFlag])
    let state = capture.reconfigurationState()
    #expect(state.count == 1)
    #expect(state.lastChangedAtMs != nil)
    #expect(capture.cachedFrame(displayId: "1") == nil)
}
