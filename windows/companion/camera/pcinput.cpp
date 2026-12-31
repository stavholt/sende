// Mouse and keys for the phone's touchpad. One command per line on standard input:
//   move DX DY | click left|right | scroll DY | key NAME | type HEX (UTF-16) | lock
//   combo ctrl+shift+m | back N | switch HEX | closewindow | watch
// After "watch" it says on standard output what's in front ("front EXE HEX-TITLE ELEVATED") and whether
// another program uses the microphone or camera ("meeting 0|1"). "did 1|0" answers switch and closewindow.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <atomic>
#include <cctype>
#include <cstdio>
#include <cstring>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

static void send(INPUT* i, int n) { SendInput(n, i, sizeof(INPUT)); }
static void mouse(DWORD flags, LONG dx = 0, LONG dy = 0, DWORD data = 0) { INPUT i = {}; i.type = INPUT_MOUSE; i.mi.dwFlags = flags; i.mi.dx = dx; i.mi.dy = dy; i.mi.mouseData = data; send(&i, 1); }
static void key(WORD vk) { INPUT i[2] = {}; i[0].type = i[1].type = INPUT_KEYBOARD; i[0].ki.wVk = i[1].ki.wVk = vk; i[1].ki.dwFlags = KEYEVENTF_KEYUP; send(i, 2); }
static void letter(wchar_t c) { INPUT i[2] = {}; i[0].type = i[1].type = INPUT_KEYBOARD; i[0].ki.wScan = i[1].ki.wScan = c; i[0].ki.dwFlags = KEYEVENTF_UNICODE; i[1].ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP; send(i, 2); }

static UINT format(const wchar_t* name) { return RegisterClipboardFormatW(name); }

/** Password managers mark what they copy, so that it isn't kept or shared. Unsure counts as private. */
static bool isPrivate() {
    if (IsClipboardFormatAvailable(format(L"ExcludeClipboardContentFromMonitorProcessing")) || IsClipboardFormatAvailable(format(L"Clipboard Viewer Ignore"))) return true;
    for (const wchar_t* name : {L"CanIncludeInClipboardHistory", L"CanUploadToCloudClipboard"}) {
        if (!IsClipboardFormatAvailable(format(name))) continue;
        bool open = false;
        for (int i = 0; i < 20 && !(open = OpenClipboard(nullptr)); i++) Sleep(15);
        if (!open) return true;
        const HANDLE h = GetClipboardData(format(name));
        const DWORD* v = h ? static_cast<const DWORD*>(GlobalLock(h)) : nullptr;
        const bool no = !v || GlobalSize(h) < sizeof(DWORD) || *v == 0;
        if (v) GlobalUnlock(h);
        CloseClipboard();
        if (no) return true;
    }
    return false;
}

/** Tries it on a clipboard of its own, so the one in use isn't touched. */
static int testPrivate() {
    const HWINSTA own = CreateWindowStationW(nullptr, 0, WINSTA_ALL_ACCESS, nullptr);
    if (!own || !SetProcessWindowStation(own)) { puts("no test clipboard"); return 2; }
    int wrong = 0;
    auto with = [&](const wchar_t* name, DWORD value, bool expected) {
        if (!OpenClipboard(nullptr)) { wrong++; return; }
        EmptyClipboard();
        auto put = [](UINT f, const void* data, size_t n) { const HGLOBAL g = GlobalAlloc(GMEM_MOVEABLE, n); memcpy(GlobalLock(g), data, n); GlobalUnlock(g); SetClipboardData(f, g); };
        put(CF_UNICODETEXT, L"text", 10);
        if (name) put(format(name), &value, sizeof value);
        CloseClipboard();
        const bool is = isPrivate();
        printf("%ls %lu: %s\n", name ? name : L"plain text", value, is ? "private" : "shared");
        if (is != expected) wrong++;
    };
    with(nullptr, 0, false);
    with(L"ExcludeClipboardContentFromMonitorProcessing", 1, true);
    with(L"Clipboard Viewer Ignore", 1, true);
    with(L"CanIncludeInClipboardHistory", 0, true);
    with(L"CanIncludeInClipboardHistory", 1, false);
    with(L"CanUploadToCloudClipboard", 0, true);
    printf("wrong: %d\n", wrong);
    return wrong ? 1 : 0;
}

static std::mutex out;
static void say(const std::string& t) { std::lock_guard<std::mutex> l(out); fputs((t + "\n").c_str(), stdout); fflush(stdout); }
static std::string hex(const std::wstring& w) { std::string s; char b[5]; for (wchar_t c : w) { sprintf(b, "%04x", unsigned(c)); s += b; } return s; }
static std::wstring unhex(const char* p) { std::wstring w; unsigned c; for (; strlen(p) >= 4 && sscanf(p, "%4x", &c) == 1; p += 4) w += wchar_t(c); return w; }

