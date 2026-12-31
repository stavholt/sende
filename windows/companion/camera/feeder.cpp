// Shows the phone's camera as "Sende Camera", which other apps can choose as a webcam.
//   feeder PORT WIDTH HEIGHT           takes scrcpy's camera stream from localhost:PORT
//                                      and listens for: mirror 0|1, turn 0|90|180|270
//   feeder --register DLL64 DLL32      adds "Sende Camera" for this Windows user (no administrator needed)
//   feeder --unregister
// Says on standard output: live, watching, idle, fps N, and ends with a reason.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <winsock2.h>
#include <ws2tcpip.h>
#include <mfapi.h>
#include <mferror.h>
#include <mfidl.h>
#include <mftransform.h>
#include <wmcodecdsp.h>
#include <codecapi.h>
#include <strmif.h>
#include <uuids.h>
#include <wrl/client.h>
#include <tmmintrin.h>
#include <algorithm>
#include <atomic>
#include <thread>
#include <cstdint>
#include <cstdio>
#include <string>
#include <vector>
#include "softcam/softcam/softcam.h"
using Microsoft::WRL::ComPtr;

/** Part of DirectShow, but missing from the current Windows headers. */
struct __declspec(uuid("97f7c4d4-547b-4a5f-8332-536430ad2e4d")) IAMFilterData : IUnknown {
    virtual HRESULT __stdcall ParseFilterData(BYTE* data, ULONG size, BYTE** filter) = 0;
    virtual HRESULT __stdcall CreateFilterData(REGFILTER2* filter, BYTE** data, ULONG* size) = 0;
};

static int fail(const char* why) { puts(why); return 1; }

// ------------------------------------------------------------ adding the camera to Windows

// The same id as in softcam.cpp.
static const CLSID CAMERA = {0x5422c17f, 0xbb73, 0x4e82, {0x9b, 0xc7, 0xbd, 0xda, 0x67, 0x7a, 0xa5, 0x07}};
static const wchar_t NAME[] = L"Sende Camera";

static std::wstring text(const GUID& g) { wchar_t s[40]; StringFromGUID2(g, s, 40); return s; }

static bool put(const std::wstring& key, const wchar_t* name, const std::wstring& value, REGSAM view) {
    HKEY k;
    if (RegCreateKeyExW(HKEY_CURRENT_USER, key.c_str(), 0, nullptr, 0, KEY_WRITE | view, nullptr, &k, nullptr)) return false;
    bool ok = !RegSetValueExW(k, name, 0, REG_SZ, (const BYTE*)value.c_str(), DWORD((value.size() + 1) * 2));
    RegCloseKey(k);
    return ok;
}

static bool addCamera(const wchar_t* dll, REGSAM view) {
    const std::wstring root = L"Software\\Classes\\CLSID\\", me = root + text(CAMERA), list = root + text(CLSID_VideoInputDeviceCategory) + L"\\Instance\\" + text(CAMERA);
    bool ok = put(me, nullptr, NAME, view) && put(me + L"\\InprocServer32", nullptr, dll, view) && put(me + L"\\InprocServer32", L"ThreadingModel", L"Both", view)
        && put(list, L"CLSID", text(CAMERA), view) && put(list, L"FriendlyName", NAME, view);
    // How DirectShow describes a source with one video output.
    ComPtr<IAMFilterData> data;
    const REGPINTYPES type = {&MEDIATYPE_Video, &GUID_NULL};
    REGFILTERPINS pin = {const_cast<LPWSTR>(L"Output"), FALSE, TRUE, FALSE, FALSE, &GUID_NULL, nullptr, 1, &type};
    REGFILTER2 about = {1, MERIT_DO_NOT_USE};
    about.cPins = 1;
    about.rgPins = &pin;
    BYTE* bytes = nullptr;
    ULONG size = 0;
    if (ok && SUCCEEDED(CoCreateInstance(CLSID_FilterMapper2, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&data))) && SUCCEEDED(data->CreateFilterData(&about, &bytes, &size))) {
        HKEY k;
        ok = !RegCreateKeyExW(HKEY_CURRENT_USER, list.c_str(), 0, nullptr, 0, KEY_WRITE | view, nullptr, &k, nullptr);
        if (ok) { ok = !RegSetValueExW(k, L"FilterData", 0, REG_BINARY, bytes, size); RegCloseKey(k); }
        CoTaskMemFree(bytes);
    }
    return ok;
}

