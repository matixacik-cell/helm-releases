// Helm Dictation for Windows: the speech helper behind the composer's mic.
//
// JSON lines over stdio, the same protocol as the Mac helper (native/main.swift):
//   {"id": 1, "cmd": "perms"} -> {"id": 1, "ok": true, "result": {...}} or {"id": 1, "ok": false, "error": "code"}
// Commands: ping, perms, request, warm, start, stop, cancel, transcribe (bench only).
// Events (no id): started, level, partial, first, fixture-end, final, error.
//
// Audio never leaves this computer: whisper.cpp runs here on the CPU and this file has no network code.
// The model is a file Helm's main process downloaded and checked (src/main/dictation/model.ts); its
// path arrives in "model". Tests send "file" on start: the mic is never touched and the recording goes
// through feed(), the same path the mic uses.
//
// Whisper only works on finished audio, so live words come from transcribing the unfinished part of the
// speech again and again: quick and rough while talking (volatile), careful at each pause (finalized).
//
// Built by scripts/dictation/build-win.mjs in two versions, because an AVX2 program crashes on an older
// processor. helm-dictation.exe has no AVX2 and hands over to helm-dictation-avx2.exe when it can run.
#include <windows.h>

#include <cpuid.h>
#include <fcntl.h>
#include <io.h>
#include <process.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#define MA_NO_ENCODING
#define MA_NO_GENERATION
#define MA_NO_ENGINE
#define MA_NO_NODE_GRAPH
#define MA_NO_RESOURCE_MANAGER
#define MA_NO_THREADING_DUMMY
#define MA_ENABLE_ONLY_SPECIFIC_BACKENDS
#define MA_ENABLE_WASAPI
#define MINIAUDIO_IMPLEMENTATION
#include "miniaudio.h"

#include "json.hpp"
#include "whisper.h"

using json = nlohmann::json;
using Clock = std::chrono::steady_clock;

#ifdef HELM_AVX2
static const char* const kBuild = "avx2";
#else
static const char* const kBuild = "base";
#endif
static constexpr int kHelperVersion = 1;
static constexpr int kRate = 16000;
static constexpr int kFrame = kRate * 30 / 1000;                // VAD works on 30 ms frames
static constexpr size_t kCommitGap = kRate / 2;                 // a 500 ms pause finishes a stretch of speech
static constexpr size_t kTail = kRate / 5;                      // keep 200 ms of quiet after the last word
static constexpr size_t kForceCommit = static_cast<size_t>(kRate) * 18;  // never let one stretch grow past 18 s
static constexpr double kMinCadenceMs = 450;                    // the fastest the live words refresh

/** Can this processor and Windows run the AVX2 build? Asked directly: the compiler's helper here always said no. */
static bool hasAvx2() {
  unsigned a, b, c, d;
  if (!__get_cpuid(1, &a, &b, &c, &d)) return false;
  const bool osxsave = c & (1u << 27), avx = c & (1u << 28), fma = c & (1u << 12);
  if (!osxsave || !avx || !fma) return false;
  // The OS has to save the wide registers too (XCR0 bits 1 and 2).
  unsigned xlo, xhi;
  __asm__("xgetbv" : "=a"(xlo), "=d"(xhi) : "c"(0));
  if ((xlo & 6) != 6) return false;
  if (!__get_cpuid_count(7, 0, &a, &b, &c, &d)) return false;
  return b & (1u << 5);
}

// ------------------------------------------------------------------------------------- output

static std::mutex gOut;

static void writeLine(const json& o) {
  const std::string s = o.dump(-1, ' ', false, json::error_handler_t::replace) + "\n";
  std::lock_guard<std::mutex> l(gOut);
  fwrite(s.data(), 1, s.size(), stdout);
  fflush(stdout);
}

static void emitEvent(const char* name, json f = json::object()) {
  f["event"] = name;
  writeLine(f);
}

static void reply(int id, json result) { writeLine({{"id", id}, {"ok", true}, {"result", std::move(result)}}); }
static void fail(int id, const std::string& code) { writeLine({{"id", id}, {"ok", false}, {"error", code}}); }

static double msSince(Clock::time_point t) { return std::chrono::duration<double, std::milli>(Clock::now() - t).count(); }
static double round1(double v) { return std::round(v * 10) / 10; }

