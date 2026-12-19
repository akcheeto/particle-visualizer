// The song a program is playing, for the title at the top left during live
// sound. Windows keeps a media session for every player that shows up in its
// volume flyout (Spotify, browsers, most music apps) with the title and artist.
// Spotify's window title also reads "Artist - Title" while it plays, and is
// used if its session can't be read. Other windows aren't: a browser's title
// is a page's.
//
// The media sessions are Windows Runtime objects. Like window.c, this calls
// their methods by position, in the order Windows.Media.winmd declares them,
// so no SDK is needed. combase.dll is loaded when first needed.
#include <windows.h>
#include <wchar.h>

#define CALL(type, object, slot, ...) (((type)((*(void ***)(object))[slot]))(object, ##__VA_ARGS__))
typedef HRESULT (STDMETHODCALLTYPE *MethodP)(void *, void *);
typedef HRESULT (STDMETHODCALLTYPE *MethodUP)(void *, UINT, void *);
typedef HRESULT (STDMETHODCALLTYPE *MethodIP)(void *, const IID *, void **);
typedef ULONG (STDMETHODCALLTYPE *Method0)(void *);
enum { QUERY = 0, RELEASE = 2 };                    // IUnknown
enum { GET_STATUS = 7, GET_RESULTS = 8 };           // IAsyncInfo, and IAsyncOperation<T>.GetResults
enum { REQUEST = 6 };                               // ...SessionManagerStatics
enum { GET_CURRENT = 6, GET_SESSIONS = 7 };         // ...SessionManager
enum { GET_AT = 6, GET_SIZE = 7 };                  // IVectorView<T>
enum { GET_APP = 6, GET_PROPERTIES = 7, GET_PLAYBACK = 9 };   // ...Session
enum { GET_TITLE = 6, GET_ARTIST = 9 };             // ...SessionMediaProperties
enum { GET_PLAYBACK_STATUS = 7 };                   // ...SessionPlaybackInfo; 4 is playing

static const IID kAsyncInfo = { 0x00000036, 0, 0, { 0xC0, 0, 0, 0, 0, 0, 0, 0x46 } };
static const IID kManagerStatics = { 0x2050c4ee, 0x11a0, 0x57de, { 0xae, 0xd7, 0xc9, 0x7c, 0x70, 0x33, 0x82, 0x45 } };

typedef void *RtString;
static HRESULT (WINAPI *ro_factory)(RtString, const IID *, void **);
static HRESULT (WINAPI *make_string)(const wchar_t *, UINT32, RtString *);
static HRESULT (WINAPI *drop_string)(RtString);
static const wchar_t *(WINAPI *string_text)(RtString, UINT32 *);

static int load(void) {
  static volatile LONG done; static int ok;
  if (InterlockedCompareExchange(&done, 1, 0) == 0) {
    HMODULE m = LoadLibraryW(L"combase.dll");
    if (m) {
      ro_factory = (void *)GetProcAddress(m, "RoGetActivationFactory");
      make_string = (void *)GetProcAddress(m, "WindowsCreateString");
      drop_string = (void *)GetProcAddress(m, "WindowsDeleteString");
      string_text = (void *)GetProcAddress(m, "WindowsGetStringRawBuffer");
    }
    ok = ro_factory && make_string && drop_string && string_text;
    InterlockedExchange(&done, 2);
  }
  while (done == 1) Sleep(1);
  return ok;
}

static void release(void *object) { if (object) CALL(Method0, object, RELEASE); }

// Waits up to a second for an async operation, then takes its result.
static void *finish(void *op) {
  void *info = NULL, *result = NULL; int status = 0;
  if (!op) return NULL;
  if (SUCCEEDED(CALL(MethodIP, op, QUERY, &kAsyncInfo, &info))) {
    for (int i = 0; i < 200; i++) {
      if (FAILED(CALL(MethodP, info, GET_STATUS, &status)) || status) break;
      Sleep(5);
    }
    release(info);
  }
  if (status == 1) CALL(MethodP, op, GET_RESULTS, &result);
  release(op);
  return result;
}

static void text_of(void *object, int slot, wchar_t *out, int room) {
  RtString s = NULL;
  out[0] = 0;
  if (FAILED(CALL(MethodP, object, slot, &s)) || !s) return;
  lstrcpynW(out, string_text(s, NULL), room);
  drop_string(s);
}