static void removeCamera(REGSAM view) {
    HKEY k;
    if (RegOpenKeyExW(HKEY_CURRENT_USER, L"Software\\Classes\\CLSID", 0, KEY_ALL_ACCESS | view, &k)) return;
    RegDeleteTreeW(k, text(CAMERA).c_str());
    RegDeleteTreeW(k, (text(CLSID_VideoInputDeviceCategory) + L"\\Instance\\" + text(CAMERA)).c_str());
    RegCloseKey(k);
}

// ------------------------------------------------------------ the stream from the phone

static bool readAll(SOCKET s, uint8_t* to, size_t n) {
    while (n) { int r = recv(s, (char*)to, int(std::min<size_t>(n, 1 << 20)), 0); if (r <= 0) return false; to += r; n -= r; }
    return true;
}
static uint32_t be32(const uint8_t* p) { return uint32_t(p[0]) << 24 | p[1] << 16 | p[2] << 8 | p[3]; }

/** The tunnel accepts us before the phone is ready, so try until the first byte arrives. */
static SOCKET dial(int port) {
    for (int i = 0; i < 100; i++) {
        SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
        sockaddr_in a = {};
        a.sin_family = AF_INET;
        a.sin_port = htons((u_short)port);
        a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        uint8_t first;
        if (!connect(s, (sockaddr*)&a, sizeof a) && recv(s, (char*)&first, 1, 0) == 1) {
            int on = 1, room = 1 << 20;
            setsockopt(s, IPPROTO_TCP, TCP_NODELAY, (char*)&on, sizeof on);
            setsockopt(s, SOL_SOCKET, SO_RCVBUF, (char*)&room, sizeof room);
            return s;
        }
        closesocket(s);
        Sleep(100);
    }
    return INVALID_SOCKET;
}

// ------------------------------------------------------------ decoding and showing

struct Picture { int w = 0, h = 0, stride = 0, rows = 0, x = 0, y = 0; bool hd = true; };

/** The usual case, the picture already has the camera's size: eight dots at a time. */
static void drawSame(const uint8_t* data, const Picture& p, uint8_t* out, int W, int H, int rv, int gu, int gv, int bu) {
    const uint8_t* uv = data + size_t(p.stride) * p.rows;
    const __m128i zero = _mm_setzero_si128(), low = _mm_set1_epi16(16), mid = _mm_set1_epi16(128), full = _mm_set1_epi8(-1);
    // Colour factors are 1/256; doubling the input first keeps one more bit through mulhi (>> 16).
    const __m128i ky = _mm_set1_epi16(298 * 32), krv = _mm_set1_epi16(short(rv * 32)), kgu = _mm_set1_epi16(short(gu * 32)), kgv = _mm_set1_epi16(short(gv * 32)), kbu = _mm_set1_epi16(short(bu * 32));
    const __m128i pick0 = _mm_setr_epi8(0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14, -1, -1, -1, -1);
    std::vector<uint8_t> line(size_t(W) * 3 + 16);
    for (int j = 0; j < H; j++) {
        const uint8_t *Y = data + size_t(p.stride) * (p.y + j) + p.x, *C = uv + size_t(p.stride) * ((p.y + j) / 2) + (p.x & ~1);
        uint8_t* o = line.data();
        for (int i = 0; i < W; i += 8, o += 24) {
            // Never past the end of the picture's own memory.
            const __m128i y8 = _mm_loadl_epi64((const __m128i*)(Y + i)), c8 = _mm_loadl_epi64((const __m128i*)(C + i));
            const __m128i y = _mm_mulhi_epi16(_mm_slli_epi16(_mm_sub_epi16(_mm_unpacklo_epi8(y8, zero), low), 5), ky);
            const __m128i c = _mm_slli_epi16(_mm_sub_epi16(_mm_unpacklo_epi8(c8, zero), mid), 5);
            const __m128i u = _mm_shufflehi_epi16(_mm_shufflelo_epi16(c, _MM_SHUFFLE(2, 2, 0, 0)), _MM_SHUFFLE(2, 2, 0, 0)), v = _mm_shufflehi_epi16(_mm_shufflelo_epi16(c, _MM_SHUFFLE(3, 3, 1, 1)), _MM_SHUFFLE(3, 3, 1, 1));
            const __m128i two = _mm_set1_epi16(2);
            const __m128i b = _mm_srai_epi16(_mm_add_epi16(_mm_add_epi16(y, _mm_mulhi_epi16(u, kbu)), two), 2);
            const __m128i g = _mm_srai_epi16(_mm_add_epi16(_mm_sub_epi16(_mm_sub_epi16(y, _mm_mulhi_epi16(u, kgu)), _mm_mulhi_epi16(v, kgv)), two), 2);
            const __m128i r = _mm_srai_epi16(_mm_add_epi16(_mm_add_epi16(y, _mm_mulhi_epi16(v, krv)), two), 2);
            const __m128i bg = _mm_unpacklo_epi8(_mm_packus_epi16(b, b), _mm_packus_epi16(g, g)), ra = _mm_unpacklo_epi8(_mm_packus_epi16(r, r), full);
            _mm_storeu_si128((__m128i*)o, _mm_shuffle_epi8(_mm_unpacklo_epi16(bg, ra), pick0));
            _mm_storeu_si128((__m128i*)(o + 12), _mm_shuffle_epi8(_mm_unpackhi_epi16(bg, ra), pick0));
        }
        memcpy(out + size_t(j) * W * 3, line.data(), size_t(W) * 3);
    }
}

