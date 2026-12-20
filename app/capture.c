// The visualizer's Windows half. It lists the programs that are making sound,
// records the one the page asks for, and shows the page in its own window.
//
//   GET /                the page, embedded in this program
//   GET /sources         JSON: programs with an audio session, and line inputs
//   GET /audio?pid=123   that program's sound (0 is everything on this PC)
//   GET /audio?input=1   a line input
//   GET /playing?pid=123 JSON: the title and artist that program is playing, if Windows knows (0: any program)
//   GET /crate           JSON: the songs in the Crate folder next to this program, and in Crate\Genres\GENRE
//   GET /song/NAME       one of those files
//   GET /stem/drums/NAME a separate stem of that song, if Crate/Stems has it
//   GET /drives          JSON: this PC's drives, USB sticks marked
//   GET /folder?path=P   JSON: the folders and music files in folder P, with genre tags
//   GET /tree?path=P     JSON: the same for P and every folder under it, keyed by where they sit below P
//   GET /file?path=P     one music file anywhere, such as on a DJ USB stick
//   GET /open-crate      show the folder
//   GET, POST /settings  the page's settings, kept in Settings.json next to this program
//   GET /kick-model      KickModel.bin next to this program, if it is there (for Neural kicks)
//   GET /versions        JSON: the builds saved in the Versions folder, for A/B tests
//   GET /v/ID            one of those builds' pages
//   GET /alive           held open by the page; the program exits after it closes
//   POST /crate/NAME     a song added from the page, kept in the Crate folder
//
// Audio is streamed as 48 kHz stereo 32-bit floats. The server only listens on
// this computer and refuses requests that other websites could forge.
#define COBJMACROS
#define INITGUID
#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <windows.h>
#include <initguid.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <audiopolicy.h>
#include <functiondiscoverykeys_devpkey.h>
#include <shellapi.h>
#include <shlobj.h>
#include <propsys.h>
#include <propvarutil.h>
#include <process.h>
#include <tlhelp32.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define RATE 48000
#define FIRST_PORT 47123
#define FRAME 8   // bytes: two floats

DEFINE_GUID(kAudioClient, 0x1CB9AD4C, 0xDBFA, 0x4c32, 0xB1, 0x78, 0xC2, 0xF5, 0x68, 0xA7, 0x03, 0xB2);
DEFINE_GUID(kCaptureClient, 0xC8ADBD64, 0xE71E, 0x48a0, 0xA4, 0xDE, 0x18, 0x5C, 0x39, 0x5C, 0xD3, 0x17);
DEFINE_GUID(kEnumerator, 0xA95664D2, 0x9614, 0x4F35, 0xA7, 0x46, 0xDE, 0x8D, 0xB6, 0x36, 0x17, 0xE6);
DEFINE_GUID(kEnumeratorClass, 0xBCDE0395, 0xE52F, 0x467C, 0x8E, 0x3D, 0xC4, 0x57, 0x92, 0x91, 0x69, 0x2E);
DEFINE_GUID(kSessionManager, 0x77AA99A0, 0x1BD6, 0x484F, 0x8B, 0xC7, 0x2C, 0x65, 0x4C, 0x9A, 0x9B, 0x6F);
DEFINE_GUID(kSession2, 0xbfb7ff88, 0x7239, 0x4fc9, 0x8f, 0xa2, 0x07, 0xc9, 0x50, 0xbe, 0x9c, 0x6d);
DEFINE_GUID(kMeter, 0xC02216F6, 0x8C67, 0x4B5B, 0x9D, 0x00, 0xD0, 0x08, 0xE7, 0x3E, 0x00, 0x64);
DEFINE_GUID(kHandler, 0x41D949AB, 0x9862, 0x444A, 0x80, 0xF6, 0xC2, 0x61, 0x33, 0x4D, 0xA5, 0xEB);
DEFINE_GUID(kAgile, 0x94ea2b94, 0xe9cc, 0x49e0, 0xc0, 0xff, 0xee, 0x64, 0xca, 0x8f, 0x5b, 0x90);
DEFINE_GUID(kUnknown, 0, 0, 0, 0xC0, 0, 0, 0, 0, 0, 0, 0x46);

// audioclientactivationparams.h, which this toolchain doesn't ship.
typedef struct { DWORD pid; int mode; } LoopbackParams;       // mode 0 keeps the tree, 1 leaves it out
typedef struct { int type; LoopbackParams loopback; } ActivationParams;   // type 1 is process loopback

static const PROPERTYKEY kTitle = { { 0xF29F85E0, 0x4FF9, 0x1068, { 0xAB, 0x91, 0x08, 0x00, 0x2B, 0x27, 0xB3, 0xD9 } }, 2 };
static const PROPERTYKEY kArtist = { { 0x56A3372E, 0xCE9C, 0x11D2, { 0x9F, 0x0E, 0x00, 0x60, 0x97, 0xC6, 0x86, 0xF6 } }, 2 };
static const PROPERTYKEY kTempo = { { 0x56A3372E, 0xCE9C, 0x11D2, { 0x9F, 0x0E, 0x00, 0x60, 0x97, 0xC6, 0x86, 0xF6 } }, 35 };
static const PROPERTYKEY kKey = { { 0x56A3372E, 0xCE9C, 0x11D2, { 0x9F, 0x0E, 0x00, 0x60, 0x97, 0xC6, 0x86, 0xF6 } }, 34 };
DEFINE_GUID(kPropertyStore, 0x886D8EEB, 0x8CF2, 0x4446, 0x8D, 0x02, 0xCD, 0xBA, 0x1D, 0xBD, 0xCF, 0x99);

// Declared but left empty in this toolchain's endpointvolume.h.
typedef struct Meter Meter;
struct Meter {
  struct {
    HRESULT (STDMETHODCALLTYPE *QueryInterface)(Meter *, REFIID, void **);
    ULONG (STDMETHODCALLTYPE *AddRef)(Meter *);
    ULONG (STDMETHODCALLTYPE *Release)(Meter *);
    HRESULT (STDMETHODCALLTYPE *GetPeakValue)(Meter *, float *);
  } *lpVtbl;
};

static int port;
static volatile LONG windows_open, window_seen;

// ---- sockets ----------------------------------------------------------------

static int send_all(SOCKET s, const void *data, int size) {
  const char *p = data;
  while (size > 0) {
    int n = send(s, p, size, 0);
    if (n <= 0) return 0;
    p += n; size -= n;
  }
  return 1;
}

static int reply(SOCKET s, const char *status, const char *type, const void *body, int size) {
  char head[512];
  int n = snprintf(head, sizeof head, "HTTP/1.1 %s\r\nContent-Type: %s\r\nContent-Length: %d\r\n"
    "Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n", status, type, size);
  return send_all(s, head, n) && send_all(s, body, size);
}

static int fail(SOCKET s, const char *message) {
  return reply(s, "500 Internal Server Error", "text/plain; charset=utf-8", message, (int)strlen(message));
}

static int stream_head(SOCKET s) {
  const char *head = "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\n"
    "Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n";
  return send_all(s, head, (int)strlen(head));
}

// The other side never sends more than its request, so readable means closed.
static int hung_up(SOCKET s, int wait_ms) {
  fd_set set; struct timeval tv = { wait_ms / 1000, (wait_ms % 1000) * 1000 };
  char c;
  FD_ZERO(&set); FD_SET(s, &set);
  return select(0, &set, NULL, NULL, &tv) > 0 && recv(s, &c, 1, 0) <= 0;
}

// ---- a growable JSON string ---------------------------------------------------

typedef struct { char *text; int size, room; } Text;

static void put(Text *t, const char *s, int n) {
  if (t->size + n + 1 > t->room) {
    t->room = 2 * (t->size + n + 1) + 1024;
    t->text = realloc(t->text, t->room);
    if (!t->text) abort();
  }
  memcpy(t->text + t->size, s, n);
  t->size += n; t->text[t->size] = 0;
}
static void puts_(Text *t, const char *s) { put(t, s, (int)strlen(s)); }
static void put_string(Text *t, const wchar_t *w) {
  char utf8[1024];
  if (!WideCharToMultiByte(CP_UTF8, 0, w, -1, utf8, sizeof utf8, NULL, NULL)) utf8[0] = 0;
  puts_(t, "\"");
  for (const char *c = utf8; *c; c++) {
    if (*c == '"' || *c == '\\') { char e[2] = { '\\', *c }; put(t, e, 2); }
    else if ((unsigned char)*c >= 32) put(t, c, 1);
  }
  puts_(t, "\"");
}

// ---- what can be recorded -----------------------------------------------------

