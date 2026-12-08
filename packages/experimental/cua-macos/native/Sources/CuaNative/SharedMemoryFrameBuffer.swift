// Zero-copy POSIX mmap shared-memory frame buffer for fast CuaNative -> Node frame transfers with graceful fallback.
import Darwin
import Foundation

/// Fixed 32-byte little-endian header placed at the start of an `mmap` frame buffer file.
struct SharedFrameHeader: Sendable, Equatable {
    static let magic: UInt32 = 0x4F525346 // "ORSF"
    static let byteSize: Int = 32

    let sequence: UInt64
    let width: UInt32
    let height: UInt32
    let payloadLength: UInt32
}

/// Result of publishing a captured frame into shared memory or falling back to inline bytes.
struct SharedFrameDescriptor: Sendable, Equatable {
    let path: String
    let sequence: UInt64
    let width: Int
    let height: Int
    let byteLength: Int
    let offset: Int
}

/// POSIX `mmap`-backed single-slot shared-memory frame publisher with automatic cleanup and inline fallback.
final class SharedMemoryFrameBuffer: @unchecked Sendable {
    private let lock = NSLock()
    private let path: String
    private let capacity: Int
    private var fd: Int32 = -1
    private var basePointer: UnsafeMutableRawPointer?
    private var mappedLength: Int = 0
    private var sequence: UInt64 = 0

    init(path: String, capacity: Int = 16 * 1024 * 1024) {
        self.path = path
        self.capacity = max(capacity, 4096)
    }

    deinit {
        close()
    }

    /// Map the backing file lazily and publish `bytes` with header metadata; returns `nil` if `mmap` is unavailable.
    func publish(bytes: Data, width: Int, height: Int) -> SharedFrameDescriptor? {
        lock.withLock {
            guard bytes.count <= capacity else { return nil }
            let totalSize = SharedFrameHeader.byteSize + capacity
            if basePointer == nil {
                let opened = open(path, O_RDWR | O_CREAT, S_IRUSR | S_IWUSR)
                guard opened >= 0 else { return nil }
                if ftruncate(opened, off_t(totalSize)) != 0 {
                    Darwin.close(opened)
                    return nil
                }
                let mapped = mmap(nil, totalSize, PROT_READ | PROT_WRITE, MAP_SHARED, opened, 0)
                if mapped == MAP_FAILED || mapped == nil {
                    Darwin.close(opened)
                    return nil
                }
                fd = opened
                basePointer = mapped
                mappedLength = totalSize
            }
            guard let ptr = basePointer else { return nil }
            sequence &+= 1
            let nextSeq = sequence
            ptr.storeBytes(of: SharedFrameHeader.magic.littleEndian, toByteOffset: 0, as: UInt32.self)
            ptr.storeBytes(of: UInt32(width).littleEndian, toByteOffset: 4, as: UInt32.self)
            ptr.storeBytes(of: UInt32(height).littleEndian, toByteOffset: 8, as: UInt32.self)
            ptr.storeBytes(of: UInt32(bytes.count).littleEndian, toByteOffset: 12, as: UInt32.self)
            ptr.storeBytes(of: nextSeq.littleEndian, toByteOffset: 16, as: UInt64.self)
            bytes.withUnsafeBytes { raw in
                if let src = raw.baseAddress {
                    memcpy(ptr.advanced(by: SharedFrameHeader.byteSize), src, bytes.count)
                }
            }
            return SharedFrameDescriptor(
                path: path,
                sequence: nextSeq,
                width: width,
                height: height,
                byteLength: bytes.count,
                offset: SharedFrameHeader.byteSize
            )
        }
    }

    /// Read back the most recently published frame (used by readers and deterministic tests).
    static func read(from path: String) -> (header: SharedFrameHeader, payload: Data)? {
        let opened = open(path, O_RDONLY)
        guard opened >= 0 else { return nil }
        defer { Darwin.close(opened) }
        var st = stat()
        guard fstat(opened, &st) == 0, st.st_size >= SharedFrameHeader.byteSize else { return nil }
        let fileSize = Int(st.st_size)
        let mapped = mmap(nil, fileSize, PROT_READ, MAP_SHARED, opened, 0)
        guard mapped != MAP_FAILED, let ptr = mapped else { return nil }
        defer { munmap(ptr, fileSize) }
        let magic = UInt32(littleEndian: ptr.load(fromByteOffset: 0, as: UInt32.self))
        guard magic == SharedFrameHeader.magic else { return nil }
        let width = UInt32(littleEndian: ptr.load(fromByteOffset: 4, as: UInt32.self))
        let height = UInt32(littleEndian: ptr.load(fromByteOffset: 8, as: UInt32.self))
        let length = UInt32(littleEndian: ptr.load(fromByteOffset: 12, as: UInt32.self))
        let seq = UInt64(littleEndian: ptr.load(fromByteOffset: 16, as: UInt64.self))
        guard SharedFrameHeader.byteSize + Int(length) <= fileSize else { return nil }
        let payload = Data(bytes: ptr.advanced(by: SharedFrameHeader.byteSize), count: Int(length))
        return (SharedFrameHeader(sequence: seq, width: width, height: height, payloadLength: length), payload)
    }

    /// Unmap and remove the temporary shared-memory backing file.
    func close(unlinkFile: Bool = true) {
        lock.withLock {
            if let ptr = basePointer, mappedLength > 0 {
                munmap(ptr, mappedLength)
            }
            basePointer = nil
            mappedLength = 0
            if fd >= 0 {
                Darwin.close(fd)
                fd = -1
            }
            if unlinkFile {
                unlink(path)
            }
        }
    }
}