/** Shortcuts such as "ctrl+shift+m", "alt+tab" or "win+d". */
static void combo(const std::string& text) {
    static const std::map<std::string, WORD> names = {{"ctrl", VK_CONTROL}, {"shift", VK_SHIFT}, {"alt", VK_MENU}, {"win", VK_LWIN}, {"tab", VK_TAB}, {"enter", VK_RETURN}, {"esc", VK_ESCAPE}, {"space", VK_SPACE}, {"back", VK_BACK}, {"del", VK_DELETE},
        {"left", VK_LEFT}, {"right", VK_RIGHT}, {"up", VK_UP}, {"down", VK_DOWN}, {"home", VK_HOME}, {"end", VK_END}, {"pageup", VK_PRIOR}, {"pagedown", VK_NEXT}, {"stop", VK_MEDIA_STOP}, {"play", VK_MEDIA_PLAY_PAUSE}, {"next", VK_MEDIA_NEXT_TRACK}, {"previous", VK_MEDIA_PREV_TRACK}, {".", VK_OEM_PERIOD}, {"plus", VK_OEM_PLUS}, {"minus", VK_OEM_MINUS}};
    std::vector<WORD> v;
    for (size_t a = 0; a <= text.size();) {
        size_t b = text.find('+', a); if (b == std::string::npos) b = text.size();
        const std::string w = text.substr(a, b - a); a = b + 1;
        const auto n = names.find(w); int f = 0;
        if (n != names.end()) v.push_back(n->second);
        else if (w.size() == 1 && isalnum(static_cast<unsigned char>(w[0]))) v.push_back(WORD(toupper(w[0])));
        else if (w.size() > 1 && w[0] == 'f' && (f = atoi(w.c_str() + 1)) >= 1 && f <= 12) v.push_back(WORD(VK_F1 + f - 1));
        else return; // unknown: better nothing than half a shortcut
    }
    if (v.empty() || v.size() > 4) return;
    std::vector<INPUT> i;
    const auto put = [&](WORD k, DWORD up) { INPUT x = {}; x.type = INPUT_KEYBOARD; x.ki.wVk = k; x.ki.dwFlags = up | (k >= VK_PRIOR && k <= VK_DELETE || k == VK_LWIN ? KEYEVENTF_EXTENDEDKEY : 0); i.push_back(x); };
    for (WORD k : v) put(k, 0);
    for (size_t k = v.size(); k--;) put(v[k], KEYEVENTF_KEYUP);
    send(i.data(), int(i.size()));
}

static std::wstring lower(std::wstring s) { CharLowerBuffW(&s[0], DWORD(s.size())); return s; }
static std::wstring title(HWND w) { wchar_t t[400] = L""; GetWindowTextW(w, t, 400); return t; }
/** The program's file name, and whether it runs as administrator. Windows doesn't let us type into those. */
static std::wstring program(HWND w, bool* high = nullptr) {
    DWORD id = 0; GetWindowThreadProcessId(w, &id);
    const HANDLE p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, id);
    if (!p) { if (high) *high = true; return L""; }
    wchar_t path[MAX_PATH * 2] = L""; DWORD n = MAX_PATH * 2; QueryFullProcessImageNameW(p, 0, path, &n);
    if (high) { HANDLE t = nullptr; TOKEN_ELEVATION e = {}; DWORD got = 0; *high = !OpenProcessToken(p, TOKEN_QUERY, &t) || (GetTokenInformation(t, TokenElevation, &e, sizeof e, &got) && e.TokenIsElevated); if (t) CloseHandle(t); }
    CloseHandle(p);
    const std::wstring s = path; const size_t i = s.find_last_of(L'\\');
    return lower(i == std::wstring::npos ? s : s.substr(i + 1));
}
/** The best open window for a spoken name: its program first, then its title. */
static HWND find(const std::wstring& name) {
    struct Look { std::wstring want; HWND program, title; } l = {lower(name), nullptr, nullptr};
    EnumWindows([](HWND w, LPARAM p) -> BOOL {
        auto& l = *reinterpret_cast<Look*>(p);
        if (!IsWindowVisible(w) || GetWindow(w, GW_OWNER) || !GetWindowTextLengthW(w) || (GetWindowLongW(w, GWL_EXSTYLE) & WS_EX_TOOLWINDOW)) return TRUE;
        if (!l.program && program(w).rfind(l.want, 0) == 0) l.program = w;
        if (!l.title && lower(title(w)).find(l.want) != std::wstring::npos) l.title = w;
        return TRUE;
    }, reinterpret_cast<LPARAM>(&l));
    return l.program ? l.program : l.title;
}
static bool bring(HWND w) {
    if (!w) return false;
    if (IsIconic(w)) ShowWindow(w, SW_RESTORE);
    // Windows lets a program change the front window only right after input of its own.
    INPUT i[2] = {}; i[0].type = i[1].type = INPUT_KEYBOARD; i[0].ki.wVk = i[1].ki.wVk = 0xFF; i[1].ki.dwFlags = KEYEVENTF_KEYUP; send(i, 2);
    SetForegroundWindow(w); Sleep(120);
    return GetForegroundWindow() == w;
}