// A program's own name for itself ("Spotify"), or its file name.
static int program_name(DWORD pid, wchar_t *name, int room, wchar_t *file, int file_room) {
  wchar_t path[1024]; DWORD size = 1024;
  HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!h) return 0;
  BOOL ok = QueryFullProcessImageNameW(h, 0, path, &size);
  CloseHandle(h);
  if (!ok) return 0;
  const wchar_t *base = wcsrchr(path, L'\\');
  base = base ? base + 1 : path;
  lstrcpynW(file, base, file_room);
  lstrcpynW(name, base, room);
  wchar_t *dot = wcsrchr(name, L'.');
  if (dot && dot != name) *dot = 0;
  DWORD n = GetFileVersionInfoSizeW(path, NULL);
  void *info = n ? malloc(n) : NULL;
  if (info && GetFileVersionInfoW(path, 0, n, info)) {
    struct { WORD language, page; } *lang; UINT got;
    if (VerQueryValueW(info, L"\\VarFileInfo\\Translation", (void **)&lang, &got) && got >= sizeof *lang) {
      wchar_t key[96], *value;
      swprintf(key, 96, L"\\StringFileInfo\\%04x%04x\\FileDescription", lang->language, lang->page);
      if (VerQueryValueW(info, key, (void **)&value, &got) && got > 1 && value[0] > L' ') lstrcpynW(name, value, room);
    }
  }
  free(info);
  return 1;
}

static IMMDeviceEnumerator *device_list(void) {
  IMMDeviceEnumerator *list = NULL;
  CoCreateInstance(&kEnumeratorClass, NULL, CLSCTX_ALL, &kEnumerator, (void **)&list);
  return list;
}

// The page plays songs from the crate through its own browser. That sound
// belongs to this program, not to the Edge you browse with. Every process of
// that browser names its profile folder on its command line.
static int is_ours(DWORD pid) {
  typedef LONG (WINAPI *Query)(HANDLE, int, void *, ULONG, ULONG *);
  Query query = (Query)(void *)GetProcAddress(GetModuleHandleW(L"ntdll"), "NtQueryInformationProcess");
  struct { USHORT size, room; wchar_t *text; } *line = malloc(1 << 16);
  HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  ULONG got; int ours = 0;
  if (query && line && h && query(h, 60, line, (1 << 16) - 2, &got) >= 0 && line->text) {   // 60 is the command line
    line->text[line->size / 2] = 0;
    ours = wcsstr(line->text, L"\\ParticleVisualizer") != NULL;
  }
  if (h) CloseHandle(h);
  free(line);
  return ours;
}

// This program's own sound (its page plays through WebView2's processes, which
// it started) is not a source to listen to.
static int started_by_us(DWORD pid) {
  DWORD me = GetCurrentProcessId(), at = pid;
  if (pid == me) return 1;
  HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snap == INVALID_HANDLE_VALUE) return 0;
  int ours = 0;
  for (int depth = 0; depth < 4 && !ours; depth++) {
    PROCESSENTRY32W e = { .dwSize = sizeof e }; DWORD parent = 0;
    for (BOOL more = Process32FirstW(snap, &e); more; more = Process32NextW(snap, &e))
      if (e.th32ProcessID == at) { parent = e.th32ParentProcessID; break; }
    if (!parent || parent == at) break;
    ours = parent == me; at = parent;
  }
  CloseHandle(snap);
  return ours;
}

static void list_programs(Text *out, IMMDeviceEnumerator *list) {
  IMMDeviceCollection *devices; UINT count = 0; int first = 1;
  if (FAILED(IMMDeviceEnumerator_EnumAudioEndpoints(list, eRender, DEVICE_STATE_ACTIVE, &devices))) return;
  IMMDeviceCollection_GetCount(devices, &count);
  for (UINT d = 0; d < count; d++) {
    IMMDevice *device; IAudioSessionManager2 *manager; IAudioSessionEnumerator *sessions; int n = 0;
    if (FAILED(IMMDeviceCollection_Item(devices, d, &device))) continue;
    HRESULT hr = IMMDevice_Activate(device, &kSessionManager, CLSCTX_ALL, NULL, (void **)&manager);
    IMMDevice_Release(device);
    if (FAILED(hr)) continue;
    if (SUCCEEDED(IAudioSessionManager2_GetSessionEnumerator(manager, &sessions))) {
      IAudioSessionEnumerator_GetCount(sessions, &n);
      for (int i = 0; i < n; i++) {
        IAudioSessionControl *control; IAudioSessionControl2 *session; Meter *meter;
        if (FAILED(IAudioSessionEnumerator_GetSession(sessions, i, &control))) continue;
        hr = IAudioSessionControl_QueryInterface(control, &kSession2, (void **)&session);
        if (SUCCEEDED(hr)) {
          DWORD pid = 0; float peak = 0; AudioSessionState state = AudioSessionStateExpired;
          wchar_t name[256], file[256]; char number[96];
          IAudioSessionControl2_GetProcessId(session, &pid);
          IAudioSessionControl2_GetState(session, &state);
          if (SUCCEEDED(IAudioSessionControl_QueryInterface(control, &kMeter, (void **)&meter))) {
            meter->lpVtbl->GetPeakValue(meter, &peak);
            meter->lpVtbl->Release(meter);
          }
          if (pid && state != AudioSessionStateExpired && IAudioSessionControl2_IsSystemSoundsSession(session) != S_OK
              && program_name(pid, name, 256, file, 256) && !started_by_us(pid)
              && !((!_wcsicmp(file, L"msedge.exe") || !_wcsicmp(file, L"msedgewebview2.exe")) && is_ours(pid))) {
            puts_(out, first ? "{\"name\":" : ",{\"name\":"); first = 0;
            put_string(out, name);
            puts_(out, ",\"file\":"); put_string(out, file);
            snprintf(number, sizeof number, ",\"pid\":%lu,\"active\":%s,\"peak\":%.4f}", pid,
              state == AudioSessionStateActive ? "true" : "false", peak);
            puts_(out, number);
          }
          IAudioSessionControl2_Release(session);
        }
        IAudioSessionControl_Release(control);
      }
      IAudioSessionEnumerator_Release(sessions);
    }
    IAudioSessionManager2_Release(manager);
  }
  IMMDeviceCollection_Release(devices);
}

static void list_inputs(Text *out, IMMDeviceEnumerator *list) {
  IMMDeviceCollection *devices; UINT count = 0; int first = 1;
  if (FAILED(IMMDeviceEnumerator_EnumAudioEndpoints(list, eCapture, DEVICE_STATE_ACTIVE, &devices))) return;
  IMMDeviceCollection_GetCount(devices, &count);
  for (UINT d = 0; d < count; d++) {
    IMMDevice *device; IPropertyStore *store; PROPVARIANT name; char number[32];
    if (FAILED(IMMDeviceCollection_Item(devices, d, &device))) continue;
    if (SUCCEEDED(IMMDevice_OpenPropertyStore(device, STGM_READ, &store))) {
      PropVariantInit(&name);
      if (SUCCEEDED(IPropertyStore_GetValue(store, &PKEY_Device_FriendlyName, &name)) && name.vt == VT_LPWSTR) {
        puts_(out, first ? "{\"name\":" : ",{\"name\":"); first = 0;
        put_string(out, name.pwszVal);
        snprintf(number, sizeof number, ",\"input\":%u}", d);
        puts_(out, number);
      }
      PropVariantClear(&name);
      IPropertyStore_Release(store);
    }
    IMMDevice_Release(device);
  }
  IMMDeviceCollection_Release(devices);
}

static void sources(SOCKET s) {
  Text out = { 0 };
  IMMDeviceEnumerator *list = device_list();
  puts_(&out, "{\"apps\":[");
  if (list) list_programs(&out, list);
  puts_(&out, "],\"inputs\":[");
  if (list) { list_inputs(&out, list); IMMDeviceEnumerator_Release(list); }
  puts_(&out, "]}");
  reply(s, "200 OK", "application/json", out.text, out.size);
  free(out.text);
}

int now_playing(const wchar_t *file, wchar_t *title, int title_room, wchar_t *artist, int artist_room);

static void playing(SOCKET s, DWORD pid) {
  wchar_t name[256], file[256], title[512], artist[512];
  Text out = { 0 };
  puts_(&out, "{");
  if ((!pid || program_name(pid, name, 256, file, 256)) && now_playing(pid ? file : NULL, title, 512, artist, 512)) {
    puts_(&out, "\"title\":"); put_string(&out, title);
    puts_(&out, ",\"artist\":"); put_string(&out, artist);
  }
  puts_(&out, "}");
  reply(s, "200 OK", "application/json", out.text, out.size);
  free(out.text);
}

// ---- the crate ------------------------------------------------------------------

#define ROOM 1024

static void crate_folder(wchar_t *path) {
  GetModuleFileNameW(NULL, path, ROOM);
  wchar_t *slash = wcsrchr(path, L'\\');
  if (slash) lstrcpynW(slash + 1, L"Crate", (int)(ROOM - (slash + 1 - path)));
}