/** NV12 to blue-green-red, fitted into the camera's size with black around it if the shape differs. */
static void draw(const uint8_t* data, const Picture& p, uint8_t* out, int W, int H) {
    int w = W, h = int(int64_t(p.h) * W / p.w);
    if (h > H) { h = H; w = int(int64_t(p.w) * H / p.h); }
    w &= ~1; h &= ~1;
    const int left = (W - w) / 2, top = (H - h) / 2;
    if (w != W || h != H) memset(out, 0, size_t(W) * H * 3);
    // Standard colours: BT.709 for HD, BT.601 for smaller.
    const int rv = p.hd ? 459 : 409, gu = p.hd ? 55 : 100, gv = p.hd ? 136 : 208, bu = p.hd ? 541 : 516;
    if (p.w == W && p.h == H && W % 8 == 0) return drawSame(data, p, out, W, H, rv, gu, gv, bu);
    std::vector<int> sx(w);
    for (int i = 0; i < w; i++) sx[i] = p.x + int(int64_t(i) * p.w / w);
    const uint8_t* uv = data + size_t(p.stride) * p.rows;
    auto clip = [](int v) { return uint8_t(v < 0 ? 0 : v > 255 ? 255 : v); };
    for (int j = 0; j < h; j++) {
        const int sy = p.y + int(int64_t(j) * p.h / h);
        const uint8_t *Y = data + size_t(p.stride) * sy, *C = uv + size_t(p.stride) * (sy / 2);
        uint8_t* o = out + (size_t(top + j) * W + left) * 3;
        for (int i = 0; i < w; i++, o += 3) {
            const int x = sx[i], y = 298 * (Y[x] - 16) + 128, u = C[x & ~1] - 128, v = C[x | 1] - 128;
            o[0] = clip((y + bu * u) >> 8);
            o[1] = clip((y - gu * u - gv * v) >> 8);
            o[2] = clip((y + rv * v) >> 8);
        }
    }
}

static std::atomic<int> turnBy{0};
static std::atomic<bool> mirrored{false};

