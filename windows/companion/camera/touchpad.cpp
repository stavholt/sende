// Sende as a real touchpad for Windows (Windows 11 24H2 and newer). Windows itself makes the gestures out of the fingers.
//   touchpad.exe WIDTH HEIGHT      the size of the pad in hundredths of a millimetre
// One line for each moment on standard input:  f N  ID X Y  ID X Y ...    (the fingers that are down, in the same unit)
// Answers "ready", or "no REASON" and ends. Without news for a moment, all fingers are lifted, so nothing stays pressed.
#define WIN32_LEAN_AND_MEAN
#undef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

// From Microsoft's documentation of CreateSyntheticPointerDevice2. The older development kit doesn't have it yet.
struct CreationParams { POINTER_INPUT_TYPE type; ULONG maxCount; POINTER_FEEDBACK_MODE feedback; HMONITOR monitor; ULONG width, height; ULONG options; };
using Create2 = HSYNTHETICPOINTERDEVICE(WINAPI*)(CreationParams*);
static const ULONG PHYSICAL_SIZE = 1;

struct Finger { int id; LONG x, y; };
static std::mutex lock;
static std::condition_variable news;
static std::vector<Finger> now;
static bool fresh = false, over = false;

static void read() {
    static char line[1000];
    while (fgets(line, sizeof line, stdin)) {
        char* p = line;
        if (*p++ != 'f') continue;
        std::vector<Finger> f;
        const long n = strtol(p, &p, 10);
        for (long i = 0; i < n && i < 5; i++) { Finger x; x.id = strtol(p, &p, 10); x.x = strtol(p, &p, 10); x.y = strtol(p, &p, 10); f.push_back(x); }
        { std::unique_lock<std::mutex> l(lock); // A finger that came or went is never skipped, only movement in between.
          news.wait_for(l, std::chrono::milliseconds(30), [&] { return !fresh || f.size() == now.size(); }); now = f; fresh = true; }
        news.notify_all();
    }
    { std::lock_guard<std::mutex> l(lock); over = true; } news.notify_all();
}

int main(int argc, char** argv) {
    const ULONG w = argc > 2 ? strtoul(argv[1], nullptr, 10) : 6000, h = argc > 2 ? strtoul(argv[2], nullptr, 10) : 9000;
    const auto create = reinterpret_cast<Create2>(GetProcAddress(GetModuleHandleW(L"user32.dll"), "CreateSyntheticPointerDevice2"));
    if (!create) { puts("no This Windows is too old for it."); fflush(stdout); return 1; }
    CreationParams c = {PT_TOUCHPAD, 5, POINTER_FEEDBACK_NONE, nullptr, w, h, PHYSICAL_SIZE};
    const HSYNTHETICPOINTERDEVICE pad = create(&c);
    if (!pad) { printf("no Windows refused it (%lu).\n", GetLastError()); fflush(stdout); return 1; }
    puts("ready"); fflush(stdout);
    if (argc > 3 && !strcmp(argv[3], "--check")) { DestroySyntheticPointerDevice(pad); return 0; }
    std::thread(read).detach();

    std::map<int, Finger> down;       // by the phone's number
    std::map<int, UINT32> numbers;    // Windows wants small numbers of its own
    bool told = false;
    for (;;) {
        std::vector<Finger> f;
        {
            std::unique_lock<std::mutex> l(lock);
            // Windows takes a finger for lost when it isn't mentioned for a while, so resting fingers are repeated.
            const bool came = news.wait_for(l, std::chrono::milliseconds(down.empty() ? 1000 : 15), [] { return fresh || over; });
            if (over && !fresh) f.clear(); else if (came) f = now; else for (auto& d : down) f.push_back(d.second);
            static ULONGLONG last = 0; if (came) last = GetTickCount64();
            // The phone went silent with a finger down, such as when the connection broke.
            if (!came && GetTickCount64() - last > 1500) f.clear();
            fresh = false;
            if (over && down.empty()) break;
        }
        news.notify_all();
        std::map<int, Finger> next; for (auto& x : f) next[x.id] = x;
        std::vector<POINTER_TYPE_INFO> all;
        const auto add = [&](const Finger& x, POINTER_FLAGS flags) {
            POINTER_TYPE_INFO i = {}; i.type = PT_TOUCHPAD;
            auto& p = i.touchInfo.pointerInfo; p.pointerType = PT_TOUCHPAD; p.pointerId = numbers[x.id]; p.pointerFlags = flags | POINTER_FLAG_CONFIDENCE;
            p.ptHimetricLocation.x = min(max(x.x, 0L), LONG(w) - 1); p.ptHimetricLocation.y = min(max(x.y, 0L), LONG(h) - 1);
            all.push_back(i);
        };
        for (auto& d : down) if (!next.count(d.first)) add(d.second, 0);
        for (auto& x : next) {
            if (!numbers.count(x.first)) { UINT32 n = 0; for (bool taken = true; taken; ) { taken = false; for (auto& u : numbers) if (u.second == n) { n++; taken = true; } } numbers[x.first] = n; }
            add(x.second, POINTER_FLAG_INRANGE | POINTER_FLAG_INCONTACT);
        }
        if (!all.empty() && !InjectSyntheticPointerInput(pad, all.data(), UINT32(all.size())) && !told) { told = true; printf("no Windows didn't take the movement (%lu).\n", GetLastError()); fflush(stdout); }
        for (auto& d : down) if (!next.count(d.first)) numbers.erase(d.first);
        down = next;
    }
    DestroySyntheticPointerDevice(pad);
    return 0;
}