static int is_song(const wchar_t *name) {
  static const wchar_t *kinds[] = { L".mp3", L".flac", L".wav", L".m4a", L".aac", L".ogg", L".opus" };
  const wchar_t *dot = wcsrchr(name, L'.');
  for (int i = 0; dot && i < 7; i++) if (!_wcsicmp(dot, kinds[i])) return 1;
  return 0;
}

// Crate\\Stems\\song name\\file
static int stem_path(wchar_t *path, const wchar_t *song, const wchar_t *file) {
  wchar_t folder[ROOM], name[ROOM];
  crate_folder(folder);
  lstrcpynW(name, song, ROOM);
  wchar_t *dot = wcsrchr(name, L'.');
  if (dot) *dot = 0;
  return _snwprintf(path, ROOM, L"%ls\\Stems\\%ls\\%ls", folder, name, file) > 0 && (path[ROOM - 1] = 0, 1);
}

static void put_tag(Text *t, IPropertyStore *store, const PROPERTYKEY *key) {
  PROPVARIANT value; wchar_t text[512] = L"";
  PropVariantInit(&value);
  if (store && SUCCEEDED(IPropertyStore_GetValue(store, key, &value)) && value.vt != VT_EMPTY)
    PropVariantToString(&value, text, 512);
  PropVariantClear(&value);
  put_string(t, text);
}

static const PROPERTYKEY kGenre = { { 0x56A3372E, 0xCE9C, 0x11D2, { 0x9F, 0x0E, 0x00, 0x60, 0x97, 0xC6, 0x86, 0xF6 } }, 11 };
static const PROPERTYKEY kGrouping = { { 0x56A3372E, 0xCE9C, 0x11D2, { 0x9F, 0x0E, 0x00, 0x60, 0x97, 0xC6, 0x86, 0xF6 } }, 33 };
static void chunk_tags(const wchar_t *path, wchar_t *genre, wchar_t *group, wchar_t *title, wchar_t *artist);
static void read_prop(IPropertyStore *store, const PROPERTYKEY *key, wchar_t *out);

// A Crate song's genre and grouping text, where djgrab writes "#techno# #prog-house#".
static void put_genre_tags(Text *out, const wchar_t *path, IPropertyStore *store) {
  wchar_t genre[512] = L"", group[512] = L"", title[512] = L"", artist[512] = L"", both[1100];
  const wchar_t *dot = wcsrchr(path, L'.');
  if (dot && !_wcsicmp(dot, L".wav")) chunk_tags(path, genre, group, title, artist);
  else { read_prop(store, &kGenre, genre); read_prop(store, &kGrouping, group); }
  _snwprintf(both, 1100, L"%ls %ls", genre, group); both[1099] = 0;
  puts_(out, ",\"tagged\":"); put_string(out, both);
}

// Test songs by genre: Crate\Genres\techno\song.mp3 is "Genres/techno/song.mp3".
static void crate_genres(Text *out, const wchar_t *folder, int *first) {
  wchar_t path[ROOM]; WIN32_FIND_DATAW genre, found;
  _snwprintf(path, ROOM, L"%ls\\Genres\\*", folder); path[ROOM - 1] = 0;
  HANDLE genres = FindFirstFileW(path, &genre);
  if (genres == INVALID_HANDLE_VALUE) return;
  do {
    if (!(genre.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) || genre.cFileName[0] == L'.') continue;
    _snwprintf(path, ROOM, L"%ls\\Genres\\%ls\\*", folder, genre.cFileName); path[ROOM - 1] = 0;
    HANDLE songs = FindFirstFileW(path, &found);
    if (songs == INVALID_HANDLE_VALUE) continue;
    do {
      if ((found.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_HIDDEN)) || !is_song(found.cFileName)) continue;
      wchar_t id[ROOM]; IPropertyStore *store = NULL;
      _snwprintf(path, ROOM, L"%ls\\Genres\\%ls\\%ls", folder, genre.cFileName, found.cFileName); path[ROOM - 1] = 0;
      _snwprintf(id, ROOM, L"Genres/%ls/%ls", genre.cFileName, found.cFileName); id[ROOM - 1] = 0;
      if (FAILED(SHGetPropertyStoreFromParsingName(path, NULL, GPS_DEFAULT, &kPropertyStore, (void **)&store))) store = NULL;
      puts_(out, *first ? "{\"file\":" : ",{\"file\":"); *first = 0;
      put_string(out, id);
      puts_(out, ",\"genre\":"); put_string(out, genre.cFileName);
      puts_(out, ",\"title\":"); put_tag(out, store, &kTitle);
      puts_(out, ",\"artist\":"); put_tag(out, store, &kArtist);
      puts_(out, ",\"bpm\":"); put_tag(out, store, &kTempo);
      puts_(out, ",\"key\":"); put_tag(out, store, &kKey);
      put_genre_tags(out, path, store);
      puts_(out, ",\"stems\":null}");
      if (store) IPropertyStore_Release(store);
    } while (FindNextFileW(songs, &found));
    FindClose(songs);
  } while (FindNextFileW(genres, &genre));
  FindClose(genres);
}

static void crate(SOCKET s) {
  Text out = { 0 };
  wchar_t folder[ROOM], path[ROOM]; WIN32_FIND_DATAW found; int first = 1;
  crate_folder(folder);
  _snwprintf(path, ROOM, L"%ls\\*", folder);
  puts_(&out, "[");
  HANDLE search = FindFirstFileW(path, &found);
  if (search != INVALID_HANDLE_VALUE) {
    do {
      if ((found.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_HIDDEN)) || !is_song(found.cFileName)) continue;
      IPropertyStore *store = NULL;
      _snwprintf(path, ROOM, L"%ls\\%ls", folder, found.cFileName);
      if (FAILED(SHGetPropertyStoreFromParsingName(path, NULL, GPS_DEFAULT, &kPropertyStore, (void **)&store))) store = NULL;
      puts_(&out, first ? "{\"file\":" : ",{\"file\":"); first = 0;
      put_string(&out, found.cFileName);
      puts_(&out, ",\"title\":"); put_tag(&out, store, &kTitle);
      puts_(&out, ",\"artist\":"); put_tag(&out, store, &kArtist);
      puts_(&out, ",\"bpm\":"); put_tag(&out, store, &kTempo);
      puts_(&out, ",\"key\":"); put_tag(&out, store, &kKey);
      put_genre_tags(&out, path, store);
      if (store) IPropertyStore_Release(store);
      // The song file that came with the stems is JSON already.
      char json[16384]; DWORD size = 0;
      stem_path(path, found.cFileName, L"song.json");
      HANDLE file = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, 0, NULL);
      if (file != INVALID_HANDLE_VALUE) {
        if (!ReadFile(file, json, sizeof json, &size, NULL) || size == sizeof json) size = 0;
        CloseHandle(file);
      }
      puts_(&out, ",\"stems\":");
      if (size) put(&out, json, (int)size); else puts_(&out, "null");
      puts_(&out, "}");
    } while (FindNextFileW(search, &found));
    FindClose(search);
  }
  crate_genres(&out, folder, &first);
  puts_(&out, "]");
  reply(s, "200 OK", "application/json; charset=utf-8", out.text, out.size);
  free(out.text);
}

// A plain file name from a request, or nothing. It can't step out of the folder.
static int plain_name(const char *from, wchar_t *name) {
  char utf8[ROOM]; int n = 0;
  for (; *from && n < ROOM - 1; from++) {
    int c = (unsigned char)*from;
    if (c == '%') {
      char hex[3] = { from[1], from[1] ? from[2] : 0, 0 }, *end;
      c = (int)strtol(hex, &end, 16);
      if (end != hex + 2) return 0;
      from += 2;
    }
    if (c < 32 || strchr("\\/:*?\"<>|", c)) return 0;
    utf8[n++] = (char)c;
  }
  utf8[n] = 0;
  return !*from && n && utf8[0] != '.' && MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, utf8, -1, name, ROOM) > 0 && is_song(name);
}

static void send_file(SOCKET s, const wchar_t *path) {
  HANDLE file = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_FLAG_SEQUENTIAL_SCAN, NULL);
  LARGE_INTEGER size; char head[256]; DWORD got;
  if (file == INVALID_HANDLE_VALUE || !GetFileSizeEx(file, &size)) {
    if (file != INVALID_HANDLE_VALUE) CloseHandle(file);
    fail(s, "This song is no longer in the crate.");
    return;
  }
  int n = snprintf(head, sizeof head, "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: %lld\r\n"
    "Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n", (long long)size.QuadPart);
  char *block = malloc(1 << 18);
  if (block && send_all(s, head, n)) while (ReadFile(file, block, 1 << 18, &got, NULL) && got && send_all(s, block, (int)got)) {}
  free(block);
  CloseHandle(file);
}

