// Cutlyn speech helper: transcribes a sound file with macOS's on-device speech recognition and prints
// one JSON object: { "words": [{ "w": "hello", "t": 1.23, "d": 0.31, "c": 0.9 }], "text": "..." } or { "error": "..." }.
// usage: cwspeech <audio file> [locale, e.g. en-US] [--allow-server]
import Foundation
import Speech

func emit(_ o: [String: Any]) -> Never {
  let d = (try? JSONSerialization.data(withJSONObject: o)) ?? Data("{\"error\":\"json\"}".utf8)
  FileHandle.standardOutput.write(d); FileHandle.standardOutput.write(Data("\n".utf8)); exit(0)
}

let args = CommandLine.arguments
if args.count >= 2 && args[1] == "--status" {
  // doesn't ask for permission: what's allowed and which languages have an on-device model
  let st = SFSpeechRecognizer.authorizationStatus()
  let name = st == .authorized ? "authorized" : st == .denied ? "denied" : st == .restricted ? "restricted" : "notDetermined"
  let loc = args.count >= 3 ? args[2] : Locale.current.identifier
  let r = SFSpeechRecognizer(locale: Locale(identifier: loc))
  emit(["auth": name, "locale": loc, "supported": r != nil, "onDevice": r?.supportsOnDeviceRecognition ?? false])
}
guard args.count >= 2 else { emit(["error": "usage: cwspeech <file> [locale]"]) }
let url = URL(fileURLWithPath: args[1])
let localeId = args.count >= 3 && !args[2].hasPrefix("--") ? args[2] : Locale.current.identifier
let allowServer = args.contains("--allow-server")

func run() {
  guard let rec = SFSpeechRecognizer(locale: Locale(identifier: localeId)) else { emit(["error": "unsupportedLanguage", "locale": localeId]) }
  rec.queue = OperationQueue()
  if !rec.supportsOnDeviceRecognition && !allowServer { emit(["error": "noOnDeviceModel", "locale": localeId]) }
  if !rec.isAvailable { emit(["error": "unavailable"]) }
  let req = SFSpeechURLRecognitionRequest(url: url)
  req.shouldReportPartialResults = false
  req.requiresOnDeviceRecognition = rec.supportsOnDeviceRecognition
  if #available(macOS 13, *) { req.addsPunctuation = true } // macOS 12: captions without automatic punctuation
  req.taskHint = .dictation
  rec.recognitionTask(with: req) { result, error in
    if let r = result, r.isFinal {
      let words: [[String: Any]] = r.bestTranscription.segments.map { s in
        ["w": s.substring, "t": s.timestamp, "d": s.duration, "c": Double(s.confidence)]
      }
      emit(["words": words, "text": r.bestTranscription.formattedString, "onDevice": req.requiresOnDeviceRecognition])
    } else if let e = error as NSError? {
      // "no speech detected" is not a failure: there's just nothing to caption
      if e.code == 1110 || e.localizedDescription.lowercased().contains("no speech") { emit(["words": [], "text": ""]) }
      emit(["error": e.localizedDescription, "code": e.code, "domain": e.domain])
    }
  }
}

switch SFSpeechRecognizer.authorizationStatus() {
case .authorized: run()
case .denied, .restricted: emit(["error": "notAllowed"])
default:
  SFSpeechRecognizer.requestAuthorization { st in
    if st == .authorized { run() } else { emit(["error": "notAllowed"]) }
  }
}
RunLoop.main.run(until: Date(timeIntervalSinceNow: 600))
emit(["error": "timeout"])