/** On its side (90 or 270 degrees), for a phone that stands upright. */
static void drawTurned(const uint8_t* data, const Picture& p, uint8_t* out, int W, int H, bool left) {
    int h = H, w = int(int64_t(p.h) * H / p.w);
    if (w > W) { w = W; h = int(int64_t(p.w) * W / p.h); }
    const int x0 = (W - w) / 2, y0 = (H - h) / 2;
    memset(out, 0, size_t(W) * H * 3);
    const int rv = p.hd ? 459 : 409, gu = p.hd ? 55 : 100, gv = p.hd ? 136 : 208, bu = p.hd ? 541 : 516;
    const uint8_t* uv = data + size_t(p.stride) * p.rows;
    auto clip = [](int v) { return uint8_t(v < 0 ? 0 : v > 255 ? 255 : v); };
    std::vector<int> sy(w);
    for (int i = 0; i < w; i++) { const int k = int(int64_t(i) * p.h / w); sy[i] = p.y + (left ? k : p.h - 1 - k); }
    for (int j = 0; j < h; j++) {
        const int k = int(int64_t(j) * p.w / h), sx = p.x + (left ? p.w - 1 - k : k);
        uint8_t* o = out + (size_t(y0 + j) * W + x0) * 3;
        for (int i = 0; i < w; i++, o += 3) {
            const uint8_t* C = uv + size_t(p.stride) * (sy[i] / 2);
            const int y = 298 * (data[size_t(p.stride) * sy[i] + sx] - 16) + 128, u = C[sx & ~1] - 128, v = C[sx | 1] - 128;
            o[0] = clip((y + bu * u) >> 8); o[1] = clip((y - gu * u - gv * v) >> 8); o[2] = clip((y + rv * v) >> 8);
        }
    }
}

static void swapRow(uint8_t* a, int W) { for (uint8_t *l = a, *r = a + (size_t(W) - 1) * 3; l < r; l += 3, r -= 3) { std::swap(l[0], r[0]); std::swap(l[1], r[1]); std::swap(l[2], r[2]); } }

static void present(const uint8_t* data, const Picture& p, uint8_t* out, int W, int H) {
    const int by = turnBy;
    if (by == 90 || by == 270) drawTurned(data, p, out, W, H, by == 270); else draw(data, p, out, W, H);
    if (by == 180) {
        std::vector<uint8_t> row(size_t(W) * 3);
        for (int j = 0; j < H / 2; j++) { uint8_t *a = out + size_t(j) * W * 3, *b = out + size_t(H - 1 - j) * W * 3; memcpy(row.data(), a, row.size()); memcpy(a, b, row.size()); memcpy(b, row.data(), row.size()); }
    }
    // Half a turn is upside down plus mirrored, so mirroring cancels one of the two.
    if (mirrored != (by == 180)) for (int j = 0; j < H; j++) swapRow(out + size_t(j) * W * 3, W);
}

/** Sende says how to show the picture. When Sende goes away, so do we. */
static void listenToApp() {
    char line[64];
    while (fgets(line, sizeof line, stdin)) { int n; if (sscanf(line, "mirror %d", &n) == 1) mirrored = n != 0; else if (sscanf(line, "turn %d", &n) == 1) turnBy = ((n % 360) + 360) % 360 / 90 * 90; }
    ExitProcess(0);
}

class Decoder {
    ComPtr<IMFTransform> mft;
    Picture pic;
    ComPtr<IMFSample> out;