// ---- a music folder anywhere, such as a DJ USB stick --------------------------------
// Genres are tagged by djgrab as "#techno# #prog-house#" in the Genre field (older
// files: Grouping). The page reads the tags out of that text.


static int is_music(const wchar_t *name) {
  const wchar_t *dot = wcsrchr(name, L'.');
  return is_song(name) || (dot && (!_wcsicmp(dot, L".aif") || !_wcsicmp(dot, L".aiff")));
}

static void drives(SOCKET s) {
  Text out = { 0 }; int first = 1;
  DWORD mask = GetLogicalDrives();
  puts_(&out, "[");
  for (int i = 2; i < 26; i++) {   // from C:
    if (!(mask & (1u << i))) continue;
    wchar_t root[4] = { (wchar_t)(L'A' + i), L':', L'\\', 0 }, label[MAX_PATH + 1] = L"";
    UINT kind = GetDriveTypeW(root);
    if (kind != DRIVE_FIXED && kind != DRIVE_REMOVABLE) continue;
    GetVolumeInformationW(root, label, MAX_PATH + 1, NULL, NULL, NULL, NULL, 0);
    puts_(&out, first ? "{\"root\":" : ",{\"root\":"); first = 0;
    put_string(&out, root);
    puts_(&out, ",\"label\":"); put_string(&out, label);
    puts_(&out, kind == DRIVE_REMOVABLE ? ",\"removable\":true}" : ",\"removable\":false}");
  }
  puts_(&out, "]");
  reply(s, "200 OK", "application/json; charset=utf-8", out.text, out.size);
  free(out.text);
}

// A text frame of an ID3v2 tag, as UTF-16.
static void id3_text(const unsigned char *at, int n, wchar_t *out, int room) {
  out[0] = 0;
  if (n < 2) return;
  int enc = at[0]; at++; n--;
  if (enc == 1 || enc == 2) {
    int big = enc == 2, k = 0;
    if (n >= 2 && at[0] == 0xFE && at[1] == 0xFF) { big = 1; at += 2; n -= 2; }
    else if (n >= 2 && at[0] == 0xFF && at[1] == 0xFE) { big = 0; at += 2; n -= 2; }
    for (int i = 0; i + 1 < n && k < room - 1; i += 2) {
      wchar_t c = big ? (wchar_t)(at[i] << 8 | at[i + 1]) : (wchar_t)(at[i + 1] << 8 | at[i]);
      out[k++] = c ? c : L' ';
    }
    out[k] = 0;
  } else {
    int k = MultiByteToWideChar(enc == 3 ? CP_UTF8 : 28591, 0, (const char *)at, n, out, room - 1);
    out[k > 0 ? k : 0] = 0;
    for (int i = 0; i < k; i++) if (!out[i]) out[i] = L' ';
  }
}
// Genre (TCON, else TIT1), title and artist from an ID3v2 tag held in memory.
static void id3_tags(const unsigned char *tag, int n, wchar_t *genre, wchar_t *group, wchar_t *title, wchar_t *artist) {
  if (n < 10 || memcmp(tag, "ID3", 3)) return;
  int version = tag[3], size = (tag[6] & 127) << 21 | (tag[7] & 127) << 14 | (tag[8] & 127) << 7 | (tag[9] & 127);
  int at = 10, end = 10 + size < n ? 10 + size : n;
  if (version < 3) return;
  if (tag[5] & 0x40) at += version == 4 ? ((tag[10] & 127) << 21 | (tag[11] & 127) << 14 | (tag[12] & 127) << 7 | (tag[13] & 127)) : 4 + (tag[10] << 24 | tag[11] << 16 | tag[12] << 8 | tag[13]);
  while (at + 10 <= end && tag[at]) {
    const unsigned char *f = tag + at;
    int len = version == 4 ? ((f[4] & 127) << 21 | (f[5] & 127) << 14 | (f[6] & 127) << 7 | (f[7] & 127)) : (f[4] << 24 | f[5] << 16 | f[6] << 8 | f[7]);
    if (len < 0 || at + 10 + len > end) break;
    if (!memcmp(f, "TCON", 4)) id3_text(f + 10, len, genre, 512);
    else if (!memcmp(f, "TIT1", 4)) id3_text(f + 10, len, group, 512);
    else if (!memcmp(f, "TIT2", 4) && !title[0]) id3_text(f + 10, len, title, 512);
    else if (!memcmp(f, "TPE1", 4) && !artist[0]) id3_text(f + 10, len, artist, 512);
    at += 10 + len;
  }
}
// WAV and AIFF keep ID3 in a chunk of their own, which Windows doesn't read.
static void chunk_tags(const wchar_t *path, wchar_t *genre, wchar_t *group, wchar_t *title, wchar_t *artist) {
  HANDLE f = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_FLAG_RANDOM_ACCESS, NULL);
  unsigned char head[12]; DWORD got;
  if (f == INVALID_HANDLE_VALUE) return;
  if (ReadFile(f, head, 12, &got, NULL) && got == 12) {
    int big = !memcmp(head, "FORM", 4);
    if (big || !memcmp(head, "RIFF", 4)) {
      LARGE_INTEGER at = { .QuadPart = 12 }, total;
      GetFileSizeEx(f, &total);
      for (int guard = 0; guard < 64 && at.QuadPart + 8 <= total.QuadPart; guard++) {
        unsigned char c[8];
        if (!SetFilePointerEx(f, at, NULL, FILE_BEGIN) || !ReadFile(f, c, 8, &got, NULL) || got != 8) break;
        unsigned size = big ? (unsigned)(c[4] << 24 | c[5] << 16 | c[6] << 8 | c[7]) : (unsigned)(c[7] << 24 | c[6] << 16 | c[5] << 8 | c[4]);
        if (!_strnicmp((const char *)c, "id3 ", 4)) {
          unsigned keep = size < (4u << 20) ? size : (4u << 20);
          unsigned char *tag = malloc(keep);
          if (tag && ReadFile(f, tag, keep, &got, NULL)) id3_tags(tag, (int)got, genre, group, title, artist);
          free(tag);
          break;
        }
        at.QuadPart += 8 + size + (size & 1);
      }
    }
  }
  CloseHandle(f);
}

static void read_prop(IPropertyStore *store, const PROPERTYKEY *key, wchar_t *out) {
  PROPVARIANT value;
  PropVariantInit(&value);
  if (store && SUCCEEDED(IPropertyStore_GetValue(store, key, &value)) && value.vt != VT_EMPTY) PropVariantToString(&value, out, 512);
  PropVariantClear(&value);
}

// One folder's songs and the folders in it, without going deeper: the page asks
// for a folder when it is opened, so a big stick is never read all at once.
static void list_folder(Text *out, wchar_t *path, int len) {
  WIN32_FIND_DATAW found; int first_folder = 1, first_song = 1;
  Text songs = { 0 };
  puts_(out, "{\"folders\":[");
  puts_(&songs, "],\"songs\":[");
  lstrcpyW(path + len, L"\\*");
  HANDLE search = FindFirstFileExW(path, FindExInfoBasic, &found, FindExSearchNameMatch, NULL, FIND_FIRST_EX_LARGE_FETCH);
  if (search != INVALID_HANDLE_VALUE) {
    do {
      const wchar_t *name = found.cFileName;
      if (name[0] == L'.' || (found.dwFileAttributes & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM))) continue;
      if (found.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) {
        // Serato and rekordbox keep their own files on the stick.
        if (name[0] == L'_' || !_wcsicmp(name, L"PIONEER") || !_wcsicmp(name, L"System Volume Information")) continue;
        puts_(out, first_folder ? "" : ","); first_folder = 0;
        put_string(out, name);
        continue;
      }
      if (!is_music(name) || len + 1 + lstrlenW(name) >= ROOM - 2) continue;
      path[len] = L'\\'; lstrcpyW(path + len + 1, name);
      wchar_t genre[512] = L"", group[512] = L"", title[512] = L"", artist[512] = L"";
      const wchar_t *dot = wcsrchr(name, L'.');
      if (!_wcsicmp(dot, L".wav") || !_wcsicmp(dot, L".aif") || !_wcsicmp(dot, L".aiff")) chunk_tags(path, genre, group, title, artist);
      else {
        IPropertyStore *store = NULL;
        if (FAILED(SHGetPropertyStoreFromParsingName(path, NULL, GPS_DEFAULT, &kPropertyStore, (void **)&store))) store = NULL;
        read_prop(store, &kGenre, genre); read_prop(store, &kGrouping, group);
        read_prop(store, &kTitle, title); read_prop(store, &kArtist, artist);
        if (store) IPropertyStore_Release(store);
      }
      puts_(&songs, first_song ? "\n{\"name\":" : ",\n{\"name\":"); first_song = 0;
      put_string(&songs, name);
      puts_(&songs, ",\"genre\":"); put_string(&songs, genre);
      puts_(&songs, ",\"grouping\":"); put_string(&songs, group);
      puts_(&songs, ",\"title\":"); put_string(&songs, title);
      puts_(&songs, ",\"artist\":"); put_string(&songs, artist);
      puts_(&songs, "}");
    } while (FindNextFileW(search, &found));
    FindClose(search);
  }
  path[len] = 0;
  put(out, songs.text, songs.size);
  puts_(out, "]}");
  free(songs.text);
}

