// Helm Smart for Windows: the smart pass's on-device model (the job Apple's model does on the Mac).
//
// JSON lines over stdio, the Mac helper's two commands: smart-warm and format ({system, examples, prompt, maxTokens, model}).
// Runs a small open model through llama.cpp on the CPU. No network code; the model file comes from Helm's main process.
// The answer still goes through the guard in src/shared/dictation-smart.ts, which decides if it is used at all.
//
// Warm-up keeps the long fixed part of the prompt evaluated, so a format call only pays for the transcript.
#include <windows.h>

#include <fcntl.h>
#include <io.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <iostream>
#include <mutex>
#include <string>
#include <cstdlib>
#include <thread>
#include <vector>

#include "json.hpp"
#include "llama.h"

using json = nlohmann::json;
using Clock = std::chrono::steady_clock;

static constexpr int kCtx = 8192;
static constexpr double kBudgetMs = 14000;  // Helm gives up at 15 s

static std::mutex gOut;
static void writeLine(const json& o) {
  const std::string s = o.dump(-1, ' ', false, json::error_handler_t::replace) + "\n";
  std::lock_guard<std::mutex> l(gOut);
  fwrite(s.data(), 1, s.size(), stdout);
  fflush(stdout);
}
static double msSince(Clock::time_point t) { return std::chrono::duration<double, std::milli>(Clock::now() - t).count(); }

struct Fail {
  std::string code;
};

static llama_model* gModel = nullptr;
static llama_context* gCtx = nullptr;
static const llama_vocab* gVocab = nullptr;
static std::string gPath, gPrefixKey;
static std::vector<llama_token> gPrefix;

static int threads() {
  if (const char* t = getenv("HELM_DICTATION_THREADS")) { if (const int n = atoi(t); n > 0) return n; } // tests on a PC someone is using
  int hw = static_cast<int>(std::thread::hardware_concurrency());
  if (hw <= 0) return 4;
  if (hw <= 4) return std::max(2, hw - 1);
  return std::min(8, hw / 2);
}

static void load(const std::string& path) {
  if (gModel && gPath == path) return;
  if (gCtx) llama_free(gCtx);
  if (gModel) llama_model_free(gModel);
  gCtx = nullptr;
  gModel = nullptr;
  gPrefix.clear();
  gPrefixKey.clear();
  if (path.empty()) throw Fail{"model-missing"};
  auto mp = llama_model_default_params();
  mp.n_gpu_layers = 0;
  gModel = llama_model_load_from_file(path.c_str(), mp);  // llama.cpp opens UTF-8 paths with the wide API
  if (!gModel) throw Fail{"model-failed"};
  auto cp = llama_context_default_params();
  cp.n_ctx = kCtx;
  cp.n_batch = 1024;
  const int t = threads();
  cp.n_threads = t;
  cp.n_threads_batch = t;
  cp.no_perf = true;
  gCtx = llama_init_from_model(gModel, cp);
  if (!gCtx) throw Fail{"model-failed"};
  gVocab = llama_model_get_vocab(gModel);
  gPath = path;
}

static std::vector<llama_token> tokenize(const std::string& s, bool special) {
  int n = -llama_tokenize(gVocab, s.c_str(), static_cast<int>(s.size()), nullptr, 0, special, true);
  std::vector<llama_token> t(n);
  llama_tokenize(gVocab, s.c_str(), static_cast<int>(s.size()), t.data(), n, special, true);
  return t;
}

static std::string applyTemplate(const std::vector<llama_chat_message>& msgs, bool addAssistant) {
  const char* tmpl = llama_model_chat_template(gModel, nullptr);
  std::vector<char> buf(32 * 1024);
  int n = llama_chat_apply_template(tmpl, msgs.data(), msgs.size(), addAssistant, buf.data(), static_cast<int>(buf.size()));
  if (n > static_cast<int>(buf.size())) {
    buf.resize(n);
    n = llama_chat_apply_template(tmpl, msgs.data(), msgs.size(), addAssistant, buf.data(), static_cast<int>(buf.size()));
  }
  if (n < 0) throw Fail{"template"};
  return std::string(buf.data(), n);
}

struct Parts {
  std::string system;
  std::vector<std::pair<std::string, std::string>> examples;
};

static Parts readParts(const json& req) {
  Parts p;
  p.system = req.value("system", "");
  if (req.contains("examples"))
    for (const auto& e : req["examples"]) p.examples.emplace_back(e.value("user", ""), e.value("assistant", ""));
  return p;
}