    HRESULT chooseOutput() {
        for (DWORD i = 0;; i++) {
            ComPtr<IMFMediaType> t;
            HRESULT hr = mft->GetOutputAvailableType(0, i, &t);
            if (FAILED(hr)) return hr;
            GUID sub;
            if (FAILED(t->GetGUID(MF_MT_SUBTYPE, &sub)) || sub != MFVideoFormat_NV12) continue;
            if (FAILED(hr = mft->SetOutputType(0, t.Get(), 0))) return hr;
            UINT32 w = 0, h = 0, stride = 0, matrix = 0;
            MFGetAttributeSize(t.Get(), MF_MT_FRAME_SIZE, &w, &h);
            pic.stride = SUCCEEDED(t->GetUINT32(MF_MT_DEFAULT_STRIDE, &stride)) && int(stride) > 0 ? int(stride) : int(w);
            pic.rows = h; pic.w = w; pic.h = h; pic.x = pic.y = 0;
            // Decoders work in blocks of 16 lines; this says which part is the real picture.
            MFVideoArea area;
            if (SUCCEEDED(t->GetBlob(MF_MT_MINIMUM_DISPLAY_APERTURE, (UINT8*)&area, sizeof area, nullptr))) { pic.w = area.Area.cx; pic.h = area.Area.cy; pic.x = area.OffsetX.value; pic.y = area.OffsetY.value; }
            pic.hd = SUCCEEDED(t->GetUINT32(MF_MT_YUV_MATRIX, &matrix)) ? matrix != MFVideoTransferMatrix_BT601 : pic.h >= 720;
            MFT_OUTPUT_STREAM_INFO info;
            if (FAILED(hr = mft->GetOutputStreamInfo(0, &info))) return hr;
            ComPtr<IMFMediaBuffer> b;
            MFCreateMemoryBuffer(std::max<DWORD>(info.cbSize, DWORD(pic.stride * pic.rows * 3 / 2)), &b);
            MFCreateSample(&out);
            return out->AddBuffer(b.Get());
        }
    }

public:
    bool open(int w, int h) {
        if (FAILED(CoCreateInstance(__uuidof(CMSH264DecoderMFT), nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&mft)))) return false;
        ComPtr<IMFAttributes> a;
        if (SUCCEEDED(mft->GetAttributes(&a))) a->SetUINT32(CODECAPI_AVLowLatencyMode, TRUE); // each picture at once
        ComPtr<IMFMediaType> t;
        MFCreateMediaType(&t);
        t->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
        t->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_H264);
        MFSetAttributeSize(t.Get(), MF_MT_FRAME_SIZE, w, h);
        return SUCCEEDED(mft->SetInputType(0, t.Get(), 0)) && SUCCEEDED(chooseOutput())
            && SUCCEEDED(mft->ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0)) && SUCCEEDED(mft->ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0));
    }

    template <class Show> bool feed(const std::vector<uint8_t>& data, LONGLONG when, Show show) {
        ComPtr<IMFMediaBuffer> b;
        ComPtr<IMFSample> s;
        BYTE* p;
        if (FAILED(MFCreateMemoryBuffer(DWORD(data.size()), &b)) || FAILED(b->Lock(&p, nullptr, nullptr))) return false;
        memcpy(p, data.data(), data.size());
        b->Unlock();
        b->SetCurrentLength(DWORD(data.size()));
        MFCreateSample(&s);
        s->AddBuffer(b.Get());
        s->SetSampleTime(when);
        HRESULT hr = mft->ProcessInput(0, s.Get(), 0);
        if (hr == MF_E_NOTACCEPTING) { if (!drain(show)) return false; hr = mft->ProcessInput(0, s.Get(), 0); }
        return SUCCEEDED(hr) ? drain(show) : true; // one damaged picture isn't the end
    }

private:
    template <class Show> bool drain(Show show) {
        while (true) {
            MFT_OUTPUT_DATA_BUFFER d = {0, out.Get()};
            DWORD status;
            HRESULT hr = mft->ProcessOutput(0, 1, &d, &status);
            if (d.pEvents) d.pEvents->Release();
            if (hr == MF_E_TRANSFORM_NEED_MORE_INPUT) return true;
            if (hr == MF_E_TRANSFORM_STREAM_CHANGE) { if (FAILED(chooseOutput())) return false; continue; }
            if (FAILED(hr)) return false;
            ComPtr<IMFMediaBuffer> b;
            BYTE* p;
            DWORD n;
            if (FAILED(out->ConvertToContiguousBuffer(&b)) || FAILED(b->Lock(&p, nullptr, &n))) return false;
            if (n >= DWORD(pic.stride * pic.rows * 3 / 2)) show(p, pic);
            b->Unlock();
            b->SetCurrentLength(0);
        }
    }
};

