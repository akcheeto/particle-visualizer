// The visualizer's own window. The page is drawn inside it by WebView2, the
// part of Windows that shows web content in programs. It comes with Windows 11
// and Edge, so there is nothing to install. If it is missing, the caller falls
// back to an Edge app window.
//
// WebView2 is used through its COM interfaces directly, so no SDK is needed.
// Each call goes through the interface's table of methods by position, in the
// order WebView2.h declares them.
#include <windows.h>
#include <dwmapi.h>
#include <stdio.h>

#define CLASS_NAME L"ParticleVisualizerWindow"
#define CALL(type, object, slot, ...) (((type)((*(void ***)(object))[slot]))(object, ##__VA_ARGS__))

typedef HRESULT (STDMETHODCALLTYPE *Create)(BOOL, int, PCWSTR, IUnknown *, void *);
typedef HRESULT (STDMETHODCALLTYPE *Method0)(void *);
typedef HRESULT (STDMETHODCALLTYPE *MethodP)(void *, void *);
typedef HRESULT (STDMETHODCALLTYPE *MethodPP)(void *, void *, void *);
typedef HRESULT (STDMETHODCALLTYPE *MethodB)(void *, BOOL);
typedef HRESULT (STDMETHODCALLTYPE *MethodR)(void *, RECT);

// ICoreWebView2Environment
enum { CREATE_CONTROLLER = 3 };
// ICoreWebView2Controller
enum { PUT_IS_VISIBLE = 4, PUT_BOUNDS = 6, MOVE_FOCUS = 12, CLOSE_CONTROLLER = 24, GET_CORE = 25 };
// ICoreWebView2
enum { GET_SETTINGS = 3, NAVIGATE = 5, ADD_NEW_WINDOW = 44, ADD_TITLE_CHANGED = 46, GET_TITLE = 48,
       ADD_FULL_SCREEN_CHANGED = 52, GET_FULL_SCREEN = 54 };
// ICoreWebView2Settings
enum { PUT_STATUS_BAR = 10, PUT_DEV_TOOLS = 12, PUT_CONTEXT_MENUS = 14, PUT_ZOOM = 18 };

static HWND window;
static void *controller, *view;
static int ready = -1;   // -1 waiting, 0 failed, 1 shown
static wchar_t address[64];
static RECT before;      // where the window was before full screen
static int full;

// A COM object with one method besides IUnknown, enough for every handler here.
typedef struct { void **table; LONG refs; HRESULT (*act)(void *, void *); } Handler;
static HRESULT STDMETHODCALLTYPE ask(Handler *h, REFIID id, void **out) { (void)id; *out = h; InterlockedIncrement(&h->refs); return S_OK; }
static ULONG STDMETHODCALLTYPE hold(Handler *h) { return (ULONG)InterlockedIncrement(&h->refs); }
static ULONG STDMETHODCALLTYPE drop(Handler *h) { return (ULONG)InterlockedDecrement(&h->refs); }
static HRESULT STDMETHODCALLTYPE invoke(Handler *h, void *a, void *b) { return h->act(a, b); }
static void *table[] = { (void *)ask, (void *)hold, (void *)drop, (void *)invoke };
static Handler handler(HRESULT (*act)(void *, void *)) { Handler h = { table, 1, act }; return h; }

static void fit(void) {
  RECT r;
  if (!controller) return;
  GetClientRect(window, &r);
  CALL(MethodR, controller, PUT_BOUNDS, r);
}

// The page asks for full screen (F, or a double-click). Fill the monitor
// without a frame, and put the frame back after.
static void full_screen(BOOL on) {
  if (on == full) return;
  full = on;
  if (on) {
    MONITORINFO m = { .cbSize = sizeof m };
    GetWindowRect(window, &before);
    GetMonitorInfoW(MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST), &m);
    SetWindowLongPtrW(window, GWL_STYLE, WS_POPUP | WS_VISIBLE);
    SetWindowPos(window, HWND_TOP, m.rcMonitor.left, m.rcMonitor.top, m.rcMonitor.right - m.rcMonitor.left,
      m.rcMonitor.bottom - m.rcMonitor.top, SWP_FRAMECHANGED);
  } else {
    SetWindowLongPtrW(window, GWL_STYLE, WS_OVERLAPPEDWINDOW | WS_VISIBLE);
    SetWindowPos(window, NULL, before.left, before.top, before.right - before.left, before.bottom - before.top,
      SWP_FRAMECHANGED | SWP_NOZORDER);
  }
}