static std::vector<llama_chat_message> messages(const Parts& p) {
  std::vector<llama_chat_message> m{{"system", p.system.c_str()}};
  for (const auto& e : p.examples) {
    m.push_back({"user", e.first.c_str()});
    m.push_back({"assistant", e.second.c_str()});
  }
  return m;
}

static void decodeTokens(std::vector<llama_token>& t, size_t from) {
  for (size_t i = from; i < t.size();) {
    const int n = static_cast<int>(std::min<size_t>(1024, t.size() - i));
    if (llama_decode(gCtx, llama_batch_get_one(t.data() + i, n)) != 0) throw Fail{"decode"};
    i += n;
  }
}

/** Puts the fixed part (rules and examples) into the context once. */
static void warmPrefix(const Parts& p) {
  const std::string key = p.system + std::to_string(p.examples.size()) + (p.examples.empty() ? "" : p.examples.back().second);
  if (key == gPrefixKey) return;
  llama_memory_clear(llama_get_memory(gCtx), true);
  auto text = applyTemplate(messages(p), false);
  gPrefix = tokenize(text, true);
  decodeTokens(gPrefix, 0);
  gPrefixKey = key;
}

static std::string format(const json& req) {
  load(req.value("model", ""));
  const Parts p = readParts(req);
  warmPrefix(p);
  std::string user = req.value("prompt", "");
  std::vector<llama_chat_message> all = messages(p);
  all.push_back({"user", user.c_str()});
  std::vector<llama_token> tokens = tokenize(applyTemplate(all, true), true);
  // The fixed part must really be the start, or the cached context means nothing.
  size_t shared = 0;
  while (shared < gPrefix.size() && shared < tokens.size() && gPrefix[shared] == tokens[shared]) shared++;
  if (shared == 0 || static_cast<int>(tokens.size()) + req.value("maxTokens", 400) >= kCtx) throw Fail{"too-long"};
  llama_memory_seq_rm(llama_get_memory(gCtx), 0, static_cast<llama_pos>(shared), -1);
  decodeTokens(tokens, shared);

  const auto t0 = Clock::now();
  auto chain = llama_sampler_chain_init(llama_sampler_chain_default_params());
  llama_sampler_chain_add(chain, llama_sampler_init_greedy());
  std::string out;
  const int maxTokens = req.value("maxTokens", 400);
  llama_token tok = 0;
  for (int i = 0; i < maxTokens; i++) {
    if (msSince(t0) > kBudgetMs) {
      llama_sampler_free(chain);
      throw Fail{"timeout"};
    }
    tok = llama_sampler_sample(chain, gCtx, -1);
    if (llama_vocab_is_eog(gVocab, tok)) break;
    llama_sampler_accept(chain, tok);
    char piece[256];
    const int n = llama_token_to_piece(gVocab, tok, piece, sizeof(piece), 0, false);
    if (n > 0) out.append(piece, static_cast<size_t>(n));
    if (llama_decode(gCtx, llama_batch_get_one(&tok, 1)) != 0) {
      llama_sampler_free(chain);
      throw Fail{"decode"};
    }
  }
  llama_sampler_free(chain);
  return out;
}

int main() {
  _setmode(_fileno(stdin), _O_BINARY);
  _setmode(_fileno(stdout), _O_BINARY);
  llama_log_set([](ggml_log_level, const char*, void*) {}, nullptr);
  llama_backend_init();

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
    const int id = req.value("id", -1);
    const std::string cmd = req.value("cmd", "");
    const auto t0 = Clock::now();
    try {
      if (cmd == "ping") {
        writeLine({{"id", id}, {"ok", true}, {"result", json::object()}});
      } else if (cmd == "smart-warm") {
        load(req.value("model", ""));
        warmPrefix(readParts(req));
        writeLine({{"id", id}, {"ok", true}, {"result", {{"ms", std::round(msSince(t0))}, {"prefixTokens", gPrefix.size()}}}});
      } else if (cmd == "format") {
        const std::string text = format(req);
        writeLine({{"id", id}, {"ok", true}, {"result", {{"text", text}, {"modelMs", std::round(msSince(t0))}}}});
      } else {
        writeLine({{"id", id}, {"ok", false}, {"error", "unknown-command"}});
      }
    } catch (const Fail& f) {
      writeLine({{"id", id}, {"ok", false}, {"error", f.code}});
    } catch (const std::exception&) {
      writeLine({{"id", id}, {"ok", false}, {"error", "failed"}});
    }
  }
  _exit(0);
}