/** Windows keeps a list of what uses the microphone and camera. A program without a stop time is using it now. */
static bool uses(HKEY from, const wchar_t* path, int deep) {
    HKEY k; if (RegOpenKeyExW(from, path, 0, KEY_READ, &k)) return false;
    bool yes = false; wchar_t n[600];
    for (DWORD i = 0; !yes; i++) {
        DWORD len = 600; if (RegEnumKeyExW(k, i, n, &len, nullptr, nullptr, nullptr, nullptr)) break;
        const std::wstring s = lower(n);
        if (s.find(L"sende.exe") != std::wstring::npos || s.find(L"electron.exe") != std::wstring::npos) continue;
        ULONGLONG stop = 1, start = 0; DWORD z = 8;
        if (!RegGetValueW(k, n, L"LastUsedTimeStop", RRF_RT_REG_QWORD, nullptr, &stop, &z) && !stop) { z = 8; yes = !RegGetValueW(k, n, L"LastUsedTimeStart", RRF_RT_REG_QWORD, nullptr, &start, &z) && start; }
        if (!yes && deep) yes = uses(k, n, deep - 1);
    }
    RegCloseKey(k); return yes;
}
static bool meeting() {
    for (const wchar_t* d : {L"microphone", L"webcam"}) if (uses(HKEY_CURRENT_USER, (std::wstring(L"Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\") + d).c_str(), 1)) return true;
    return false;
}
static void watch() {
    std::string before; int was = -1;
    for (int n = 0;; n++) {
        const HWND w = GetForegroundWindow();
        if (w) { bool high = false; const std::wstring p = program(w, &high); std::string now; for (wchar_t c : p) now += c < 127 && c > 32 ? char(c) : '_'; now = "front " + (now.empty() ? "?" : now) + " " + hex(title(w).substr(0, 200)) + (high ? " 1" : " 0"); if (now != before) { before = now; say(now); } }
        if (n % 10 == 0) { const int m = meeting(); if (m != was) { was = m; say(m ? "meeting 1" : "meeting 0"); } }
        Sleep(300);
    }
}

int main(int argc, char** argv) {
    if (argc > 1 && !strcmp(argv[1], "--private")) { puts(isPrivate() ? "private" : "shared"); return 0; }
    if (argc > 1 && !strcmp(argv[1], "--test-private")) return testPrivate();
    const std::map<std::string, WORD> keys = {{"PageUp", VK_PRIOR}, {"PageDown", VK_NEXT}, {"F5", VK_F5}, {"Escape", VK_ESCAPE}, {"Enter", VK_RETURN}, {"Backspace", VK_BACK},
        {"VolumeUp", VK_VOLUME_UP}, {"VolumeDown", VK_VOLUME_DOWN}, {"VolumeMute", VK_VOLUME_MUTE}, {"MediaPlayPause", VK_MEDIA_PLAY_PAUSE}};
    static char line[70000];
    double restX = 0, restY = 0, restScroll = 0;
    std::set_terminate([] { _exit(1); });
    while (fgets(line, sizeof line, stdin)) {
        double x, y;
        char word[40];
        if (sscanf(line, "move %lf %lf", &x, &y) == 2) { restX += x; restY += y; const LONG a = LONG(restX), b = LONG(restY); restX -= a; restY -= b; if (a || b) mouse(MOUSEEVENTF_MOVE, a, b); }
        else if (sscanf(line, "scroll %lf", &y) == 1) { restScroll += y; const LONG a = LONG(restScroll); restScroll -= a; if (a) mouse(MOUSEEVENTF_WHEEL, 0, 0, DWORD(a)); }
        else if (sscanf(line, "click %39s", word) == 1) { const bool r = !strcmp(word, "right"); mouse(r ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_LEFTDOWN); mouse(r ? MOUSEEVENTF_RIGHTUP : MOUSEEVENTF_LEFTUP); }
        else if (sscanf(line, "key %39s", word) == 1) { auto k = keys.find(word); if (k != keys.end()) key(k->second); }
        else if (!strncmp(line, "type ", 5)) { unsigned c; int count = 0; for (const char* p = line + 5; sscanf(p, "%4x", &c) == 1 && strlen(p) >= 4; p += 4) { if (c == 10) key(VK_RETURN); else letter(wchar_t(c)); if (++count % 40 == 0) Sleep(8); } }
        else if (!strncmp(line, "lock", 4)) LockWorkStation();
        else if (sscanf(line, "combo %39s", word) == 1) combo(word);
        else if (int n = 0; sscanf(line, "back %d", &n) == 1) { for (; n > 0 && n < 100000; n--) { key(VK_BACK); if (n % 50 == 0) Sleep(10); } }
        else if (!strncmp(line, "switch ", 7)) say(bring(find(unhex(line + 7))) ? "did 1" : "did 0");
        else if (!strncmp(line, "closewindow", 11)) { const HWND w = GetForegroundWindow(); const std::wstring p = w ? program(w) : L""; const bool ok = w && p != L"explorer.exe" ; if (ok) PostMessageW(w, WM_CLOSE, 0, 0); say(ok ? "did 1" : "did 0"); }
        else if (!strncmp(line, "watch", 5)) { static bool on = false; if (!on) { on = true; std::thread(watch).detach(); } }
    }
}
