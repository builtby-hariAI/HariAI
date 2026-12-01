// Built by Hari - MIT License
#if canImport(MapKit) && canImport(CoreLocation)
import Foundation
import MapKit
import CoreLocation

/// Drive time from MKDirections.calculateETA: automobile, leaving now. No API key. Fixed street addresses are
/// geocoded with CLGeocoder, which does not need the location permission (that is only for the device position,
/// which this never reads). Addresses come from the device-only settings store and are never logged.
/// Wrap it in `CachedCommuteSource` so the map service is asked at most once per 5 minutes.
public final class MapKitCommuteSource: CommuteSource, @unchecked Sendable {
    private let store: CommuteSettingsStore
    private let lock = NSLock()
    private var resolved: (origin: String, destination: String, from: MKMapItem, to: MKMapItem)?

    public init(store: CommuteSettingsStore) { self.store = store }

    public func current() async -> CommuteETA {
        let s = store.load()
        guard s.isConfigured else { return .none }
        guard let (from, to) = await items(for: s) else { return .none }

        let now = Date()
        guard let expected = await eta(from, to, departure: now) else { return .none }
        // Typical traffic: the same trip on the next weekday at the same clock time.
        let typical = await eta(from, to, departure: CommuteTypical.nextWeekday(after: now))
        return CommuteETA(minutes: Int((expected / 60).rounded()),
                          typicalMinutes: typical.map { Int(($0 / 60).rounded()) },
                          delayText: nil, updatedAt: now)
    }

    private func eta(_ from: MKMapItem, _ to: MKMapItem, departure: Date) async -> TimeInterval? {
        let req = MKDirections.Request()
        req.source = from; req.destination = to
        req.transportType = .automobile
        req.departureDate = departure
        do {
            let r = try await MKDirections(request: req).calculateETA()
            return r.expectedTravelTime > 0 ? r.expectedTravelTime : nil
        } catch { return nil }   // deliberately not logged: the error text can carry the address
    }

    private func cachedItems(_ s: CommuteSettings) -> (MKMapItem, MKMapItem)? {
        lock.lock(); defer { lock.unlock() }
        if let r = resolved, r.origin == s.origin, r.destination == s.destination { return (r.from, r.to) }
        return nil
    }

    private func remember(_ s: CommuteSettings, _ from: MKMapItem, _ to: MKMapItem) {
        lock.lock(); defer { lock.unlock() }
        resolved = (s.origin, s.destination, from, to)
    }

    private func items(for s: CommuteSettings) async -> (MKMapItem, MKMapItem)? {
        if let c = cachedItems(s) { return c }
        guard let a = await geocode(s.origin), let b = await geocode(s.destination) else { return nil }
        let from = MKMapItem(placemark: MKPlacemark(placemark: a))
        let to = MKMapItem(placemark: MKPlacemark(placemark: b))
        remember(s, from, to)
        return (from, to)
    }

    private func geocode(_ address: String) async -> CLPlacemark? {
        let job = GeocodeJob()
        return await withTaskCancellationHandler {
            await job.run(address)
        } onCancel: {
            job.cancel()
        }
    }
}

/// One geocode request. Holds the CLGeocoder until its callback has run (a temporary one can be freed early,
/// which cancels the request), and resumes the continuation exactly once: on the callback, on cancel, or
/// straight away if cancelled before it started.
private final class GeocodeJob: @unchecked Sendable {
    private let geocoder = CLGeocoder()
    private let lock = NSLock()
    private var cont: CheckedContinuation<CLPlacemark?, Never>?
    private var finished = false
    private var cancelled = false

    func run(_ address: String) async -> CLPlacemark? {
        await withCheckedContinuation { (c: CheckedContinuation<CLPlacemark?, Never>) in
            lock.lock()
            if cancelled { finished = true; lock.unlock(); c.resume(returning: nil); return }
            cont = c
            lock.unlock()
            // `self` is captured, so the geocoder lives until the callback fires.
            geocoder.geocodeAddressString(address) { [self] marks, _ in finish(marks?.first) }
        }
    }

    func cancel() {
        lock.lock(); cancelled = true; lock.unlock()
        geocoder.cancelGeocode()   // the callback then fires with an error and finishes the job
        finish(nil)                // and if it never does, resume here; finish() is a no-op the second time
    }

    private func finish(_ p: CLPlacemark?) {
        lock.lock()
        if finished { lock.unlock(); return }
        finished = true
        let c = cont; cont = nil
        lock.unlock()
        c?.resume(returning: p)
    }
}
#endif