struct HelperError {
  std::string code;
};

// ------------------------------------------------------------------------------------- text and paths

static std::wstring wide(const std::string& s) {
  if (s.empty()) return L"";
  int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
  std::wstring w(n, 0);
  MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), w.data(), n);
  return w;
}

static std::string trim(const std::string& s) {
  const char* ws = " \t\r\n";
  size_t a = s.find_first_not_of(ws);
  if (a == std::string::npos) return "";
  return s.substr(a, s.find_last_not_of(ws) - a + 1);
}

/** Whisper's "[BLANK_AUDIO]", "(music)", "♪": sounds, not words. */
static bool isSoundOnly(const std::string& t) {
  size_t i = 0;
  bool any = false;
  while (i < t.size()) {
    unsigned char c = t[i];
    if (c == ' ') { i++; continue; }
    if (c == '[' || c == '(') {
      char close = c == '[' ? ']' : ')';
      size_t e = t.find(close, i);
      if (e == std::string::npos) return false;
      i = e + 1;
      any = true;
      continue;
    }
    if (t.compare(i, 3, "\xE2\x99\xAA") == 0 || t.compare(i, 3, "\xE2\x99\xAB") == 0) { i += 3; any = true; continue; }
    return false;
  }
  return any;
}

// ------------------------------------------------------------------------------------- microphone permission

static std::wstring regValue(HKEY root, const std::wstring& path, const wchar_t* name) {
  wchar_t buf[64];
  DWORD size = sizeof(buf);
  if (RegGetValueW(root, path.c_str(), name, RRF_RT_REG_SZ, nullptr, buf, &size) != ERROR_SUCCESS) return L"";
  return buf;
}

static DWORD regDword(HKEY root, const std::wstring& path, const wchar_t* name) {
  DWORD v = 0, size = sizeof(v);
  if (RegGetValueW(root, path.c_str(), name, RRF_RT_REG_DWORD, nullptr, &v, &size) != ERROR_SUCCESS) return 0;
  return v;
}

/** Windows' Privacy > Microphone switches. Classic desktop apps are never asked: the switch is on or off. */
static std::string micState() {
  std::wstring key = L"Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone";
  if (const char* t = getenv("HELM_DICTATION_CONSENT_KEY")) key = wide(t);
  if (regDword(HKEY_LOCAL_MACHINE, L"Software\\Policies\\Microsoft\\Windows\\AppPrivacy", L"LetAppsAccessMicrophone") == 2) return "restricted";
  if (regValue(HKEY_LOCAL_MACHINE, key, L"Value") == L"Deny") return "denied";
  if (regValue(HKEY_CURRENT_USER, key, L"Value") == L"Deny") return "denied";
  if (regValue(HKEY_CURRENT_USER, key + L"\\NonPackaged", L"Value") == L"Deny") return "denied";
  return "granted";
}

// ------------------------------------------------------------------------------------- the model

struct WFile {
  FILE* f = nullptr;
};

static size_t loaderRead(void* ctx, void* out, size_t n) { return fread(out, 1, n, static_cast<WFile*>(ctx)->f); }
static bool loaderEof(void* ctx) { return feof(static_cast<WFile*>(ctx)->f) != 0; }
static void loaderClose(void* ctx) {
  fclose(static_cast<WFile*>(ctx)->f);
  delete static_cast<WFile*>(ctx);
}

static std::mutex gModel;
static whisper_context* gCtx = nullptr;
static std::string gCtxPath;
static double gLoadMs = 0;

/** A custom reader, because whisper's own opens the path as ANSI outside MSVC: "C:\Users\Žofia" would fail. */
static whisper_context* loadModel(const std::string& path) {
  std::lock_guard<std::mutex> l(gModel);
  if (gCtx && gCtxPath == path) return gCtx;
  if (gCtx) {
    whisper_free(gCtx);
    gCtx = nullptr;
    gCtxPath.clear();
  }
  if (path.empty()) throw HelperError{"model-missing"};
  FILE* f = _wfopen(wide(path).c_str(), L"rb");
  if (!f) throw HelperError{"model-missing"};
  auto* wf = new WFile{f};
  whisper_model_loader loader{};
  loader.context = wf;
  loader.read = loaderRead;
  loader.eof = loaderEof;
  loader.close = loaderClose;
  whisper_context_params cp = whisper_context_default_params();
  cp.use_gpu = false;
  cp.flash_attn = false;
  const auto t0 = Clock::now();
  gCtx = whisper_init_with_params(&loader, cp);
  gLoadMs = msSince(t0);
  if (!gCtx) throw HelperError{"model-failed"};
  gCtxPath = path;
  return gCtx;
}

