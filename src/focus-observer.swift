import AppKit

let workspace = NSWorkspace.shared

func emitFocus() {
    print(workspace.frontmostApplication?.bundleIdentifier ?? "")
    fflush(stdout)
}

let observer = workspace.notificationCenter.addObserver(
    forName: NSWorkspace.didActivateApplicationNotification,
    object: nil,
    queue: .main
) { _ in emitFocus() }

emitFocus()
RunLoop.main.run()
workspace.notificationCenter.removeObserver(observer)
