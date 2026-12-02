// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/ActivityShareSheet.swift (the share sheet, done when it completes or is
// dismissed) and Components/WNPhotoSourcePicker.swift (WNPhotoLibraryCropFlow: the photo library's own picker, which needs
// no access to the library)

import PhotosUI
import Tauri
import UIKit
import UniformTypeIdentifiers
import WebKit

struct OutboundFile: Decodable {
  let path: String
  let mediaType: String
  let fileName: String
}

struct ShareArgs: Decodable {
  let text: String?
  let files: [OutboundFile]
}

struct PickArgs: Decodable {
  let limit: Int
}

class SharePlugin: Plugin, PHPickerViewControllerDelegate, UIAdaptivePresentationControllerDelegate {
  private weak var webview: WKWebView?
  private var picking: Invoke?

  /// Tauri calls it on the main thread, with the web view it made.
  @objc override func load(webview: WKWebView) {
    self.webview = webview
    // What an earlier run picked and did not hand on.
    try? FileManager.default.removeItem(at: Self.pickedRoot)
  }

  @objc func share(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(ShareArgs.self)
    DispatchQueue.main.async {
      var items: [Any] = []
      if let text = args.text { items.append(text) }
      items.append(contentsOf: args.files.map { URL(fileURLWithPath: $0.path, isDirectory: false) })
      guard let presenter = self.presenter(), !items.isEmpty else {
        invoke.reject("no window to show the share sheet in")
        return
      }
      let controller = UIActivityViewController(activityItems: items, applicationActivities: nil)
      var answered = false
      controller.completionWithItemsHandler = { _, completed, _, _ in
        // Some activities call it more than once.
        guard !answered else { return }
        answered = true
        invoke.resolve(["completed": completed] as JsonObject)
      }
      // An iPad shows it as a popover, from the middle of the app.
      if let popover = controller.popoverPresentationController, let view = self.webview {
        popover.sourceView = view
        popover.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 0, height: 0)
        popover.permittedArrowDirections = []
      }
      presenter.present(controller, animated: true)
    }
  }

  @objc func pickMedia(_ invoke: Invoke) throws {
    let limit = try invoke.parseArgs(PickArgs.self).limit
    DispatchQueue.main.async {
      guard self.picking == nil, let presenter = self.presenter() else {
        invoke.reject("a picker is open already")
        return
      }
      var configuration = PHPickerConfiguration()
      configuration.filter = .any(of: [.images, .videos])
      configuration.selectionLimit = max(1, limit)
      configuration.selection = .ordered
      // Pictures as the system can convert them (HEIC becomes JPEG when that is asked for).
      configuration.preferredAssetRepresentationMode = .compatible
      let picker = PHPickerViewController(configuration: configuration)
      picker.delegate = self
      picker.presentationController?.delegate = self
      self.picking = invoke
      presenter.present(picker, animated: true)
    }
  }

  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    picker.dismiss(animated: true)
    guard let invoke = picking else { return }
    picking = nil
    let providers = results.map(\.itemProvider)
    Self.copy(providers) { files, failed in
      invoke.resolve(["files": files, "failed": failed] as JsonObject)
    }
  }

  /// Swiped away: nothing was picked.
  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    guard let invoke = picking else { return }
    picking = nil
    invoke.resolve(["files": [JsonObject](), "failed": 0] as JsonObject)
  }

  private func presenter() -> UIViewController? {
    var top = manager.viewController
    while let presented = top?.presentedViewController { top = presented }
    return top
  }

  static var pickedRoot: URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("picked", isDirectory: true)
  }

  /// The type to ask the system for: a film as a film; a picture as itself when the app can send it, else as JPEG.
  static func requestedType(_ provider: NSItemProvider) -> UTType? {
    let registered = provider.registeredTypeIdentifiers.compactMap(UTType.init)
    if let movie = registered.first(where: { $0.conforms(to: .movie) }) { return movie }
    let sendable: [UTType] = [.jpeg, .png, .gif, .webP]
    if let image = registered.first(where: { type in sendable.contains(type) }) { return image }
    return registered.contains(where: { $0.conforms(to: .image) }) ? .jpeg : nil
  }

  /// Copies each into a folder of its own, in the order picked. What cannot be read is counted.
  static func copy(_ providers: [NSItemProvider], done: @escaping ([JsonObject], Int) -> Void) {
    var copied = [JsonObject?](repeating: nil, count: providers.count)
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
    group.notify(queue: .main) {
      let files = copied.compactMap { $0 }
      done(files, providers.count - files.count)
    }
  }

  /// The system deletes `url` when the loading call returns, so it is copied now.
  private static func keep(_ url: URL, suggestedName: String?, type: UTType) -> JsonObject? {
    let files = FileManager.default
    let folder = pickedRoot.appendingPathComponent(UUID().uuidString, isDirectory: true)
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

@_cdecl("init_plugin_share")
func initPlugin() -> Plugin {
  return SharePlugin()
}