static HRESULT on_full_screen(void *sender, void *args) {
  (void)args; BOOL on = FALSE;
  CALL(MethodP, sender, GET_FULL_SCREEN, &on);
  full_screen(on);
  return S_OK;
}
static HRESULT on_title(void *sender, void *args) {
  (void)args; wchar_t *title = NULL;
  if (SUCCEEDED(CALL(MethodP, sender, GET_TITLE, &title)) && title) { if (*title) SetWindowTextW(window, title); CoTaskMemFree(title); }
  return S_OK;
}
// Links that would open a new window open in the browser instead.
static HRESULT on_new_window(void *sender, void *args) { (void)sender; (void)args; return S_OK; }

static Handler full_screen_changed, title_changed, new_window;
static HRESULT on_controller(void *result, void *made) {
  void *settings = NULL; INT64 token;   // an EventRegistrationToken
  if (FAILED((HRESULT)(INT_PTR)result) || !made) { ready = 0; return S_OK; }
  controller = made;
  CALL(Method0, controller, 1);   // AddRef: keep it
  if (FAILED(CALL(MethodP, controller, GET_CORE, &view)) || !view) { ready = 0; return S_OK; }
  if (SUCCEEDED(CALL(MethodP, view, GET_SETTINGS, &settings)) && settings) {
    CALL(MethodB, settings, PUT_STATUS_BAR, FALSE);
    CALL(MethodB, settings, PUT_CONTEXT_MENUS, FALSE);
    CALL(MethodB, settings, PUT_ZOOM, FALSE);
    CALL(MethodB, settings, PUT_DEV_TOOLS, FALSE);
  }
  full_screen_changed = handler(on_full_screen); title_changed = handler(on_title); new_window = handler(on_new_window);
  CALL(MethodPP, view, ADD_FULL_SCREEN_CHANGED, &full_screen_changed, &token);
  CALL(MethodPP, view, ADD_TITLE_CHANGED, &title_changed, &token);
  CALL(MethodPP, view, ADD_NEW_WINDOW, &new_window, &token);
  fit();
  CALL(MethodB, controller, PUT_IS_VISIBLE, TRUE);
  CALL(MethodP, view, NAVIGATE, address);
  ready = 1;
  return S_OK;
}
static Handler controller_made;
static HRESULT on_environment(void *result, void *environment) {
  if (FAILED((HRESULT)(INT_PTR)result) || !environment) { ready = 0; return S_OK; }
  controller_made = handler(on_controller);
  if (FAILED(CALL(MethodPP, environment, CREATE_CONTROLLER, window, &controller_made))) ready = 0;
  return S_OK;
}

static LRESULT CALLBACK handle(HWND w, UINT message, WPARAM wp, LPARAM lp) {
  switch (message) {
  case WM_SIZE: fit(); return 0;
  case WM_SETFOCUS: if (controller) CALL(MethodB, controller, MOVE_FOCUS, 0); return 0;
  case WM_GETMINMAXINFO: ((MINMAXINFO *)lp)->ptMinTrackSize.x = 480; ((MINMAXINFO *)lp)->ptMinTrackSize.y = 300; return 0;
  case WM_CLOSE:
    // Out of sight at once, but give the page a moment to save its last change.
    ShowWindow(w, SW_HIDE);
    SetTimer(w, 1, 400, NULL);
    return 0;
  case WM_TIMER: KillTimer(w, 1); DestroyWindow(w); return 0;
  case WM_DESTROY:
    if (controller) CALL(Method0, controller, CLOSE_CONTROLLER);
    PostQuitMessage(0);
    return 0;
  }
  return DefWindowProcW(w, message, wp, lp);
}