static int defaultThreads() {
  if (const char* t = getenv("HELM_DICTATION_THREADS")) { if (const int n = atoi(t); n > 0) return n; } // tests on a PC someone is using
  int hw = static_cast<int>(std::thread::hardware_concurrency());
  if (hw <= 0) return 4;
  if (hw <= 4) return std::max(2, hw - 1);
  return std::min(8, hw / 2);
}

// ------------------------------------------------------------------------------------- speech to text

struct Pass {
  bool careful = false;
  std::string language = "en";
  std::string prompt;
  int threads = 4;
  int beam = 0;
  std::atomic<bool>* abort = nullptr;
};

static bool abortRequested(void* data) { return static_cast<std::atomic<bool>*>(data)->load(); }

/** Whisper does poorly on under a second of audio: pad it with quiet. */
static std::vector<float> padded(const float* s, size_t n) {
  std::vector<float> v(s, s + n);
  if (v.size() < static_cast<size_t>(kRate) * 11 / 10) v.resize(static_cast<size_t>(kRate) * 11 / 10, 0.0f);
  return v;
}

static std::string transcribe(whisper_context* ctx, const float* samples, size_t n, const Pass& pass) {
  auto strategy = pass.beam > 1 ? WHISPER_SAMPLING_BEAM_SEARCH : WHISPER_SAMPLING_GREEDY;
  whisper_full_params p = whisper_full_default_params(strategy);
  p.n_threads = pass.threads;
  p.print_special = p.print_progress = p.print_realtime = p.print_timestamps = false;
  p.translate = false;
  p.no_context = true;
  p.no_timestamps = true;
  p.single_segment = !pass.careful;
  p.suppress_blank = true;
  p.suppress_nst = true;
  p.temperature = 0;
  p.temperature_inc = pass.careful ? 0.2f : 0.0f;  // quick passes never retry
  p.greedy.best_of = 1;
  p.beam_search.beam_size = pass.beam;
  p.language = pass.language.c_str();
  p.detect_language = false;
  p.initial_prompt = pass.prompt.empty() ? nullptr : pass.prompt.c_str();
  if (!pass.careful) {
    // The encoder's work follows this number. A short stretch does not need the whole 30 s window.
    const int ctxNeeded = static_cast<int>(static_cast<double>(n) / kRate * 50) + 64;
    p.audio_ctx = std::max(256, std::min(1500, ctxNeeded));
  }
  if (pass.abort) {
    p.abort_callback = abortRequested;
    p.abort_callback_user_data = pass.abort;
  }
  auto audio = padded(samples, n);
  if (whisper_full(ctx, p, audio.data(), static_cast<int>(audio.size())) != 0) return "";
  std::string out;
  const int segs = whisper_full_n_segments(ctx);
  for (int i = 0; i < segs; i++) {
    std::string t = trim(whisper_full_get_segment_text(ctx, i));
    if (t.empty() || isSoundOnly(t)) continue;
    if (!out.empty()) out += " ";
    out += t;
  }
  return out;
}

/** "Automatic": only the languages Helm offers, because Whisper reads a short English phrase as Welsh or Nynorsk. */
static std::string detectLanguage(whisper_context* ctx, const float* s, size_t n, int threads) {
  static const char* allowed[] = {"en", "sk", "cs", "de", "es", "fr"};
  auto audio = padded(s, std::min<size_t>(n, static_cast<size_t>(kRate) * 10));
  if (whisper_pcm_to_mel(ctx, audio.data(), static_cast<int>(audio.size()), threads) != 0) return "en";
  std::vector<float> probs(whisper_lang_max_id() + 1, 0.0f);
  if (whisper_lang_auto_detect(ctx, 0, threads, probs.data()) < 0) return "en";
  std::string best = "en";
  float bestP = -1;
  for (const char* lang : allowed) {
    const int id = whisper_lang_id(lang);
    if (id >= 0 && probs[id] > bestP) {
      bestP = probs[id];
      best = lang;
    }
  }
  return best;
}