int wmain(int argc, wchar_t** argv) {
    setvbuf(stdout, nullptr, _IONBF, 0);
    CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    const std::wstring first = argc > 1 ? argv[1] : L"";
    if (first == L"--register" && argc == 4) {
        removeCamera(KEY_WOW64_64KEY); removeCamera(KEY_WOW64_32KEY);
        return addCamera(argv[2], KEY_WOW64_64KEY) && addCamera(argv[3], KEY_WOW64_32KEY) ? (puts("added"), 0) : fail("could not add the camera");
    }
    if (first == L"--test") { // the fast way must give the same colours as the exact way
        const int w = 1920, h = 1080;
        std::vector<uint8_t> in(size_t(w) * (h + 8) * 3 / 2), a(size_t(w) * h * 3), b(a.size());
        uint32_t x = 7;
        for (auto& v : in) { x = x * 1103515245 + 12345; v = uint8_t(x >> 16); }
        Picture p; p.w = w; p.h = h; p.stride = w; p.rows = h + 8;
        LARGE_INTEGER f, t0, t1;
        QueryPerformanceFrequency(&f);
        int worst = 0;
        for (bool hd : {true, false}) {
            p.hd = hd;
            draw(in.data(), p, a.data(), w, h);
            const int rv = hd ? 459 : 409, gu = hd ? 55 : 100, gv = hd ? 136 : 208, bu = hd ? 541 : 516;
            auto clip = [](int v) { return v < 0 ? 0 : v > 255 ? 255 : v; };
            for (int j = 0; j < h; j++) for (int i = 0; i < w; i++) {
                const uint8_t* C = in.data() + size_t(w) * (h + 8 + j / 2) + (i & ~1), *o = a.data() + (size_t(j) * w + i) * 3;
                const int y = 298 * (in[size_t(j) * w + i] - 16) + 128, u = C[0] - 128, v = C[1] - 128;
                worst = std::max({worst, abs(o[0] - clip((y + bu * u) >> 8)), abs(o[1] - clip((y - gu * u - gv * v) >> 8)), abs(o[2] - clip((y + rv * v) >> 8))});
            }
        }
        QueryPerformanceCounter(&t0);
        for (int i = 0; i < 100; i++) draw(in.data(), p, a.data(), w, h);
        QueryPerformanceCounter(&t1);
        printf("largest colour difference %d of 255, %.2f ms for a Full HD picture\n", worst, (t1.QuadPart - t0.QuadPart) * 10.0 / f.QuadPart);
        return worst > 2;
    }
    if (first == L"--unregister") { removeCamera(KEY_WOW64_64KEY); removeCamera(KEY_WOW64_32KEY); puts("removed"); return 0; }
    const int port = argc > 1 ? _wtoi(argv[1]) : 0, W = argc > 2 ? _wtoi(argv[2]) : 0, H = argc > 3 ? _wtoi(argv[3]) : 0;
    if (port <= 0 || W <= 0 || H <= 0 || W > 4096 || H > 4096 || W % 4 || H % 4) return fail("bad arguments");

    WSADATA wsa;
    WSAStartup(MAKEWORD(2, 2), &wsa);
    MFStartup(MF_VERSION);
    scCamera cam = scCreateCamera(W, H, 0.0f); // 0: every picture goes out as soon as it comes in
    if (!cam) return fail("busy");
    SOCKET s = dial(port);
    if (s == INVALID_SOCKET) return fail("no phone");
    puts("dialed");
    std::thread(listenToApp).detach();
    Decoder dec;
    if (!dec.open(W, H)) return fail("no decoder");

    std::vector<uint8_t> frame(size_t(W) * H * 3), config, packet;
    uint8_t head[12];
    int shown = 0;
    bool live = false, was = false;
    ULONGLONG since = GetTickCount64();
    while (readAll(s, head, 12)) {
        if (head[0] & 0x80) continue; // a new size: the decoder notices by itself
        const uint32_t size = be32(head + 8);
        if (size > 64u << 20) return fail("bad stream");
        const bool setup = head[0] & 0x40;
        packet.resize(size);
        if (!readAll(s, packet.data(), size)) break;
        if (setup) { config = packet; continue; } // belongs in front of the next picture
        const LONGLONG when = LONGLONG(((uint64_t(be32(head)) << 32 | be32(head + 4)) & ((1ull << 61) - 1)) * 10);
        if (!config.empty()) { packet.insert(packet.begin(), config.begin(), config.end()); config.clear(); }
        const bool ok = dec.feed(packet, when, [&](const uint8_t* data, const Picture& p) {
            present(data, p, frame.data(), W, H);
            scSendFrame(cam, frame.data());
            shown++;
            if (!live) { live = true; puts("live"); }
        });
        if (!ok) return fail("decoder stopped");
        const bool now = scIsConnected(cam);
        if (now != was) { puts(now ? "watching" : "idle"); was = now; }
        const ULONGLONG t = GetTickCount64();
        if (t - since >= 2000) { printf("fps %.0f\n", shown * 1000.0 / (t - since)); shown = 0; since = t; }
    }
    scDeleteCamera(cam);
    return fail("phone stopped");
}