// %XX-encoded UTF-8 from a request, as a full path.
static int request_path(const char *from, wchar_t *path) {
  char utf8[ROOM]; int n = 0;
  for (; *from && *from != '&' && n < ROOM - 1; from++) {
    int c = (unsigned char)*from;
    if (c == '%') {
      char hex[3] = { from[1], from[1] ? from[2] : 0, 0 }, *end;
      c = (int)strtol(hex, &end, 16);
      if (end != hex + 2) return 0;
      from += 2;
    } else if (c == '+') c = ' ';
    if (c < 32 || strchr("*?\"<>|", c)) return 0;
    utf8[n++] = (char)(c == '/' ? '\\' : c);
  }
  utf8[n] = 0;
  if (n < 3 || utf8[1] != ':' || utf8[2] != '\\' || strstr(utf8, "\\..")) return 0;
  while (n > 3 && utf8[n - 1] == '\\') utf8[--n] = 0;
  return MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, utf8, -1, path, ROOM) > 0;
}

// Every folder under path, each keyed by where it sits below the top ("" for
// the top itself), in one go. Folders past 4000, or deeper than 12, are left out.
static void walk(Text *out, wchar_t *path, int len, int top, int depth, int *count, int *first) {
  if (*count >= 4000 || depth > 12) return;
  ++*count;
  puts_(out, *first ? "\n" : ",\n"); *first = 0;
  path[len] = 0;
  put_string(out, len > top ? path + top + 1 : L"");
  puts_(out, ":");
  list_folder(out, path, len);
  WIN32_FIND_DATAW found;
  lstrcpyW(path + len, L"\\*");
  HANDLE search = FindFirstFileExW(path, FindExInfoBasic, &found, FindExSearchNameMatch, NULL, FIND_FIRST_EX_LARGE_FETCH);
  path[len] = 0;
  if (search == INVALID_HANDLE_VALUE) return;
  do {
    const wchar_t *name = found.cFileName;
    if (!(found.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) || name[0] == L'.' || (found.dwFileAttributes & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM))) continue;
    if (name[0] == L'_' || !_wcsicmp(name, L"PIONEER") || !_wcsicmp(name, L"System Volume Information")) continue;
    int n = lstrlenW(name);
    if (len + 1 + n >= ROOM - 300) continue;
    path[len] = L'\\'; lstrcpyW(path + len + 1, name);
    walk(out, path, len + 1 + n, top, depth + 1, count, first);
    path[len] = 0;
  } while (FindNextFileW(search, &found));
  FindClose(search);
}

static void tree(SOCKET s, const char *from) {
  wchar_t path[ROOM]; Text out = { 0 }; int count = 0, first = 1;
  DWORD is = request_path(from, path) ? GetFileAttributesW(path) : INVALID_FILE_ATTRIBUTES;
  if (is == INVALID_FILE_ATTRIBUTES || !(is & FILE_ATTRIBUTE_DIRECTORY)) { reply(s, "404 Not Found", "text/plain", "No such folder", 14); return; }
  int len = lstrlenW(path);
  if (len && path[len - 1] == L'\\') len--;
  if (len > ROOM - 300) { reply(s, "404 Not Found", "text/plain", "Path too long", 13); return; }
  puts_(&out, "{");
  walk(&out, path, len, len, 0, &count, &first);
  puts_(&out, "}");
  reply(s, "200 OK", "application/json; charset=utf-8", out.text, out.size);
  free(out.text);
}

static void folder(SOCKET s, const char *from) {
  wchar_t path[ROOM]; Text out = { 0 };
  DWORD is = request_path(from, path) ? GetFileAttributesW(path) : INVALID_FILE_ATTRIBUTES;
  if (is == INVALID_FILE_ATTRIBUTES || !(is & FILE_ATTRIBUTE_DIRECTORY)) { reply(s, "404 Not Found", "text/plain", "No such folder", 14); return; }
  int len = lstrlenW(path);
  if (len && path[len - 1] == L'\\') len--;   // a drive, such as F:\ (keep its backslash off here)
  if (len > ROOM - 300) { reply(s, "404 Not Found", "text/plain", "Path too long", 13); return; }
  list_folder(&out, path, len);
  reply(s, "200 OK", "application/json; charset=utf-8", out.text, out.size);
  free(out.text);
}

static void music_file(SOCKET s, const char *from) {
  wchar_t path[ROOM];
  if (!request_path(from, path) || !is_music(path)) { reply(s, "404 Not Found", "text/plain", "Not a music file", 16); return; }
  send_file(s, path);
}

static void song(SOCKET s, const char *from) {
  wchar_t name[ROOM], folder[ROOM], path[ROOM], genre[ROOM] = L"";
  // Genres/GENRE/NAME: a test song in a genre folder.
  if (!strncmp(from, "Genres/", 7)) {
    const char *slash = strchr(from + 7, '/');
    char part[ROOM]; int n = slash ? (int)(slash - from - 7) : 0;
    if (n <= 0 || n >= 128) { reply(s, "404 Not Found", "text/plain", "Not found", 9); return; }
    memcpy(part, from + 7, n); part[n] = 0;
    for (int i = 0; i < n; i++) if (!strchr("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.", part[i]) || part[0] == '.') { reply(s, "404 Not Found", "text/plain", "Not found", 9); return; }
    MultiByteToWideChar(CP_UTF8, 0, part, -1, genre, 128);
    from = slash + 1;
  }
  if (!plain_name(from, name)) { reply(s, "404 Not Found", "text/plain", "Not found", 9); return; }
  crate_folder(folder);
  if (genre[0]) _snwprintf(path, ROOM, L"%ls\\Genres\\%ls\\%ls", folder, genre, name);
  else _snwprintf(path, ROOM, L"%ls\\%ls", folder, name);
  path[ROOM - 1] = 0;
  send_file(s, path);
}

static void stem(SOCKET s, const char *from) {
  static const char *names[] = { "drums/", "bass/", "vocals/", "other/" };
  static const wchar_t *files[] = { L"drums.ogg", L"bass.ogg", L"vocals.ogg", L"other.ogg" };
  wchar_t name[ROOM], path[ROOM];
  for (int i = 0; i < 4; i++) {
    size_t n = strlen(names[i]);
    if (strncmp(from, names[i], n) || !plain_name(from + n, name)) continue;
    stem_path(path, name, files[i]);
    send_file(s, path);
    return;
  }
  reply(s, "404 Not Found", "text/plain", "Not found", 9);
}

static void open_crate(SOCKET s) {
  wchar_t folder[ROOM];
  crate_folder(folder);
  CreateDirectoryW(folder, NULL);
  if ((INT_PTR)ShellExecuteW(NULL, L"explore", folder, NULL, NULL, SW_SHOWNORMAL) > 32) reply(s, "200 OK", "text/plain", "ok", 2);
  else fail(s, "Windows could not open the crate folder.");
}

// ---- recording ------------------------------------------------------------------

typedef struct {
  IActivateAudioInterfaceCompletionHandler face;
  HANDLE done; HRESULT result; IAudioClient *client;
} Handler;

static HRESULT STDMETHODCALLTYPE handler_query(IActivateAudioInterfaceCompletionHandler *self, REFIID id, void **out) {
  if (IsEqualGUID(id, &kUnknown) || IsEqualGUID(id, &kHandler) || IsEqualGUID(id, &kAgile)) { *out = self; return S_OK; }
  *out = NULL;
  return E_NOINTERFACE;
}
// Lives on the caller's stack until activation has finished.
static ULONG STDMETHODCALLTYPE handler_ref(IActivateAudioInterfaceCompletionHandler *self) { (void)self; return 1; }
static HRESULT STDMETHODCALLTYPE handler_done(IActivateAudioInterfaceCompletionHandler *self, IActivateAudioInterfaceAsyncOperation *op) {
  Handler *h = (Handler *)self; IUnknown *unknown = NULL; HRESULT inner = E_FAIL;
  h->result = IActivateAudioInterfaceAsyncOperation_GetActivateResult(op, &inner, &unknown);
  if (SUCCEEDED(h->result)) h->result = inner;
  if (SUCCEEDED(h->result)) h->result = IUnknown_QueryInterface(unknown, &kAudioClient, (void **)&h->client);
  if (unknown) IUnknown_Release(unknown);
  SetEvent(h->done);
  return S_OK;
}
static IActivateAudioInterfaceCompletionHandlerVtbl handler_table = { handler_query, handler_ref, handler_ref, handler_done };

