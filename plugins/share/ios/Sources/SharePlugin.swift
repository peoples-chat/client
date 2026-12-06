// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/ActivityShareSheet.swift (the share sheet, done when it completes or is
// dismissed) and Components/WNPhotoSourcePicker.swift (WNPhotoLibraryCropFlow: the photo library's own picker, which needs
// no access to the library). saveToPhotos: the viewer's Save of whitenoise-android's ui/conversation/media/MediaViewer.kt,
// into the photo library as MediaStoreSave.kt saves to the gallery; White Noise iOS saves through the share sheet

import ImageIO
import Photos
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

struct SaveArgs: Decodable {
  let path: String
  let mediaType: String
  let fileName: String
}

struct RecentArgs: Decodable {
  let limit: Int
}

struct TakeRecentArgs: Decodable {
  let id: String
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

  /// Adds a picture or a film to the photo library with add-only access: the app can see nothing in the library. The system
  /// asks the first time; refused, now or before, it answers `saved: false`, and the page offers the share sheet.
  @objc func saveToPhotos(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(SaveArgs.self)
    let file = URL(fileURLWithPath: args.path, isDirectory: false)
    let resource: PHAssetResourceType = args.mediaType.hasPrefix("video/") ? .video : .photo
    PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
      guard status == .authorized || status == .limited else {
        invoke.resolve(["saved": false] as JsonObject)
        return
      }
      PHPhotoLibrary.shared().performChanges({
        let options = PHAssetResourceCreationOptions()
        options.originalFilename = args.fileName
        // A copy: the back end releases the lent file when this answers.
        options.shouldMoveFile = false
        PHAssetCreationRequest.forAsset().addResource(with: resource, fileURL: file, options: options)
      }) { done, _ in
        // The error's text can name the file: it is left out.
        if done { invoke.resolve(["saved": true] as JsonObject) } else { invoke.reject("the photo library did not take it") }
      }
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

  // The attach sheet's strip of recent photos (#1062): the design's m-attach, which White Noise has not. Unlike the picker it
  // reads the library, so the system asks the user once, the first time the strip is shown. With limited access PhotoKit
  // gives only what the user chose.

  /// The newest `limit` photos and videos the app may see, newest first, each with a small square JPEG.
  @objc func recentMedia(_ invoke: Invoke) throws {
    let limit = try invoke.parseArgs(RecentArgs.self).limit
    let status = PHPhotoLibrary.authorizationStatus(for: .readWrite)
    if status == .notDetermined {
      PHPhotoLibrary.requestAuthorization(for: .readWrite) { answered in
        Self.listRecent(answered, limit: limit, invoke: invoke)
      }
    } else {
      Self.listRecent(status, limit: limit, invoke: invoke)
    }
  }

  static func access(_ status: PHAuthorizationStatus) -> String {
    switch status {
    case .authorized: return "full"
    case .limited: return "limited"
    default: return "denied"
    }
  }

  /// The side of a thumbnail in pixels: the strip's 84 points at up to twice that, and a little more.
  static let thumbnailSide: CGFloat = 192

  static func listRecent(_ status: PHAuthorizationStatus, limit: Int, invoke: Invoke) {
    let access = access(status)
    guard access != "denied", limit > 0 else {
      DispatchQueue.main.async { invoke.resolve(["access": access, "items": [JsonObject]()] as JsonObject) }
      return
    }
    DispatchQueue.global(qos: .userInitiated).async {
      let options = PHFetchOptions()
      options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
      options.predicate = NSPredicate(
        format: "mediaType == %d || mediaType == %d", PHAssetMediaType.image.rawValue, PHAssetMediaType.video.rawValue)
      options.fetchLimit = limit
      let assets = PHAsset.fetchAssets(with: options)
      let request = PHImageRequestOptions()
      request.isSynchronous = true
      request.deliveryMode = .highQualityFormat
      request.resizeMode = .exact
      // A thumbnail of a picture that is only in iCloud is fetched; it is small.
      request.isNetworkAccessAllowed = true
      let side = CGSize(width: thumbnailSide, height: thumbnailSide)
      var items: [JsonObject] = []
      assets.enumerateObjects { asset, _, _ in
        var thumbnail: String?
        PHImageManager.default().requestImage(
          for: asset, targetSize: side, contentMode: .aspectFill, options: request
        ) { image, _ in
          if let data = image?.jpegData(compressionQuality: 0.7) {
            thumbnail = "data:image/jpeg;base64," + data.base64EncodedString()
          }
        }
        guard let thumbnail else { return }
        var item: JsonObject = ["id": asset.localIdentifier, "video": asset.mediaType == .video, "thumbnail": thumbnail]
        if asset.mediaType == .video { item["durationMs"] = Int((asset.duration * 1000).rounded()) }
        items.append(item)
      }
      DispatchQueue.main.async { invoke.resolve(["access": access, "items": items] as JsonObject) }
    }
  }

  /// Copies one photo or video of the library into the picker's folder, as the picker copies what was picked: a picture the
  /// app cannot send (HEIC) becomes JPEG, as the picker's `compatible` mode makes it.
  @objc func takeRecent(_ invoke: Invoke) throws {
    let id = try invoke.parseArgs(TakeRecentArgs.self).id
    let status = PHPhotoLibrary.authorizationStatus(for: .readWrite)
    let readable = status == .authorized || status == .limited
    guard readable, let asset = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject else {
      invoke.resolve(["files": [JsonObject](), "failed": 1] as JsonObject)
      return
    }
    Self.copy(asset) { file in
      let files = file.map { [$0] } ?? []
      invoke.resolve(["files": files, "failed": file == nil ? 1 : 0] as JsonObject)
    }
  }

  /// The resource that is the photo or video as the user sees it: the edited one, else the original.
  static func shownResource(_ asset: PHAsset) -> PHAssetResource? {
    let resources = PHAssetResource.assetResources(for: asset)
    let order: [PHAssetResourceType] = asset.mediaType == .video ? [.fullSizeVideo, .video] : [.fullSizePhoto, .photo]
    for type in order {
      if let resource = resources.first(where: { $0.type == type }) { return resource }
    }
    return nil
  }

  static func copy(_ asset: PHAsset, done: @escaping (JsonObject?) -> Void) {
    guard let resource = shownResource(asset) else {
      DispatchQueue.main.async { done(nil) }
      return
    }
    let files = FileManager.default
    let folder = pickedRoot.appendingPathComponent(UUID().uuidString, isDirectory: true)
    let type = UTType(resource.uniformTypeIdentifier) ?? .data
    // The original's name, with the extension of what is copied (an edit is "FullSizeRender").
    let original = PHAssetResource.assetResources(for: asset).first { $0.type == .photo || $0.type == .video }
    let stem = ((original ?? resource).originalFilename as NSString).deletingPathExtension.replacingOccurrences(of: "/", with: "_")
    let ext = type.preferredFilenameExtension ?? (resource.originalFilename as NSString).pathExtension
    let name = (stem.isEmpty ? "media" : stem) + (ext.isEmpty ? "" : ".\(ext)")
    let target = folder.appendingPathComponent(name, isDirectory: false)
    let options = PHAssetResourceRequestOptions()
    options.isNetworkAccessAllowed = true
    do {
      try files.createDirectory(at: folder, withIntermediateDirectories: true)
    } catch {
      DispatchQueue.main.async { done(nil) }
      return
    }
    PHAssetResourceManager.default().writeData(for: resource, toFile: target, options: options) { error in
      var copied: URL? = error == nil ? target : nil
      var copiedType = type
      let sendable: [UTType] = [.jpeg, .png, .gif, .webP]
      if let url = copied, asset.mediaType == .image, !sendable.contains(where: { type.conforms(to: $0) }) {
        copied = Self.jpeg(of: url, stem: stem.isEmpty ? "media" : stem)
        copiedType = .jpeg
      }
      guard let url = copied,
        let size = (try? files.attributesOfItem(atPath: url.path)[.size] as? NSNumber)?.int64Value
      else {
        try? files.removeItem(at: folder)
        DispatchQueue.main.async { done(nil) }
        return
      }
      let file: JsonObject = [
        "path": url.path, "fileName": url.lastPathComponent, "mediaType": copiedType.preferredMIMEType ?? "",
        "byteCount": size,
      ]
      DispatchQueue.main.async { done(file) }
    }
  }

  /// A JPEG beside `url` in place of it, with the same metadata, as the picker's `compatible` mode gives.
  static func jpeg(of url: URL, stem: String) -> URL? {
    let target = url.deletingLastPathComponent().appendingPathComponent("\(stem).jpg", isDirectory: false)
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
      let destination = CGImageDestinationCreateWithURL(target as CFURL, UTType.jpeg.identifier as CFString, 1, nil)
    else { return nil }
    let properties = [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary
    CGImageDestinationAddImageFromSource(destination, source, 0, properties)
    guard CGImageDestinationFinalize(destination) else { return nil }
    try? FileManager.default.removeItem(at: url)
    return target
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