// ------------------------------------------------------------------------------------- one dictation

static float rmsOf(const float* s, size_t n) {
  if (!n) return 0;
  double sum = 0;
  for (size_t i = 0; i < n; i++) sum += s[i] * s[i];
  return static_cast<float>(std::sqrt(sum / n));
}

/** RMS to 0...1 on a speech-shaped scale (the Mac helper's: -55 dBFS is a quiet room, -12 dBFS a loud voice). */
static float mapLevel(float rms) {
  if (rms <= 0) return 0;
  return std::max(0.0f, std::min(1.0f, (20 * std::log10(rms) + 55) / 43));
}

class Session {
 public:
  std::string id, locale, modelPath, filePath;
  std::vector<std::string> hints;
  bool paced = true;
  int threads = defaultThreads();
  int beam = 5;

  ~Session() {
    closeDevice();
    if (pump_.joinable()) pump_.join();
    if (worker_.joinable()) worker_.join();
  }

  void begin() {
    pcm_.reserve(static_cast<size_t>(kRate) * 120);
    began_ = Clock::now();
    if (filePath.empty()) openMic(); else openFile();
    worker_ = std::thread([this] { work(); });
    emitEvent("started", {{"id", id}, {"t", round1(msSince(began_))}});
  }

  /** Audio in: the mic's callback or the recording's pump. */
  void feed(const float* s, size_t n) {
    if (stopping_.load() || !n) return;
    const float level = rmsOf(s, n);
    {
      std::lock_guard<std::mutex> l(m_);
      pcm_.insert(pcm_.end(), s, s + n);
      if (onset_ < 0 && level > 0.012f) onset_ = static_cast<double>(pcm_.size() - n) * 1000 / kRate;
    }
    cv_.notify_one();
    const auto now = Clock::now();
    if (std::chrono::duration<double, std::milli>(now - lastLevel_).count() >= 50) {
      lastLevel_ = now;
      emitEvent("level", {{"id", id}, {"v", std::round(mapLevel(level) * 1000) / 1000}});
    }
  }

  /** Stops the audio, finishes the words, emits final. */
  double finish() {
    const auto t0 = Clock::now();
    finishing_.store(true);
    stopAudio();
    abortPass_.store(true);  // a live pass in flight is thrown away: the careful one replaces it
    cv_.notify_all();
    if (worker_.joinable()) worker_.join();
    const double ms = msSince(t0);
    emitEvent("final", {{"id", id}, {"segments", finalized_}, {"stopMs", round1(ms)}});
    return ms;
  }

  void cancel() {
    cancelled_.store(true);
    finishing_.store(true);
    stopAudio();
    abortPass_.store(true);
    cv_.notify_all();
    if (worker_.joinable()) worker_.join();
  }

 private:
  // ---- audio
  void openMic() {
    if (micState() != "granted") throw HelperError{"mic-denied"};
    ma_device_config cfg = ma_device_config_init(ma_device_type_capture);
    cfg.capture.format = ma_format_f32;
    cfg.capture.channels = 1;
    cfg.sampleRate = kRate;
    cfg.dataCallback = [](ma_device* d, void*, const void* in, ma_uint32 frames) {
      if (in) static_cast<Session*>(d->pUserData)->feed(static_cast<const float*>(in), frames);
    };
    cfg.pUserData = this;
    device_ = std::make_unique<ma_device>();
    ma_result r = ma_device_init(nullptr, &cfg, device_.get());
    if (r != MA_SUCCESS) {
      device_.reset();
      throw HelperError{r == MA_ACCESS_DENIED ? "mic-denied" : r == MA_NO_DEVICE ? "no-microphone" : "mic-failed"};
    }
    r = ma_device_start(device_.get());
    if (r != MA_SUCCESS) {
      ma_device_uninit(device_.get());
      device_.reset();
      throw HelperError{r == MA_ACCESS_DENIED ? "mic-denied" : "mic-failed"};
    }
  }