static HRESULT open_program(DWORD pid, IAudioClient **client) {
  ActivationParams params = { 1, { pid ? pid : GetCurrentProcessId(), pid ? 0 : 1 } };
  PROPVARIANT arg; IActivateAudioInterfaceAsyncOperation *op = NULL;
  Handler handler = { { &handler_table }, CreateEventW(NULL, TRUE, FALSE, NULL), E_FAIL, NULL };
  memset(&arg, 0, sizeof arg);
  arg.vt = VT_BLOB;
  arg.blob.cbSize = sizeof params;
  arg.blob.pBlobData = (BYTE *)&params;
  HRESULT hr = ActivateAudioInterfaceAsync(L"VAD\\Process_Loopback", &kAudioClient, &arg, &handler.face, &op);
  if (SUCCEEDED(hr)) {
    WaitForSingleObject(handler.done, INFINITE);
    hr = handler.result;
  }
  if (op) IActivateAudioInterfaceAsyncOperation_Release(op);
  CloseHandle(handler.done);
  *client = handler.client;
  return hr;
}

static HRESULT open_input(UINT index, IAudioClient **client) {
  IMMDeviceEnumerator *list = device_list(); IMMDeviceCollection *devices; IMMDevice *device;
  if (!list) return E_FAIL;
  HRESULT hr = IMMDeviceEnumerator_EnumAudioEndpoints(list, eCapture, DEVICE_STATE_ACTIVE, &devices);
  IMMDeviceEnumerator_Release(list);
  if (FAILED(hr)) return hr;
  hr = IMMDeviceCollection_Item(devices, index, &device);
  IMMDeviceCollection_Release(devices);
  if (FAILED(hr)) return hr;
  hr = IMMDevice_Activate(device, &kAudioClient, CLSCTX_ALL, NULL, (void **)client);
  IMMDevice_Release(device);
  return hr;
}

static void record(SOCKET s, DWORD pid, int input) {
  IAudioClient *client = NULL; IAudioCaptureClient *capture = NULL;
  WAVEFORMATEX format = { WAVE_FORMAT_IEEE_FLOAT, 2, RATE, RATE * FRAME, FRAME, 32, 0 };
  HANDLE ready = CreateEventW(NULL, FALSE, FALSE, NULL);
  const char *step = "open";
  DWORD flags = AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY
    | (input < 0 ? AUDCLNT_STREAMFLAGS_LOOPBACK : 0);
  HRESULT hr = input < 0 ? open_program(pid, &client) : open_input((UINT)input, &client);
  if (SUCCEEDED(hr)) { step = "start"; hr = IAudioClient_Initialize(client, AUDCLNT_SHAREMODE_SHARED, flags, 1000000, 0, &format, NULL); }
  if (SUCCEEDED(hr)) hr = IAudioClient_SetEventHandle(client, ready);
  if (SUCCEEDED(hr)) hr = IAudioClient_GetService(client, &kCaptureClient, (void **)&capture);
  if (SUCCEEDED(hr)) hr = IAudioClient_Start(client);
  if (FAILED(hr)) {
    char message[160];
    snprintf(message, sizeof message, "Windows would not %s this source (0x%08lX).", step, (unsigned long)hr);
    fail(s, message);
    goto end;
  }
  int one = 1, small = 32768;
  setsockopt(s, IPPROTO_TCP, TCP_NODELAY, (char *)&one, sizeof one);
  setsockopt(s, SOL_SOCKET, SO_SNDBUF, (char *)&small, sizeof small);
  if (!stream_head(s)) goto end;

  // A program that goes quiet may stop sending anything at all. Fill the gap
  // with silence so time on the page keeps moving.
  static const BYTE zeros[4800 * FRAME];
  LARGE_INTEGER hz, now; LONGLONG last;
  QueryPerformanceFrequency(&hz); QueryPerformanceCounter(&now); last = now.QuadPart;
  for (DWORD checked = GetTickCount();;) {
    WaitForSingleObject(ready, 20);
    UINT32 waiting = 0; int got = 0;
    while (SUCCEEDED(hr = IAudioCaptureClient_GetNextPacketSize(capture, &waiting)) && waiting) {
      BYTE *data; UINT32 frames; DWORD state;
      hr = IAudioCaptureClient_GetBuffer(capture, &data, &frames, &state, NULL, NULL);
      if (FAILED(hr)) break;
      int ok = 1;
      if (state & AUDCLNT_BUFFERFLAGS_SILENT) {
        for (UINT32 left = frames; ok && left;) { UINT32 n = left < 4800 ? left : 4800; ok = send_all(s, zeros, n * FRAME); left -= n; }
      } else ok = send_all(s, data, frames * FRAME);
      IAudioCaptureClient_ReleaseBuffer(capture, frames);
      if (!ok) goto stop;
      got = 1;
    }
    if (FAILED(hr)) break;   // the device went away
    QueryPerformanceCounter(&now);
    if (got) last = now.QuadPart;
    else if (now.QuadPart - last > hz.QuadPart / 10) {
      // Stay 80 ms behind, so silence never runs ahead of returning sound.
      LONGLONG frames = (now.QuadPart - last) * RATE / hz.QuadPart - RATE * 8 / 100;
      if (frames > 4800) frames = 4800;
      if (!send_all(s, zeros, (int)frames * FRAME)) break;
      last = now.QuadPart - hz.QuadPart * 8 / 100;
    }
    if (GetTickCount() - checked > 500) { checked = GetTickCount(); if (hung_up(s, 0)) break; }
  }
stop:
  IAudioClient_Stop(client);
end:
  if (capture) IAudioCaptureClient_Release(capture);
  if (client) IAudioClient_Release(client);
  CloseHandle(ready);
}

// ---- requests ---------------------------------------------------------------------

// Every page goes out with the version switch (versions.js) put in its head,
// older saved builds too, so any of them can switch to any other.
static void send_page(SOCKET s, const char *html, int n) {
  HRSRC found = FindResourceW(NULL, L"SWITCH", (LPCWSTR)RT_RCDATA);
  const char *js = found ? LockResource(LoadResource(NULL, found)) : NULL, *at = NULL;
  int js_size = found ? (int)SizeofResource(NULL, found) : 0;
  for (int i = 0; js && i + 6 <= n; i++) if (!memcmp(html + i, "<head>", 6)) { at = html + i + 6; break; }
  if (!at) { reply(s, "200 OK", "text/html; charset=utf-8", html, n); return; }
  char head[512]; int cut = (int)(at - html);
  int size = n + js_size + 17;   // <script> and </script>
  int h = snprintf(head, sizeof head, "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: %d\r\n"
    "Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n", size);
  if (send_all(s, head, h) && send_all(s, html, cut) && send_all(s, "<script>", 8) && send_all(s, js, js_size) && send_all(s, "</script>", 9))
    send_all(s, at, n - cut);
}

static void page(SOCKET s) {
  HRSRC found = FindResourceW(NULL, L"PAGE", (LPCWSTR)RT_RCDATA);
  if (!found) { fail(s, "The page is missing from this build."); return; }
  send_page(s, LockResource(LoadResource(NULL, found)), (int)SizeofResource(NULL, found));
}

// Each build leaves a copy of its page in Versions next to this program, with a
// list of them in Versions\versions.json, for switching between builds.
static char *read_whole(const wchar_t *path, int *size) {
  HANDLE f = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE, NULL, OPEN_EXISTING, 0, NULL);
  LARGE_INTEGER n; char *text = NULL; DWORD got = 0;
  if (f == INVALID_HANDLE_VALUE) return NULL;
  if (GetFileSizeEx(f, &n) && n.QuadPart < (64 << 20) && (text = malloc((size_t)n.QuadPart + 1))) {
    if (!ReadFile(f, text, (DWORD)n.QuadPart, &got, NULL) || got != (DWORD)n.QuadPart) { free(text); text = NULL; }
    else *size = (int)got;
  }
  CloseHandle(f);
  return text;
}
static int settings_path(wchar_t *path, const wchar_t *name);
static void versions(SOCKET s) {
  wchar_t path[MAX_PATH]; int n = 0;
  char *text = settings_path(path, L"Versions\\versions.json") ? read_whole(path, &n) : NULL;
  if (text) reply(s, "200 OK", "application/json; charset=utf-8", text, n);
  else reply(s, "200 OK", "application/json", "[]", 2);
  free(text);
}
// An optional kick model for live sound. It is not part of the program.
static void kick_model(SOCKET s) {
  wchar_t path[MAX_PATH]; int n = 0;
  char *bytes = settings_path(path, L"KickModel.bin") ? read_whole(path, &n) : NULL;
  if (bytes) reply(s, "200 OK", "application/octet-stream", bytes, n);
  else reply(s, "404 Not Found", "text/plain", "None", 4);
  free(bytes);
}
static void version(SOCKET s, const char *id) {
  wchar_t name[96], path[MAX_PATH]; int n = 0, len = (int)strlen(id);
  if (!len || len > 64) { reply(s, "404 Not Found", "text/plain", "Not found", 9); return; }
  for (int i = 0; i < len; i++) if (!strchr("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_", id[i])) {
    reply(s, "404 Not Found", "text/plain", "Not found", 9); return;
  }
  swprintf(name, 96, L"Versions\\%hs.html", id);
  char *html = settings_path(path, name) ? read_whole(path, &n) : NULL;
  if (html) send_page(s, html, n);
  else reply(s, "404 Not Found", "text/plain", "That build is not saved", 23);
  free(html);
}

