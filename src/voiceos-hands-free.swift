import AppKit
import Carbon
import CoreGraphics
import IOKit.hidsystem

let usage = "Usage: voiceos-hands-free start|send|--check"

func fail(_ message: String, status: Int32 = 1) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(status)
}

func tapAgentShortcut(_ count: Int) {
    let activeFlags = CGEventSource.flagsState(.hidSystemState)
    let modifiers: CGEventFlags = [.maskControl, .maskAlternate, .maskCommand, .maskShift, .maskSecondaryFn]
    guard activeFlags.intersection(modifiers).isEmpty else {
        fail("Release the keyboard modifiers before triggering VoiceOS.")
    }

    guard let source = CGEventSource(stateID: .hidSystemState) else {
        fail("Unable to create a macOS keyboard event source.")
    }
    source.localEventsSuppressionInterval = 0

    let leftControl: CGEventFlags = [.maskControl, CGEventFlags(rawValue: UInt64(NX_DEVICELCTLKEYMASK))]
    let leftOption: CGEventFlags = [.maskAlternate, CGEventFlags(rawValue: UInt64(NX_DEVICELALTKEYMASK))]
    let capsLock = activeFlags.intersection(.maskAlphaShift)
    let transitions: [(key: Int, down: Bool, flags: CGEventFlags)] = [
        (kVK_Control, true, leftControl),
        (kVK_Option, true, leftControl.union(leftOption)),
        (kVK_Option, false, leftControl),
        (kVK_Control, false, []),
    ]

    // Prepare every event before posting one, so a creation failure can't leave a modifier down.
    let taps = (0..<count).map { _ in
        transitions.map { transition -> CGEvent in
            guard let event = CGEvent(
                keyboardEventSource: source, virtualKey: CGKeyCode(transition.key), keyDown: transition.down
            ) else {
                fail("Unable to construct the VoiceOS keyboard shortcut.")
            }
            event.type = .flagsChanged
            event.flags = transition.flags.union(capsLock)
            return event
        }
    }

    for (index, tap) in taps.enumerated() {
        if index > 0 { Thread.sleep(forTimeInterval: 0.14) }
        for event in tap {
            event.timestamp = DispatchTime.now().uptimeNanoseconds
            event.post(tap: .cghidEventTap)
            Thread.sleep(forTimeInterval: 0.02)
        }
    }
}

let args = Array(CommandLine.arguments.dropFirst())
if args == ["--help"] {
    print(usage)
    exit(0)
}
guard args.count == 1, let action = args.first, ["start", "send", "--check"].contains(action) else {
    fail(usage, status: 2)
}
guard !NSRunningApplication.runningApplications(withBundleIdentifier: "com.voiceos.app").isEmpty else {
    fail("Open VoiceOS before running this shortcut.")
}
guard CGPreflightPostEventAccess() else {
    fail("Allow the app running this command in System Settings → Privacy & Security → Accessibility.")
}
if action == "--check" {
    print("VoiceOS is running and macOS allows keyboard events. Expected Agent Mode shortcut: left Control + left Option.")
    exit(0)
}

tapAgentShortcut(action == "start" ? 2 : 1)
