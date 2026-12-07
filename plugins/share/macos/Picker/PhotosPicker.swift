// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Components/WNPhotoSourcePicker.swift (WNPhotoLibraryCropFlow: the photo
// library's own picker, which needs no access to the library), as plugins/share/ios/Sources/SharePlugin.swift has it for
// iOS: the same configuration, and the same copies. On a Mac (#1078) the picker is a sheet on the app's window, and Rust
// calls it through one C function (plugins/share/src/macos.rs) instead of Tauri's iOS plugin API, which a Mac doesn't have.

import AppKit
import Foundation
import PhotosUI
import UniformTypeIdentifiers

/// Where an answer goes: Rust's context, whether the call resolved, and the JSON it resolved or rejected with.
public typealias ShareReply = @convention(c) (UnsafeMutableRawPointer?, Bool, UnsafePointer<CChar>?) -> Void
/// Where what was chosen goes, before the answer: Rust's context and `["image", "video", …]`.
public typealias ShareChosen = @convention(c) (UnsafeMutableRawPointer?, UnsafePointer<CChar>?) -> Void

/// The answer to one call, given once. A call let go of without an answer is rejected as it goes, so that Rust's side of it
/// is always freed.
private final class Answer {
  private let reply: ShareReply
  private let chosen: ShareChosen
  private let context: UnsafeMutableRawPointer?
  private let lock = NSLock()
  private var answered = false

  init(reply: @escaping ShareReply, chosen: @escaping ShareChosen, context: UnsafeMutableRawPointer?) {
    self.reply = reply
    self.chosen = chosen
    self.context = context
  }

  /// What the user chose, as soon as they pressed Add: the composer shows a tile for each while the copies are made. Only
  /// before the answer, which frees Rust's side.
  func tellChosen(_ kinds: [String]) {
    guard let data = try? JSONSerialization.data(withJSONObject: kinds) else { return }
    lock.lock()
    defer { lock.unlock() }
    guard !answered else { return }
    String(decoding: data, as: UTF8.self).withCString { chosen(context, $0) }
  }

  func resolve(_ object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object) else {
      reject("couldn't write the answer")
      return
    }
    send(true, String(decoding: data, as: UTF8.self))
  }

  /// As Tauri's: `{"message": …}`.
  func reject(_ message: String) {
    let data = try? JSONSerialization.data(withJSONObject: ["message": message])
    send(false, data.map { String(decoding: $0, as: UTF8.self) })
  }

  private func send(_ resolved: Bool, _ json: String?) {
    lock.lock()
    let first = !answered
    answered = true
    lock.unlock()
    guard first else { return }
    if let json {
      json.withCString { reply(context, resolved, $0) }
    } else {
      reply(context, resolved, nil)
    }
  }

  deinit {
    reject("the call ended without an answer")
  }
}

/// Whether this Mac has the picker: PHPickerViewController is macOS 13's.
@_cdecl("peoples_chat_share_can_pick_media")
public func peoplesChatShareCanPickMedia() -> Bool {
  if #available(macOS 13, *) { return true }
  return false
}

/// Opens the Photos picker for at most `limit` (at least one) photos and videos, or photos only when `picturesOnly` (a
/// profile or group photo, #1095), as a sheet on the app's window. `chosen`
/// hears what was chosen when the user pressed Add, before the copies are made; `reply` hears once, on any thread,
/// `{"files": [{path, fileName, mediaType, byteCount}], "failed": n}` in the order picked (no files when the user cancelled),
/// or a rejection when it did not open.
@_cdecl("peoples_chat_share_pick_media")
public func peoplesChatSharePickMedia(
  _ limit: UInt32, _ picturesOnly: Bool, _ chosen: @escaping ShareChosen, _ reply: @escaping ShareReply,
  _ context: UnsafeMutableRawPointer?
) {
  let answer = Answer(reply: reply, chosen: chosen, context: context)
  DispatchQueue.main.async {
    guard #available(macOS 13, *) else {
      answer.reject("the Photos picker needs macOS 13")
      return
    }
    Picking.open(limit: Int(limit), picturesOnly: picturesOnly, answer: answer)
  }
}

/// The picker that is open, on the main thread.
@available(macOS 13, *)
private final class Picking: NSObject, PHPickerViewControllerDelegate {
  private static var current: Picking?
  /// What an earlier run picked and did not hand on is deleted before the first pick of this one.
  private static var cleared = false

  private let answer: Answer
  private let window: NSWindow
  private let sheet: NSWindow
  private var finished = false

  private init(answer: Answer, window: NSWindow, sheet: NSWindow) {
    self.answer = answer
    self.window = window
    self.sheet = sheet
  }

  static func open(limit: Int, picturesOnly: Bool, answer: Answer) {
    guard current == nil else {
      answer.reject("a picker is open already")
      return
    }
    guard let window = NSApp.keyWindow ?? NSApp.mainWindow ?? NSApp.windows.first(where: \.isVisible) else {
      answer.reject("no window to show the picker in")
      return
    }
    if !cleared {
      cleared = true
      try? FileManager.default.removeItem(at: Copies.root)
    }
    var configuration = PHPickerConfiguration()
    configuration.filter = picturesOnly ? .images : .any(of: [.images, .videos])
    configuration.selectionLimit = max(1, limit)
    configuration.selection = .ordered
    // Pictures as the system can convert them (HEIC becomes JPEG when that is asked for).
    configuration.preferredAssetRepresentationMode = .compatible
    let picker = PHPickerViewController(configuration: configuration)
    let sheet = NSWindow(contentViewController: picker)
    sheet.setContentSize(NSSize(width: 820, height: 600))
    let picking = Picking(answer: answer, window: window, sheet: sheet)
    picker.delegate = picking
    current = picking
    window.beginSheet(sheet)
  }