// The settings live in a file of their own, not in the browser's storage, which
// is written late and belongs to one browser profile. Each save goes to a
// second file that then takes the place of the first, so a crash at any moment
// leaves either the old settings or the new ones, whole.
static CRITICAL_SECTION saving;
static int settings_path(wchar_t *path, const wchar_t *name) {
  DWORD n = GetModuleFileNameW(NULL, path, MAX_PATH);
  wchar_t *slash = n && n < MAX_PATH ? wcsrchr(path, L'\\') : NULL;
  if (!slash || slash + 1 - path + lstrlenW(name) >= MAX_PATH) return 0;
  lstrcpyW(slash + 1, name);
  return 1;
}
static void load_settings(SOCKET s) {
  wchar_t path[MAX_PATH]; char text[4096]; DWORD n = 0;
  EnterCriticalSection(&saving);
  HANDLE f = settings_path(path, L"Settings.json") ? CreateFileW(path, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, 0, NULL) : INVALID_HANDLE_VALUE;
  if (f != INVALID_HANDLE_VALUE) { if (!ReadFile(f, text, sizeof text, &n, NULL)) n = 0; CloseHandle(f); }
  LeaveCriticalSection(&saving);
  if (n) reply(s, "200 OK", "application/json", text, (int)n);
  else reply(s, "404 Not Found", "text/plain", "None", 4);
}
static void save_settings(SOCKET s, const char *text, int size) {
  wchar_t path[MAX_PATH], fresh[MAX_PATH]; DWORD wrote = 0; int ok = 0;
  EnterCriticalSection(&saving);
  if (settings_path(path, L"Settings.json") && settings_path(fresh, L"Settings.json.new")) {
    HANDLE f = CreateFileW(fresh, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (f != INVALID_HANDLE_VALUE) {
      ok = WriteFile(f, text, (DWORD)size, &wrote, NULL) && (int)wrote == size && FlushFileBuffers(f);
      CloseHandle(f);
      ok = ok && MoveFileExW(fresh, path, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH);
    }
  }
  LeaveCriticalSection(&saving);
  if (ok) reply(s, "200 OK", "text/plain", "Saved", 5);
  else reply(s, "500 Internal Server Error", "text/plain", "Not saved", 9);
}

// A song added to the Crate from the page: POST /crate/NAME, NAME %-encoded
// UTF-8. It is written beside its final name and then renamed. A song already
// there by that name is kept as it is.
static void save_crate_song(SOCKET s, const char *from, char *body, int got, long long want) {
  char utf8[ROOM]; int n = 0; wchar_t name[ROOM], folder[ROOM], path[ROOM], part[ROOM];
  for (; *from && n < ROOM - 1; from++) {
    int c = (unsigned char)*from;
    if (c == '%') {
      char hex[3] = { from[1], from[1] ? from[2] : 0, 0 }, *end;
      c = (int)strtol(hex, &end, 16);
      if (end != hex + 2) c = 0;
      from += 2;
    }
    if (c < 32 || strchr("/\\:*?\"<>|", c)) { reply(s, "400 Bad Request", "text/plain", "Bad name", 8); return; }
    utf8[n++] = (char)c;
  }
  utf8[n] = 0;
  if (!n || utf8[0] == '.' || MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, utf8, -1, name, ROOM - 8) <= 0 || !is_song(name)) {
    reply(s, "400 Bad Request", "text/plain", "Bad name", 8); return;
  }
  if (want < 1 || want > (1LL << 30) || got > want) { reply(s, "400 Bad Request", "text/plain", "Bad size", 8); return; }
  crate_folder(folder);
  CreateDirectoryW(folder, NULL);
  if (_snwprintf(path, ROOM, L"%ls\\%ls", folder, name) < 0 || _snwprintf(part, ROOM, L"%ls.part", path) < 0) { fail(s, "Name too long"); return; }
  HANDLE f = CreateFileW(part, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
  if (f == INVALID_HANDLE_VALUE) { fail(s, "Could not write"); return; }
  DWORD wrote; int ok = !got || (WriteFile(f, body, (DWORD)got, &wrote, NULL) && (int)wrote == got);
  char *chunk = malloc(1 << 18);
  if (!chunk) ok = 0;
  for (long long left = want - got; ok && left > 0;) {
    int r = recv(s, chunk, (int)(left < (1 << 18) ? left : (1 << 18)), 0);
    if (r <= 0) { ok = 0; break; }
    ok = WriteFile(f, chunk, (DWORD)r, &wrote, NULL) && (int)wrote == r;
    left -= r;
  }
  free(chunk);
  CloseHandle(f);
  if (!ok) { DeleteFileW(part); reply(s, "500 Internal Server Error", "text/plain", "Not saved", 9); return; }
  if (MoveFileExW(part, path, 0)) reply(s, "200 OK", "text/plain", "Saved", 5);
  else { DeleteFileW(part); reply(s, "200 OK", "text/plain", "Already there", 13); }
}

// A build may add private routes of its own: tools/build-app.mjs compiles with
// PV_EXTRAS naming a C file (from the gitignored private/ folder) that defines
//   static int extra_get(SOCKET s, const char *path)
//   static int extra_post(SOCKET s, char *where, char *body, int got, long long want)
// each returning 1 if it answered the request. It sees this file's helpers.
#ifdef PV_EXTRAS
#include PV_EXTRAS
#endif

static unsigned __stdcall serve(void *arg) {
  SOCKET s = (SOCKET)(UINT_PTR)arg;
  char request[8192], host[64]; int size = 0;
  DWORD patience = 5000;
  setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, (char *)&patience, sizeof patience);
  while (size < (int)sizeof request - 1) {
    int n = recv(s, request + size, (int)sizeof request - 1 - size, 0);
    if (n <= 0) goto close;
    size += n; request[size] = 0;
    if (strstr(request, "\r\n\r\n")) break;
  }
  // The address must be this one, so a website can't point its own name here,
  // and the request must not come from another site's page.
  snprintf(host, sizeof host, "\r\nHost: 127.0.0.1:%d\r\n", port);
  char *body = strstr(request, "\r\n\r\n");
  if (!body) goto close;
  body += 4;
  int got = (int)(request + size - body);
  body[-1] = 0;   // the checks below look at the headers only
  int post = !strncmp(request, "POST /settings ", 15), adding = !strncmp(request, "POST /crate/", 12);
#ifdef PV_EXTRAS
  int extra = !post && !adding && !strncmp(request, "POST /", 6);
#else
  int extra = 0;
#endif
  // Only this program's own page may save.
  if ((post || adding || extra) && !strstr(request, "\r\nSec-Fetch-Site: same-origin")) post = adding = extra = 0;
  if ((!post && !adding && !extra && strncmp(request, "GET /", 5)) || !strstr(request, host) || strstr(request, "\r\nSec-Fetch-Site: cross-site")
      || strstr(request, "\r\nSec-Fetch-Site: same-site")) {
    reply(s, "403 Forbidden", "text/plain", "Forbidden", 9);
    goto close;
  }
#ifdef PV_EXTRAS
  if (extra) {
    char *where = request + 6;
    where[strcspn(where, " ")] = 0;
    const char *length = strstr(where + strlen(where) + 1, "\r\nContent-Length: ");
    if (!extra_post(s, where, body, got, length ? _atoi64(length + 18) : 0)) reply(s, "404 Not Found", "text/plain", "Not found", 9);
    goto close;
  }
#endif
  if (adding) {
    char *where = request + 12;
    where[strcspn(where, " ")] = 0;
    const char *length = strstr(where + strlen(where) + 1, "\r\nContent-Length: ");
    save_crate_song(s, where, body, got, length ? _atoi64(length + 18) : 0);
    goto close;
  }
  if (post) {
    const char *length = strstr(request, "\r\nContent-Length: ");
    int want = length ? atoi(length + 18) : 0;
    if (want < 2 || want > 4096 || body + want > request + sizeof request - 1) { reply(s, "400 Bad Request", "text/plain", "Bad size", 8); goto close; }
    while (got < want) {
      int n = recv(s, body + got, want - got, 0);
      if (n <= 0) goto close;   // cut off: keep what was saved before
      got += n;
    }
    if (body[0] != '{' || body[want - 1] != '}') reply(s, "400 Bad Request", "text/plain", "Not settings", 12);
    else save_settings(s, body, want);
    goto close;
  }
  CoInitializeEx(NULL, COINIT_MULTITHREADED);
  char *path = request + 4;
  path[strcspn(path, " ")] = 0;
  if (!strcmp(path, "/")) page(s);
  else if (!strcmp(path, "/settings")) load_settings(s);
  else if (!strcmp(path, "/versions")) versions(s);
  else if (!strcmp(path, "/kick-model")) kick_model(s);
  else if (!strncmp(path, "/v/", 3)) version(s, path + 3);
  else if (!strcmp(path, "/sources")) sources(s);
  else if (!strncmp(path, "/audio?pid=", 11)) record(s, strtoul(path + 11, NULL, 10), -1);
  else if (!strncmp(path, "/playing?pid=", 13)) playing(s, strtoul(path + 13, NULL, 10));
  else if (!strncmp(path, "/audio?input=", 13)) record(s, 0, atoi(path + 13));
  else if (!strcmp(path, "/crate")) crate(s);
  else if (!strcmp(path, "/open-crate")) open_crate(s);
  else if (!strncmp(path, "/song/", 6)) song(s, path + 6);
  else if (!strncmp(path, "/stem/", 6)) stem(s, path + 6);
  else if (!strcmp(path, "/drives")) drives(s);
  else if (!strncmp(path, "/folder?path=", 13)) folder(s, path + 13);
  else if (!strncmp(path, "/tree?path=", 11)) tree(s, path + 11);
  else if (!strncmp(path, "/file?path=", 11)) music_file(s, path + 11);
  else if (!strcmp(path, "/alive")) {
    InterlockedIncrement(&windows_open); InterlockedExchange(&window_seen, 1);
    if (stream_head(s)) while (!hung_up(s, 1000)) {}
    InterlockedDecrement(&windows_open);
  }
#ifdef PV_EXTRAS
  else if (extra_get(s, path)) {}
#endif
  else reply(s, "404 Not Found", "text/plain", "Not found", 9);
  CoUninitialize();
close:
  shutdown(s, SD_SEND);
  closesocket(s);
  return 0;
}