// "Spotify.exe" matches Spotify's own session ("Spotify.exe"), and the Store
// version's ("SpotifyAB.SpotifyMusic_...!Spotify").
static int same_app(const wchar_t *app, const wchar_t *file) {
  wchar_t a[256], f[256];
  lstrcpynW(a, app, 256); lstrcpynW(f, file, 256);
  CharLowerW(a); CharLowerW(f);
  wchar_t *dot = wcsrchr(f, L'.');
  if (dot && !wcscmp(dot, L".exe")) *dot = 0;
  return f[0] && wcsstr(a, f) != NULL;
}

static int from_sessions(const wchar_t *file, wchar_t *title, int title_room, wchar_t *artist, int artist_room) {
  static const wchar_t name[] = L"Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager";
  RtString class_name = NULL; void *statics = NULL, *op = NULL, *manager, *session = NULL; int found = 0;
  if (!load() || FAILED(make_string(name, (UINT32)wcslen(name), &class_name))) return 0;
  HRESULT hr = ro_factory(class_name, &kManagerStatics, &statics);
  drop_string(class_name);
  if (FAILED(hr)) return 0;
  CALL(MethodP, statics, REQUEST, &op);
  release(statics);
  if (!(manager = finish(op))) return 0;
  if (!file) CALL(MethodP, manager, GET_CURRENT, &session);
  else {
    // Of that program's sessions, the one playing, or else the first.
    void *list = NULL; UINT n = 0; int playing = 0;
    if (SUCCEEDED(CALL(MethodP, manager, GET_SESSIONS, &list)) && list) {
      CALL(MethodP, list, GET_SIZE, &n);
      for (UINT i = 0; i < n && !playing; i++) {
        void *one = NULL, *info = NULL; wchar_t app[256]; int status = 0;
        if (FAILED(CALL(MethodUP, list, GET_AT, i, &one)) || !one) continue;
        text_of(one, GET_APP, app, 256);
        if (!same_app(app, file)) { release(one); continue; }
        if (SUCCEEDED(CALL(MethodP, one, GET_PLAYBACK, &info)) && info) {
          CALL(MethodP, info, GET_PLAYBACK_STATUS, &status);
          release(info);
        }
        playing = status == 4;
        if (!session || playing) { release(session); session = one; } else release(one);
      }
      release(list);
    }
  }
  release(manager);
  if (session) {
    void *props; op = NULL;
    CALL(MethodP, session, GET_PROPERTIES, &op);
    if ((props = finish(op))) {
      text_of(props, GET_TITLE, title, title_room);
      text_of(props, GET_ARTIST, artist, artist_room);
      found = title[0] != 0;
      release(props);
    }
    release(session);
  }
  return found;
}

typedef struct { const wchar_t *file; wchar_t text[512]; } Search;
static BOOL CALLBACK window_title(HWND w, LPARAM arg) {
  Search *s = (Search *)arg; DWORD pid = 0; wchar_t path[1024], text[512]; DWORD size = 1024;
  if (!IsWindowVisible(w) || GetWindow(w, GW_OWNER) || GetWindowTextW(w, text, 512) < 3 || !wcsstr(text, L" - ")) return TRUE;
  GetWindowThreadProcessId(w, &pid);
  HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!h) return TRUE;
  BOOL ok = QueryFullProcessImageNameW(h, 0, path, &size);
  CloseHandle(h);
  const wchar_t *base = wcsrchr(path, L'\\');
  if (!ok || _wcsicmp(base ? base + 1 : path, s->file)) return TRUE;
  lstrcpyW(s->text, text);
  return FALSE;
}

static int from_window(const wchar_t *file, wchar_t *title, int title_room, wchar_t *artist, int artist_room) {
  Search s = { file, { 0 } };
  EnumWindows(window_title, (LPARAM)&s);
  wchar_t *dash = wcsstr(s.text, L" - ");
  if (!dash) return 0;
  *dash = 0;
  lstrcpynW(artist, s.text, artist_room);
  lstrcpynW(title, dash + 3, title_room);
  return 1;
}

// file is the program's file name, such as Spotify.exe, or NULL for whatever
// Windows counts as playing now. The calling thread must have COM started.
int now_playing(const wchar_t *file, wchar_t *title, int title_room, wchar_t *artist, int artist_room) {
  title[0] = artist[0] = 0;
  if (from_sessions(file, title, title_room, artist, artist_room)) return 1;
  title[0] = artist[0] = 0;
  return file && !_wcsicmp(file, L"Spotify.exe") && from_window(file, title, title_room, artist, artist_room);
}