  void openFile() {
    ma_decoder_config c = ma_decoder_config_init(ma_format_f32, 1, kRate);
    auto dec = std::make_shared<ma_decoder>();
    if (ma_decoder_init_file_w(wide(filePath).c_str(), &c, dec.get()) != MA_SUCCESS) throw HelperError{"fixture-unreadable"};
    pump_ = std::thread([this, dec] {
      std::vector<float> buf(kRate * 40 / 1000);
      const auto t0 = Clock::now();
      double sent = 0;
      while (!stopping_.load()) {
        ma_uint64 got = 0;
        if (ma_decoder_read_pcm_frames(dec.get(), buf.data(), buf.size(), &got) != MA_SUCCESS || got == 0) break;
        feed(buf.data(), static_cast<size_t>(got));
        sent += static_cast<double>(got) * 1000 / kRate;
        if (paced) {
          const double wait = sent - msSince(t0);
          if (wait > 0) std::this_thread::sleep_for(std::chrono::duration<double, std::milli>(wait));
        }
      }
      ma_decoder_uninit(dec.get());
      if (!stopping_.load()) emitEvent("fixture-end", {{"id", id}, {"fedMs", round1(sent)}});
    });
  }

  void closeDevice() {
    if (!device_) return;
    ma_device_uninit(device_.get());
    device_.reset();
  }

  void stopAudio() {
    stopping_.store(true);
    closeDevice();
    if (pump_.joinable()) pump_.join();
  }

  // ---- finding speech
  /** Reads frames not looked at yet: is someone talking, and where did they last make a sound? */
  void scan(size_t have) {
    while (scanned_ + kFrame <= have) {
      const float r = rmsOf(pcm_.data() + scanned_, kFrame);
      // The room's noise falls fast and climbs slowly, so a long sentence never counts as the room.
      noise_ = r < noise_ ? r * 0.3f + noise_ * 0.7f : noise_ * 0.998f + r * 0.002f;
      const float gate = std::max(0.0035f, noise_ * 3.0f);
      scanned_ += kFrame;
      if (r > gate) {
        lastSpeech_ = scanned_;
        if (speechFrom_ == SIZE_MAX) speechFrom_ = scanned_ - kFrame;
      }
    }
  }

  /** The quietest moment in the last 3 s: the cut when someone never pauses. */
  size_t quietestCut(size_t have) const {
    const size_t from = have > static_cast<size_t>(kRate) * 3 ? have - static_cast<size_t>(kRate) * 3 : committed_;
    size_t best = have;
    float low = 1e9f;
    for (size_t i = std::max(from, committed_); i + kFrame <= have; i += kFrame) {
      const float r = rmsOf(pcm_.data() + i, kFrame);
      if (r < low) {
        low = r;
        best = i + kFrame / 2;
      }
    }
    return best;
  }

  std::string prompt() const {
    std::string p;
    for (const auto& h : hints) {
      if (!p.empty()) p += ", ";
      p += h;
    }
    if (!p.empty()) p += ". ";
    std::string tail;
    for (const auto& f : finalized_) {
      if (!tail.empty()) tail += " ";
      tail += f;
    }
    if (tail.size() > 200) {
      size_t cut = tail.size() - 200;
      while (cut < tail.size() && (static_cast<unsigned char>(tail[cut]) & 0xC0) == 0x80) cut++;  // never cut a letter in half
      tail = tail.substr(cut);
    }
    return p + tail;
  }

  void chooseLanguage(whisper_context* ctx, const std::vector<float>& audio) {
    if (languageFixed_) return;
    if (locale != "auto") {
      language_ = locale.substr(0, locale.find('-'));
      languageFixed_ = true;
      return;
    }
    language_ = detectLanguage(ctx, audio.data(), audio.size(), threads);
    if (audio.size() >= static_cast<size_t>(kRate) * 2) languageFixed_ = true;
  }

  std::string run(whisper_context* ctx, const std::vector<float>& audio, bool careful) {
    chooseLanguage(ctx, audio);
    Pass pass;
    pass.careful = careful;
    pass.language = language_;
    pass.prompt = prompt();
    pass.threads = threads;
    pass.beam = careful ? beam : 0;
    pass.abort = careful ? &cancelled_ : &abortPass_;
    return transcribe(ctx, audio.data(), audio.size(), pass);
  }