static unsigned __stdcall listen_(void *arg) {
  SOCKET server = (SOCKET)(UINT_PTR)arg;
  for (;;) {
    SOCKET s = accept(server, NULL, NULL);
    if (s == INVALID_SOCKET) { Sleep(50); continue; }
    uintptr_t thread = _beginthreadex(NULL, 0, serve, (void *)(UINT_PTR)s, 0, NULL);
    if (thread) CloseHandle((HANDLE)thread); else closesocket(s);
  }
}

// Edge is part of Windows. As an app window it has no tabs or address bar, and
// its own profile keeps it apart from the browser you use.
static void open_window(void) {
  wchar_t edge[MAX_PATH], data[MAX_PATH], args[1024], url[64]; DWORD size = sizeof edge;
  swprintf(url, 64, L"http://127.0.0.1:%d/", port);
  if (RegGetValueW(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\msedge.exe", NULL,
      RRF_RT_REG_SZ, NULL, edge, &size) == ERROR_SUCCESS) {
    ExpandEnvironmentStringsW(L"%LOCALAPPDATA%\\ParticleVisualizer", data, MAX_PATH);
    swprintf(args, 1024, L"--app=%ls --user-data-dir=\"%ls\" --window-size=1280,800 --no-first-run --no-default-browser-check --disable-background-mode --disable-sync", url, data);
    if ((INT_PTR)ShellExecuteW(NULL, L"open", edge, args, NULL, SW_SHOWNORMAL) > 32) return;
  }
  ShellExecuteW(NULL, L"open", url, NULL, NULL, SW_SHOWNORMAL);
}

// Tells one build from another by the page inside it.
static unsigned build_id(void) {
  HRSRC found = FindResourceW(NULL, L"PAGE", (LPCWSTR)RT_RCDATA);
  const unsigned char *at = found ? LockResource(LoadResource(NULL, found)) : NULL;
  unsigned hash = 2166136261u;
  for (DWORD i = 0, n = found ? SizeofResource(NULL, found) : 0; i < n; i++) hash = (hash ^ at[i]) * 16777619u;
  return hash ? hash : 1;
}

int native_window(int port, HANDLE leave);

int WINAPI WinMain(HINSTANCE a, HINSTANCE b, LPSTR line, int show) {
  (void)a; (void)b; (void)show;
  int quiet = strstr(line, "--no-window") != NULL;   // for tests: serve only, until stopped
  WSADATA wsa; SOCKET server = INVALID_SOCKET;
  HANDLE only = quiet ? NULL : CreateMutexW(NULL, FALSE, L"ParticleVisualizer"), leave = NULL;
  if (only && GetLastError() == ERROR_ALREADY_EXISTS) {
    // Already running. If it is this same build, bring its window forward. A
    // browser profile only allows six connections to one address, so a pile of
    // windows would starve itself.
    HWND window = FindWindowW(L"ParticleVisualizerWindow", NULL);
    if (!window) window = FindWindowW(L"Chrome_WidgetWin_1", L"Particle Visualizer");   // a build that used an Edge window
    HANDLE map = OpenFileMappingW(FILE_MAP_READ, FALSE, L"ParticleVisualizerPort");
    int *shared = map ? MapViewOfFile(map, FILE_MAP_READ, 0, 0, 0) : NULL;   // a whole page: zeros where an older build wrote nothing
    if (window && shared && (unsigned)shared[1] == build_id()) {
      if (IsIconic(window)) ShowWindow(window, SW_RESTORE);
      SetForegroundWindow(window);
      return 0;
    }
    if (shared) UnmapViewOfFile(shared);
    if (map) CloseHandle(map);
    // An older build, or one whose window has just closed. Take its place, or
    // the page shown would be the old one.
    for (int i = 0; window && i < 50; i++) {
      if (!i) PostMessageW(window, WM_CLOSE, 0, 0);
      Sleep(100);
      if (!IsWindow(window)) break;
    }
    if (window) Sleep(300);   // the page saves its last change as it closes
    leave = OpenEventW(EVENT_MODIFY_STATE, FALSE, L"ParticleVisualizerLeave");
    if (leave) { SetEvent(leave); CloseHandle(leave); }
    for (int i = 0;; i++) {
      CloseHandle(only);
      Sleep(100);
      only = CreateMutexW(NULL, FALSE, L"ParticleVisualizer");
      if (GetLastError() != ERROR_ALREADY_EXISTS) break;
      if (i == 150) {
        MessageBoxW(NULL, L"An older Particle Visualizer is still open. Close it and try again.", L"Particle Visualizer", MB_ICONWARNING);
        return 1;
      }
    }
  }
  leave = quiet ? NULL : CreateEventW(NULL, TRUE, FALSE, L"ParticleVisualizerLeave");
  InitializeCriticalSection(&saving);
  WSAStartup(MAKEWORD(2, 2), &wsa);
  for (port = FIRST_PORT; port < FIRST_PORT + 20; port++) {
    struct sockaddr_in at = { 0 }; int yes = 1;
    at.sin_family = AF_INET; at.sin_port = htons((u_short)port); at.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    server = socket(AF_INET, SOCK_STREAM, 0);
    setsockopt(server, SOL_SOCKET, SO_EXCLUSIVEADDRUSE, (char *)&yes, sizeof yes);
    if (!bind(server, (struct sockaddr *)&at, sizeof at) && !listen(server, 16)) break;
    closesocket(server); server = INVALID_SOCKET;
  }
  if (server == INVALID_SOCKET) {
    MessageBoxW(NULL, L"The visualizer could not open a local connection.", L"Particle Visualizer", MB_ICONERROR);
    return 1;
  }
  if (quiet) { listen_((void *)(UINT_PTR)server); return 0; }
  HANDLE map = CreateFileMappingW(INVALID_HANDLE_VALUE, NULL, PAGE_READWRITE, 0, 2 * sizeof(int), L"ParticleVisualizerPort");
  int *shared = map ? MapViewOfFile(map, FILE_MAP_WRITE, 0, 0, 0) : NULL;
  if (shared) { shared[0] = port; shared[1] = (int)build_id(); }
  _beginthreadex(NULL, 0, listen_, (void *)(UINT_PTR)server, 0, NULL);
  // Its own window, or an Edge app window where WebView2 can't be used.
  if (native_window(port, leave)) return 0;
  open_window();
  // Leave a few seconds for a reload before deciding the window has closed.
  for (int idle = 0; idle < (window_seen ? 4 : 60); idle++) {
    if (leave ? WaitForSingleObject(leave, 1000) == WAIT_OBJECT_0 : (Sleep(1000), 0)) break;   // a newer build takes over
    if (windows_open > 0) idle = -1;
  }
  return 0;
}