// Where WebView2 is installed, for everyone or for this user.
static HMODULE load_webview(void) {
  static const wchar_t *keys[] = {
    L"SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
    L"SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
  };
  static const HKEY roots[] = { HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER };
  for (int r = 0; r < 2; r++) for (int k = 0; k < 2; k++) {
    wchar_t where[MAX_PATH], version[64], path[MAX_PATH * 2]; DWORD size = sizeof where, vsize = sizeof version;
    if (RegGetValueW(roots[r], keys[k], L"location", RRF_RT_REG_SZ, NULL, where, &size) != ERROR_SUCCESS) continue;
    if (RegGetValueW(roots[r], keys[k], L"pv", RRF_RT_REG_SZ, NULL, version, &vsize) != ERROR_SUCCESS) continue;
    swprintf(path, MAX_PATH * 2, L"%ls\\%ls\\EBWebView\\x64\\EmbeddedBrowserWebView.dll", where, version);
    HMODULE found = LoadLibraryW(path);
    if (found) return found;
  }
  return NULL;
}

// Shows the page at this port in the visualizer's own window until it is
// closed, then returns 1. Returns 0 at once if WebView2 can't be used.
// `leave` is signalled when a newer build takes over.
int native_window(int port, HANDLE leave) {
  HMODULE dll = load_webview();
  Create create = dll ? (Create)(void *)GetProcAddress(dll, "CreateWebViewEnvironmentWithOptionsInternal") : NULL;
  if (!create) return 0;
  CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
  // Sound starts without a click first, as it did in the Edge window.
  SetEnvironmentVariableW(L"WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", L"--autoplay-policy=no-user-gesture-required --disable-features=msSmartScreenProtection");
  swprintf(address, 64, L"http://127.0.0.1:%d/", port);
  WNDCLASSEXW kind = { .cbSize = sizeof kind };
  kind.lpfnWndProc = handle; kind.hInstance = GetModuleHandleW(NULL); kind.lpszClassName = CLASS_NAME;
  kind.hCursor = LoadCursorW(NULL, (LPCWSTR)IDC_ARROW); kind.hbrBackground = CreateSolidBrush(RGB(4, 5, 10));
  kind.hIcon = LoadIconW(kind.hInstance, L"APP"); kind.hIconSm = kind.hIcon;
  RegisterClassExW(&kind);
  window = CreateWindowExW(0, CLASS_NAME, L"Particle Visualizer", WS_OVERLAPPEDWINDOW, CW_USEDEFAULT, CW_USEDEFAULT, 1280, 800,
    NULL, NULL, kind.hInstance, NULL);
  if (!window) return 0;
  BOOL dark = TRUE;   // a dark title bar, like the page
  DwmSetWindowAttribute(window, 20 /* DWMWA_USE_IMMERSIVE_DARK_MODE */, &dark, sizeof dark);
  wchar_t data[MAX_PATH];
  ExpandEnvironmentStringsW(L"%LOCALAPPDATA%\\ParticleVisualizer\\View", data, MAX_PATH);
  Handler made = handler(on_environment);
  if (FAILED(create(TRUE, 0, data, NULL, &made))) { DestroyWindow(window); return 0; }
  // Wait to hear whether it works before showing anything.
  MSG message;
  while (ready < 0 && GetMessageW(&message, NULL, 0, 0) > 0) { TranslateMessage(&message); DispatchMessageW(&message); }
  if (!ready) { DestroyWindow(window); while (PeekMessageW(&message, NULL, 0, 0, PM_REMOVE)) {} return 0; }
  ShowWindow(window, SW_SHOWNORMAL);
  SetForegroundWindow(window);
  for (;;) {
    DWORD got = MsgWaitForMultipleObjects(leave ? 1 : 0, &leave, FALSE, INFINITE, QS_ALLINPUT);
    if (leave && got == WAIT_OBJECT_0) { if (IsWindow(window)) PostMessageW(window, WM_CLOSE, 0, 0); leave = NULL; continue; }
    while (PeekMessageW(&message, NULL, 0, 0, PM_REMOVE)) {
      if (message.message == WM_QUIT) return 1;
      TranslateMessage(&message); DispatchMessageW(&message);
    }
  }
}