  void publish(const std::string& vol) {
    volatile_ = vol;
    const double fed = fedMs();
    if (!firstSent_ && (!finalized_.empty() || !trim(volatile_).empty())) {
      firstSent_ = true;
      json o = {{"id", id}, {"t", round1(msSince(began_))}, {"fedMs", round1(fed)}};
      if (onset_ >= 0) o["sinceOnsetMs"] = round1(fed - onset_);
      emitEvent("first", o);
    }
    emitEvent("partial", {{"id", id}, {"finalized", finalized_}, {"volatile", volatile_}, {"fedMs", round1(fed)}});
  }

  double fedMs() {
    std::lock_guard<std::mutex> l(m_);
    return static_cast<double>(pcm_.size()) * 1000 / kRate;
  }

  /** The words of [committed_, end) become finished text. */
  void commit(whisper_context* ctx, size_t end) {
    std::vector<float> audio;
    {
      std::lock_guard<std::mutex> l(m_);
      audio.assign(pcm_.begin() + committed_, pcm_.begin() + end);
    }
    const std::string t = run(ctx, audio, true);
    committed_ = end;
    speechFrom_ = SIZE_MAX;
    if (!t.empty()) finalized_.push_back(t);
    if (!cancelled_.load() && !finishing_.load()) publish("");
  }

  void work() {
    whisper_context* ctx = nullptr;
    try {
      ctx = loadModel(modelPath);
    } catch (const HelperError& e) {
      if (!cancelled_.load()) emitEvent("error", {{"id", id}, {"code", e.code}});
      failed_ = true;
      return;
    }
    double cadence = kMinCadenceMs;
    auto lastPass = Clock::now() - std::chrono::hours(1);
    while (!finishing_.load()) {
      size_t have;
      {
        std::unique_lock<std::mutex> l(m_);
        cv_.wait_for(l, std::chrono::milliseconds(120), [this] { return finishing_.load(); });
        have = pcm_.size();
        scan(have);
      }
      if (finishing_.load()) break;
      const bool spoken = speechFrom_ != SIZE_MAX;
      if (!spoken) {
        // Quiet so far: drop it, keeping a little so the first word's start is not clipped.
        if (have - committed_ > static_cast<size_t>(kRate) && lastSpeech_ <= committed_) committed_ = have - kRate * 3 / 10;
        continue;
      }
      const size_t gap = have - std::max(lastSpeech_, committed_);
      if (gap >= kCommitGap) {
        commit(ctx, std::min(have, lastSpeech_ + kTail));
        continue;
      }
      if (have - committed_ >= kForceCommit) {
        size_t cut;
        {
          std::lock_guard<std::mutex> l(m_);
          cut = quietestCut(have);
        }
        commit(ctx, cut);
        continue;
      }
      if (msSince(lastPass) < cadence) continue;
      if (have - committed_ < static_cast<size_t>(kRate) * 3 / 10) continue;
      const auto t0 = Clock::now();
      std::vector<float> audio;
      {
        std::lock_guard<std::mutex> l(m_);
        audio.assign(pcm_.begin() + committed_, pcm_.begin() + have);
      }
      abortPass_.store(false);
      const std::string t = run(ctx, audio, false);
      if (finishing_.load()) break;
      const double took = msSince(t0);
      cadence = std::max(kMinCadenceMs, took * 1.3);  // slower machines refresh less often, never fall behind
      lastPass = Clock::now();
      if (!t.empty()) publish(t);
    }
    if (cancelled_.load() || failed_) return;
    size_t have;
    {
      std::lock_guard<std::mutex> l(m_);
      have = pcm_.size();
      scan(have);
    }
    if (speechFrom_ != SIZE_MAX && have > committed_) {
      abortPass_.store(false);
      commit(ctx, have);
    }
  }

  std::mutex m_;
  std::condition_variable cv_;
  std::vector<float> pcm_;
  std::unique_ptr<ma_device> device_;
  std::thread worker_, pump_;
  std::atomic<bool> stopping_{false}, finishing_{false}, cancelled_{false}, abortPass_{false};
  Clock::time_point began_{}, lastLevel_{};
  double onset_ = -1;

  size_t scanned_ = 0, committed_ = 0, lastSpeech_ = 0, speechFrom_ = SIZE_MAX;
  float noise_ = 0.01f;
  std::vector<std::string> finalized_;
  std::string volatile_, language_ = "en";
  bool languageFixed_ = false, firstSent_ = false, failed_ = false;
};

