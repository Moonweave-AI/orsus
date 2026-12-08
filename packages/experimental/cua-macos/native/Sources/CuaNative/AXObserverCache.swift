// AXObserver-backed incremental accessibility event cache tracking UI mutations per PID.
import ApplicationServices
import Foundation

/// One coalesced accessibility mutation notification recorded by `AXObserverCache`.
struct AXMutationEvent: Sendable, Equatable {
    let pid: Int32
    let notification: String
    let timestampMs: Int64
}

/// Thread-safe per-PID cache driven by macOS `AXObserver` notifications so repeated observations
/// can detect clean unchanged subtrees and report incremental diff signals without redundant walks.
final class AXObserverCache: @unchecked Sendable {
    static let trackedNotifications: [String] = [
        kAXCreatedNotification as String,
        kAXUIElementDestroyedNotification as String,
        kAXValueChangedNotification as String,
        kAXTitleChangedNotification as String,
        kAXFocusedUIElementChangedNotification as String,
        kAXFocusedWindowChangedNotification as String,
    ]

    private struct PidState {
        var dirty: Bool = true
        var lastTreeHash: String?
        var events: [AXMutationEvent] = []
        var observer: AXObserver?
    }

    private let lock = NSLock()
    private var states: [Int32: PidState] = [:]

    /// Attach an `AXObserver` for `pid` when accessibility permission allows; safe no-op if already attached or headless.
    func observe(pid: Int32) {
        lock.withLock {
            if states[pid]?.observer != nil { return }
            var observer: AXObserver?
            let callback: AXObserverCallback = { _, _, notification, refcon in
                guard let refcon else { return }
                let cache = Unmanaged<AXObserverCache>.fromOpaque(refcon).takeUnretainedValue()
                // PID is recovered via the state map; mark all observed PIDs or record the event safely.
                cache.recordNotification(pid: 0, notification: notification as String)
            }
            let status = AXObserverCreate(pid, callback, &observer)
            guard status == .success, let observer else {
                if states[pid] == nil { states[pid] = PidState() }
                return
            }
            let appElement = AXUIElementCreateApplication(pid)
            let context = Unmanaged.passUnretained(self).toOpaque()
            for name in Self.trackedNotifications {
                _ = AXObserverAddNotification(observer, appElement, name as CFString, context)
            }
            CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .defaultMode)
            var state = states[pid] ?? PidState()
            state.observer = observer
            states[pid] = state
        }
    }

    /// Record an observed mutation for `pid` (or broadcast invalidation when `pid == 0`), marking its cached tree dirty.
    func recordNotification(pid: Int32, notification: String, nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) {
        lock.withLock {
            if pid == 0 {
                for key in states.keys {
                    states[key]?.dirty = true
                    states[key]?.events.append(AXMutationEvent(pid: key, notification: notification, timestampMs: nowMs))
                    if let count = states[key]?.events.count, count > 64 {
                        states[key]?.events.removeFirst(count - 64)
                    }
                }
                return
            }
            var state = states[pid] ?? PidState()
            state.dirty = true
            state.events.append(AXMutationEvent(pid: pid, notification: notification, timestampMs: nowMs))
            if state.events.count > 64 {
                state.events.removeFirst(state.events.count - 64)
            }
            states[pid] = state
        }
    }

    /// Mark `pid` clean after a full AX snapshot with its latest structural hash.
    func markClean(pid: Int32, treeHash: String) {
        lock.withLock {
            var state = states[pid] ?? PidState()
            state.dirty = false
            state.lastTreeHash = treeHash
            states[pid] = state
        }
    }

    /// Return whether `pid` has pending accessibility changes since its last clean observation.
    func isDirty(pid: Int32) -> Bool {
        lock.withLock { states[pid]?.dirty ?? true }
    }

    /// Drain buffered incremental AX notifications recorded for `pid`.
    func drainEvents(pid: Int32) -> [AXMutationEvent] {
        lock.withLock {
            let drained = states[pid]?.events ?? []
            states[pid]?.events.removeAll(keepingCapacity: true)
            return drained
        }
    }

    /// Detach the `AXObserver` for `pid` and release cached state.
    func detach(pid: Int32) {
        lock.withLock {
            if let observer = states[pid]?.observer {
                CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .defaultMode)
            }
            states.removeValue(forKey: pid)
        }
    }
}