  /// Add or Cancel: Cancel gives no results, which is nothing picked. Only the first time it is told (#1078: a pick that
  /// arrived twice gave two tiles). The picker stays the open one until its copies are answered, so another cannot start
  /// meanwhile.
  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    guard !finished else { return }
    finished = true
    window.endSheet(sheet)
    sheet.orderOut(nil)
    Copies.deliver(results.map(\.itemProvider), to: answer, on: .main) { Picking.current = nil }
  }
}

/// Files as the picker's own items, through the same copies and answers as a pick (`Copies.deliver`), without a window:
/// for the back end's tests, which hand a known video through it (#1078). `paths` is a JSON array of paths.
@_cdecl("peoples_chat_share_copy_as_picked")
public func peoplesChatShareCopyAsPicked(
  _ paths: UnsafePointer<CChar>?, _ chosen: @escaping ShareChosen, _ reply: @escaping ShareReply,
  _ context: UnsafeMutableRawPointer?
) {
  let answer = Answer(reply: reply, chosen: chosen, context: context)
  guard #available(macOS 13, *) else {
    answer.reject("the Photos picker needs macOS 13")
    return
  }
  let data = paths.map { Data(String(cString: $0).utf8) } ?? Data()
  guard let list = (try? JSONSerialization.jsonObject(with: data)) as? [String] else {
    answer.reject("not a list of paths")
    return
  }
  let providers = list.compactMap { path -> NSItemProvider? in
    let url = URL(fileURLWithPath: path)
    let provider = NSItemProvider(contentsOf: url)
    // As the Photos picker names an item: its name without the extension.
    provider?.suggestedName = url.deletingPathExtension().lastPathComponent
    return provider
  }
  Copies.deliver(providers, to: answer, on: .global()) {}
}

/// The picked files, copied as iOS copies them (SharePlugin.swift: `requestedType`, `copy`, `keep`).
@available(macOS 13, *)
enum Copies {
  /// The app's own folder in the user's temporary folder, which other apps of the user share on a Mac outside the sandbox.
  static var root: URL {
    FileManager.default.temporaryDirectory
      .appendingPathComponent(Bundle.main.bundleIdentifier ?? "chat.peoples", isDirectory: true)
      .appendingPathComponent("picked", isDirectory: true)
  }

  /// The type to ask the system for: a film as a film; a picture as itself when the app can send it, else as JPEG.
  static func requestedType(_ provider: NSItemProvider) -> UTType? {
    let registered = provider.registeredTypeIdentifiers.compactMap(UTType.init)
    if let movie = registered.first(where: { $0.conforms(to: .movie) }) { return movie }
    let sendable: [UTType] = [.jpeg, .png, .gif, .webP]
    if let image = registered.first(where: { type in sendable.contains(type) }) { return image }
    return registered.contains(where: { $0.conforms(to: .image) }) ? .jpeg : nil
  }

  /// What the composer shows for it while it is copied: a film is a video, anything else a picture.
  static func kind(_ provider: NSItemProvider) -> String {
    requestedType(provider)?.conforms(to: .movie) == true ? "video" : "image"
  }

  /// What the user picked: what each is, told at once, then the copies, answered on `queue` after `then`.
  fileprivate static func deliver(
    _ providers: [NSItemProvider], to answer: Answer, on queue: DispatchQueue, then: @escaping () -> Void
  ) {
    if !providers.isEmpty { answer.tellChosen(providers.map(kind)) }
    copy(providers, on: queue) { files, failed in
      then()
      answer.resolve(["files": files, "failed": failed])
    }
  }

  /// Copies each into a folder of its own, in the order picked. What cannot be read is counted.
  static func copy(_ providers: [NSItemProvider], on queue: DispatchQueue, done: @escaping ([[String: Any]], Int) -> Void) {
    var copied = [[String: Any]?](repeating: nil, count: providers.count)
    let group = DispatchGroup()
    let lock = NSLock()
    for (index, provider) in providers.enumerated() {
      guard let type = requestedType(provider) else { continue }
      group.enter()
      provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
        defer { group.leave() }
        guard let url, let file = keep(url, suggestedName: provider.suggestedName, type: type) else { return }
        lock.lock()
        copied[index] = file
        lock.unlock()
      }
    }
    group.notify(queue: queue) {
      let files = copied.compactMap { $0 }
      done(files, providers.count - files.count)
    }
  }

  /// The system deletes `url` when the loading call returns, so it is copied now.
  private static func keep(_ url: URL, suggestedName: String?, type: UTType) -> [String: Any]? {
    let files = FileManager.default
    let folder = root.appendingPathComponent(UUID().uuidString, isDirectory: true)
    let ext = url.pathExtension.isEmpty ? (type.preferredFilenameExtension ?? "") : url.pathExtension
    var name = (suggestedName?.isEmpty == false ? suggestedName! : url.deletingPathExtension().lastPathComponent)
      .replacingOccurrences(of: "/", with: "_")
    if !ext.isEmpty, (name as NSString).pathExtension.lowercased() != ext.lowercased() { name += ".\(ext)" }
    let target = folder.appendingPathComponent(name, isDirectory: false)
    do {
      try files.createDirectory(at: folder, withIntermediateDirectories: true)
      try files.copyItem(at: url, to: target)
      let size = (try files.attributesOfItem(atPath: target.path)[.size] as? NSNumber)?.int64Value ?? 0
      let mediaType = UTType(filenameExtension: ext)?.preferredMIMEType ?? type.preferredMIMEType ?? ""
      return ["path": target.path, "fileName": name, "mediaType": mediaType, "byteCount": size]
    } catch {
      try? files.removeItem(at: folder)
      return nil
    }
  }
}