// ------------------------------------------------------------------------------------- commands

static std::mutex gSession;
static std::shared_ptr<Session> gCurrent;


static json permissions() {
  int devices = -1;
  ma_context ctx;
  if (ma_context_init(nullptr, 0, nullptr, &ctx) == MA_SUCCESS) {
    ma_device_info* capture = nullptr;
    ma_uint32 count = 0;
    if (ma_context_get_devices(&ctx, nullptr, nullptr, &capture, &count) == MA_SUCCESS) devices = static_cast<int>(count);
    ma_context_uninit(&ctx);
  }
  return {{"mic", micState()}, {"speech", "not-needed"}, {"engine", "whisper"}, {"smart", "unsupported"}, {"devices", devices}, {"version", kHelperVersion}, {"threads", defaultThreads()}, {"system", whisper_print_system_info()}, {"avx2", hasAvx2()}, {"build", kBuild}};
}

static std::string str(const json& j, const char* key, const std::string& fallback = "") {
  auto it = j.find(key);
  return it != j.end() && it->is_string() ? it->get<std::string>() : fallback;
}

/** Bench only: one recording, start to end, no live passes. */
static json oneShot(const json& req) {
  const std::string model = str(req, "model");
  const std::string file = str(req, "file");
  whisper_context* ctx = loadModel(model);
  ma_decoder_config c = ma_decoder_config_init(ma_format_f32, 1, kRate);
  ma_decoder dec;
  if (ma_decoder_init_file_w(wide(file).c_str(), &c, &dec) != MA_SUCCESS) throw HelperError{"fixture-unreadable"};
  std::vector<float> audio;
  std::vector<float> buf(4096);
  for (;;) {
    ma_uint64 got = 0;
    if (ma_decoder_read_pcm_frames(&dec, buf.data(), buf.size(), &got) != MA_SUCCESS || got == 0) break;
    audio.insert(audio.end(), buf.begin(), buf.begin() + static_cast<long>(got));
  }
  ma_decoder_uninit(&dec);
  Pass p;
  p.careful = req.value("careful", true);
  p.language = str(req, "locale", "en").substr(0, 2);
  p.threads = req.value("threads", defaultThreads());
  p.beam = req.value("beam", 0);
  p.prompt = str(req, "prompt");
  const auto t0 = Clock::now();
  const std::string text = transcribe(ctx, audio.data(), audio.size(), p);
  return {{"text", text}, {"ms", round1(msSince(t0))}, {"audioMs", round1(static_cast<double>(audio.size()) * 1000 / kRate)}, {"loadMs", round1(gLoadMs)}, {"threads", p.threads}};
}

static void endCurrent() {
  std::shared_ptr<Session> s;
  {
    std::lock_guard<std::mutex> l(gSession);
    s = gCurrent;
    gCurrent.reset();
  }
  if (s) s->cancel();
}

static void handle(const json& req) {
  const int id = req.value("id", -1);
  const std::string cmd = str(req, "cmd");
  try {
    if (cmd == "ping") return reply(id, {{"version", kHelperVersion}});
    if (cmd == "perms") return reply(id, permissions());
    if (cmd == "request") return reply(id, permissions());  // Windows never asks a classic app: the switch is on or off
    if (cmd == "warm") {
      const std::string model = str(req, "model");
      std::thread([id, model] {
        try {
          loadModel(model);
          reply(id, {{"loadMs", round1(gLoadMs)}});
        } catch (const HelperError& e) {
          fail(id, e.code);
        }
      }).detach();
      return;
    }
    if (cmd == "transcribe") return reply(id, oneShot(req));
    if (cmd == "start") {
      endCurrent();
      auto s = std::make_shared<Session>();
      s->id = str(req, "session");
      s->locale = str(req, "locale", "auto");
      s->modelPath = str(req, "model");
      s->filePath = str(req, "file");
      s->paced = req.value("paced", true);
      s->threads = req.value("threads", defaultThreads());
      // Careful passes use beam search (4.6% word errors against 6.4%, measured) when there are cores to spare.
      s->beam = req.value("beam", s->threads >= 4 ? 5 : 0);
      if (req.contains("hints") && req["hints"].is_array())
        for (const auto& h : req["hints"]) if (h.is_string()) s->hints.push_back(h.get<std::string>());
      s->begin();
      {
        std::lock_guard<std::mutex> l(gSession);
        gCurrent = s;
      }
      return reply(id, {{"locale", s->locale}});
    }
    if (cmd == "stop") {
      const std::string sid = str(req, "session");
      std::shared_ptr<Session> s;
      {
        std::lock_guard<std::mutex> l(gSession);
        if (gCurrent && gCurrent->id == sid) {
          s = gCurrent;
          gCurrent.reset();
        }
      }
      if (!s) return fail(id, "no-session");
      // On its own thread so a slow finish does not hold up status checks.
      std::thread([id, s] { reply(id, {{"stopMs", round1(s->finish())}}); }).detach();
      return;
    }
    if (cmd == "cancel") {
      const std::string sid = str(req, "session");
      std::shared_ptr<Session> s;
      {
        std::lock_guard<std::mutex> l(gSession);
        if (gCurrent && gCurrent->id == sid) {
          s = gCurrent;
          gCurrent.reset();
        }
      }
      if (s) s->cancel();
      return reply(id, json::object());
    }
    fail(id, "unknown-command");
  } catch (const HelperError& e) {
    fail(id, e.code);
  } catch (const std::exception&) {
    fail(id, "failed");
  }
}

