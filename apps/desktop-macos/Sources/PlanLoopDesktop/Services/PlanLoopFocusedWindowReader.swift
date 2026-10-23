import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

struct PlanLoopFocusedWindowTarget {
    let processIdentifier: pid_t
    let frame: CGRect
    let screen: NSScreen
}

/// Reads only the focused Codex window geometry. It never requests an
/// Accessibility prompt; when the system does not expose an unambiguous
/// window, callers receive `nil` and keep the HUD in its safe fallback state.
@MainActor
enum PlanLoopFocusedWindowReader {
    private struct QuartzDisplayMapping {
        let screen: NSScreen
        let quartzFrame: CGRect
        let scaleX: CGFloat
        let scaleY: CGFloat
    }

    static func focusedWindow(for application: NSRunningApplication) -> PlanLoopFocusedWindowTarget? {
        guard application.bundleIdentifier == PlanLoopHUDVisibilityPolicy.nativeCodexBundleIdentifier,
              !application.isTerminated else {
            return nil
        }

        let processIdentifier = application.processIdentifier
        let accessibilityBounds = AXIsProcessTrusted() ? focusedAccessibilityBounds(for: processIdentifier) : nil
        let options: CGWindowListOption = [.optionAll, .excludeDesktopElements]
        guard let windowInfo = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
            return nil
        }

        let candidates = windowInfo.compactMap { info -> CGRect? in
            guard (info[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == processIdentifier,
                  (info[kCGWindowLayer as String] as? NSNumber)?.intValue == 0,
                  let bounds = info[kCGWindowBounds as String] as? [String: Any],
                  let x = (bounds["X"] as? NSNumber)?.doubleValue,
                  let y = (bounds["Y"] as? NSNumber)?.doubleValue,
                  let width = (bounds["Width"] as? NSNumber)?.doubleValue,
                  let height = (bounds["Height"] as? NSNumber)?.doubleValue,
                  width >= 300,
                  height >= 200 else {
                return nil
            }
            return CGRect(x: x, y: y, width: width, height: height)
        }

        let matched: CGRect?
        if let accessibilityBounds {
            let closeMatches = candidates.filter { Self.isClose($0, to: accessibilityBounds) }
            matched = closeMatches.count == 1 ? closeMatches[0] : nil
        } else {
            matched = candidates.count == 1 ? candidates[0] : nil
        }

        guard let matched,
              let mapping = displayMapping(for: matched) else {
            return nil
        }

        return PlanLoopFocusedWindowTarget(
            processIdentifier: processIdentifier,
            frame: appKitFrame(from: matched, mapping: mapping),
            screen: mapping.screen,
        )
    }

    private static func focusedAccessibilityBounds(for processIdentifier: pid_t) -> CGRect? {
        let appElement = AXUIElementCreateApplication(processIdentifier)
        var rawWindow: CFTypeRef?
        guard AXUIElementCopyAttributeValue(
            appElement,
            kAXFocusedWindowAttribute as CFString,
            &rawWindow,
        ) == .success,
            let rawWindow,
            CFGetTypeID(rawWindow) == AXUIElementGetTypeID() else {
            return nil
        }

        let windowElement = unsafeDowncast(rawWindow, to: AXUIElement.self)
        var rawPosition: CFTypeRef?
        var rawSize: CFTypeRef?
        guard AXUIElementCopyAttributeValue(
            windowElement,
            kAXPositionAttribute as CFString,
            &rawPosition,
        ) == .success,
            AXUIElementCopyAttributeValue(
                windowElement,
                kAXSizeAttribute as CFString,
                &rawSize,
            ) == .success,
            let rawPosition,
            let rawSize,
            CFGetTypeID(rawPosition) == AXValueGetTypeID(),
            CFGetTypeID(rawSize) == AXValueGetTypeID() else {
            return nil
        }

        let positionValue = unsafeDowncast(rawPosition, to: AXValue.self)
        let sizeValue = unsafeDowncast(rawSize, to: AXValue.self)
        var position = CGPoint.zero
        var size = CGSize.zero
        guard AXValueGetType(positionValue) == .cgPoint,
              AXValueGetType(sizeValue) == .cgSize,
              AXValueGetValue(positionValue, .cgPoint, &position),
              AXValueGetValue(sizeValue, .cgSize, &size),
              size.width >= 300,
              size.height >= 200 else {
            return nil
        }
        return CGRect(origin: position, size: size)
    }

    private static func isClose(_ lhs: CGRect, to rhs: CGRect, tolerance: CGFloat = 8) -> Bool {
        abs(lhs.minX - rhs.minX) <= tolerance
            && abs(lhs.minY - rhs.minY) <= tolerance
            && abs(lhs.width - rhs.width) <= tolerance
            && abs(lhs.height - rhs.height) <= tolerance
    }

    private static func displayMapping(for windowFrame: CGRect) -> QuartzDisplayMapping? {
        let center = CGPoint(x: windowFrame.midX, y: windowFrame.midY)
        let candidates = NSScreen.screens.compactMap { screen -> QuartzDisplayMapping? in
            let key = NSDeviceDescriptionKey("NSScreenNumber")
            guard let number = screen.deviceDescription[key] as? NSNumber else { return nil }
            let quartzFrame = CGDisplayBounds(CGDirectDisplayID(number.uint32Value))
            guard quartzFrame.width > 0,
                  quartzFrame.height > 0 else {
                return nil
            }
            let overlap = quartzFrame.intersection(windowFrame)
            guard quartzFrame.contains(center) || (overlap.width > 0 && overlap.height > 0) else {
                return nil
            }
            return QuartzDisplayMapping(
                screen: screen,
                quartzFrame: quartzFrame,
                scaleX: screen.frame.width / quartzFrame.width,
                scaleY: screen.frame.height / quartzFrame.height,
            )
        }

        let centered = candidates.filter { $0.quartzFrame.contains(center) }
        if centered.count == 1 { return centered[0] }
        guard centered.isEmpty else { return nil }

        let scored = candidates.map { mapping in
            let intersection = mapping.quartzFrame.intersection(windowFrame)
            return (mapping, max(0, intersection.width) * max(0, intersection.height))
        }.sorted { $0.1 > $1.1 }
        guard let best = scored.first,
              best.1 > 0,
              scored.dropFirst().allSatisfy({ $0.1 < best.1 }) else {
            return nil
        }
        return best.0
    }

    private static func appKitFrame(from windowFrame: CGRect, mapping: QuartzDisplayMapping) -> CGRect {
        let quartz = mapping.quartzFrame
        return CGRect(
            x: mapping.screen.frame.minX + (windowFrame.minX - quartz.minX) * mapping.scaleX,
            y: mapping.screen.frame.minY + (quartz.maxY - windowFrame.maxY) * mapping.scaleY,
            width: windowFrame.width * mapping.scaleX,
            height: windowFrame.height * mapping.scaleY,
        )
    }
}
