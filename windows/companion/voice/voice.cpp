// Turns speech into text on this laptop, with transcribe.cpp (MIT) and the voice model that Sende downloaded.
//   voice.exe FOLDER MODEL     FOLDER holds transcribe.dll. UTF-8 paths.
// Standard input, one line each:  load | free | run ID BYTES CLEAN   (then BYTES of 16-bit mono sound, 16000 a second)
// Standard output, one line each: ready DEVICE | freed | text ID MS HEX(UTF-8) | error ID MESSAGE
// The sound is only ever in memory. The helper ends when Sende does.
#define WIN32_LEAN_AND_MEAN
#define TRANSCRIBE_STATIC
#include <windows.h>
#include <fcntl.h>
#include <io.h>
#include <cstdio>
#include <string>
#include <vector>
#include "transcribe/transcribe.h"

#define USED(X) X(init_backends) X(status_string) X(device_count) X(device_get) X(device_info_init) X(device_get_info) X(log_set) \
    X(model_load_params_init) X(session_params_init) X(open) X(close) X(run_params_init) X(run) X(full_text)
#define DECLARE(n) static decltype(&transcribe_##n) t_##n;
USED(DECLARE)

static std::wstring wide(const char* s) { const int n = MultiByteToWideChar(CP_UTF8, 0, s, -1, nullptr, 0); std::wstring w(n ? n - 1 : 0, 0); MultiByteToWideChar(CP_UTF8, 0, s, -1, &w[0], n); return w; }
static std::string narrow(const std::wstring& w) { const int n = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), -1, nullptr, 0, nullptr, nullptr); std::string s(n ? n - 1 : 0, 0); WideCharToMultiByte(CP_UTF8, 0, w.c_str(), -1, &s[0], n, nullptr, nullptr); return s; }
static void say(const std::string& s) { fwrite(s.data(), 1, s.size(), stdout); fputc('\n', stdout); fflush(stdout); }
static void quiet(transcribe_log_level, const char*, void*) {}

static bool line(std::string& s) { s.clear(); for (int c; (c = getchar()) != EOF;) { if (c == '\n') return true; if (c != '\r' && s.size() < 200) s += char(c); } return false; }

static transcribe_session* session = nullptr;
static std::string device;

/** The laptop's own graphics card if there is one, then whatever else works. */
static std::string load(const std::string& model) {
    if (session) return "";
    transcribe_session_params sp; t_session_params_init(&sp);
    std::string why = "no device";
    for (int kind : {TRANSCRIBE_DEVICE_TYPE_GPU, TRANSCRIBE_DEVICE_TYPE_IGPU, TRANSCRIBE_DEVICE_TYPE_CPU})
        for (int i = 0; i < t_device_count(); i++) {
            transcribe_device_info d; t_device_info_init(&d);
            const transcribe_device_t at = t_device_get(i);
            if (t_device_get_info(at, &d) != TRANSCRIBE_OK || d.device_type != kind) continue;
            transcribe_model_load_params lp; t_model_load_params_init(&lp); lp.device = at;
            const transcribe_status s = t_open(model.c_str(), &lp, &sp, &session);
            if (s == TRANSCRIBE_OK) { device = d.description ? d.description : d.name ? d.name : "?"; return ""; }
            session = nullptr; why = t_status_string(s);
        }
    return why;
}

int wmain(int argc, wchar_t** argv) {
    if (argc < 3) return 2;
    _setmode(_fileno(stdin), _O_BINARY); _setmode(_fileno(stdout), _O_BINARY);
    const std::wstring folder = argv[1];
    const std::string model = narrow(argv[2]);
    // Only this folder and Windows itself are searched for the library's own parts.
    const HMODULE lib = LoadLibraryExW((folder + L"\\transcribe.dll").c_str(), nullptr, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!lib) { say("error 0 library " + std::to_string(GetLastError())); return 3; }
#define FIND(n) if (!(t_##n = reinterpret_cast<decltype(t_##n)>(GetProcAddress(lib, "transcribe_" #n)))) { say("error 0 missing " #n); return 3; }
    USED(FIND)
    t_log_set(quiet, nullptr);
    if (t_init_backends(narrow(folder).c_str()) != TRANSCRIBE_OK) { say("error 0 backends"); return 3; }
    std::string l;
    while (line(l)) {
        if (l == "load") { const std::string e = load(model); say(e.empty() ? "ready " + device : "error 0 " + e); continue; }
        if (l == "free") { if (session) t_close(session); session = nullptr; say("freed"); continue; }
        unsigned id, bytes; int clean;
        if (sscanf(l.c_str(), "run %u %u %d", &id, &bytes, &clean) != 3 || bytes > 16000u * 2 * 1800) return 4;
        std::vector<short> pcm(bytes / 2);
        if (fread(pcm.data(), 1, bytes, stdin) != bytes) return 0;
        const std::string n = std::to_string(id), e = load(model);
        if (!e.empty()) { say("error " + n + " " + e); continue; }
        std::vector<float> f(pcm.size());
        for (size_t i = 0; i < f.size(); i++) f[i] = pcm[i] / 32768.f;
        transcribe_run_params p; t_run_params_init(&p);
        p.language = "en"; p.transcript_style = clean ? TRANSCRIBE_TRANSCRIPT_STYLE_CLEAN : TRANSCRIBE_TRANSCRIPT_STYLE_VERBATIM;
        const ULONGLONG t = GetTickCount64();
        const transcribe_status s = t_run(session, f.data(), int(f.size()), &p);
        SecureZeroMemory(f.data(), f.size() * sizeof(float)); SecureZeroMemory(pcm.data(), pcm.size() * 2);
        if (s != TRANSCRIBE_OK && s != TRANSCRIBE_ERR_OUTPUT_TRUNCATED) { if (s == TRANSCRIBE_ERR_INPUT_TOO_SHORT) say("text " + n + " 0 "); else say("error " + n + " " + t_status_string(s)); continue; }
        const char* text = t_full_text(session);
        std::string hex; char h[3];
        for (const char* c = text ? text : ""; *c; c++) { sprintf(h, "%02x", static_cast<unsigned char>(*c)); hex += h; }
        say("text " + n + " " + std::to_string(GetTickCount64() - t) + " " + hex);
    }
    return 0;
}