// ------------------------------------------------------------------------------------- start

#ifndef HELM_AVX2
/** Hands over to the AVX2 build when this processor can run it. Returns its exit code, or -1 to carry on here. */
static int runFasterBuild() {
  const char* forced = getenv("HELM_DICTATION_CPU");
  if (forced && strcmp(forced, "base") == 0) return -1;
  if (!hasAvx2()) return -1;
  wchar_t self[MAX_PATH * 2];
  DWORD n = GetModuleFileNameW(nullptr, self, MAX_PATH * 2);
  if (!n || n >= MAX_PATH * 2) return -1;
  std::wstring path(self, n);
  const size_t slash = path.find_last_of(L"\\/");
  if (slash == std::wstring::npos) return -1;
  path = path.substr(0, slash + 1) + L"helm-dictation-avx2.exe";
  if (GetFileAttributesW(path.c_str()) == INVALID_FILE_ATTRIBUTES) return -1;

  // Closing this process (Helm stopping the helper) takes the child with it.
  HANDLE job = CreateJobObjectW(nullptr, nullptr);
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION info{};
  info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  if (job) SetInformationJobObject(job, JobObjectExtendedLimitInformation, &info, sizeof(info));

  STARTUPINFOW si{};
  si.cb = sizeof(si);
  si.dwFlags = STARTF_USESTDHANDLES;
  si.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
  si.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
  si.hStdError = GetStdHandle(STD_ERROR_HANDLE);
  PROCESS_INFORMATION pi{};
  std::wstring cmd = L"\"" + path + L"\"";
  if (!CreateProcessW(path.c_str(), cmd.data(), nullptr, nullptr, TRUE, CREATE_NO_WINDOW | CREATE_SUSPENDED, nullptr, nullptr, &si, &pi)) return -1;
  if (job) AssignProcessToJobObject(job, pi.hProcess);
  ResumeThread(pi.hThread);
  CloseHandle(pi.hThread);
  WaitForSingleObject(pi.hProcess, INFINITE);
  DWORD code = 1;
  GetExitCodeProcess(pi.hProcess, &code);
  CloseHandle(pi.hProcess);
  if (job) CloseHandle(job);
  return static_cast<int>(code);
}
#endif

int main() {
#ifndef HELM_AVX2
  const int child = runFasterBuild();
  if (child != -1) return child;
#endif
  _setmode(_fileno(stdin), _O_BINARY);
  _setmode(_fileno(stdout), _O_BINARY);
  whisper_log_set([](ggml_log_level, const char*, void*) {}, nullptr);

  std::string line;
  while (std::getline(std::cin, line)) {
    if (!line.empty() && line.back() == '\r') line.pop_back();
    if (line.empty()) continue;
    json req;
    try {
      req = json::parse(line);
    } catch (const std::exception&) {
      continue;
    }
    handle(req);
  }
  endCurrent();
  // A warm-up or finish may still be running on a detached thread: leave without waiting for it.
  _exit(0);
}
