#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <wchar.h>

#define WJ_PATH (MAX_PATH * 2)

static void wj_say(const wchar_t *text) {
  MessageBoxW(NULL, text, L"Cannot start", MB_OK | MB_ICONERROR);
}

static const wchar_t *wj_rest(const wchar_t *line) {
  if (*line == L'"') {
    line++;
    while (*line != 0 && *line != L'"') line++;
    if (*line == L'"') line++;
  } else {
    while (*line != 0 && *line != L' ' && *line != L'\t') line++;
  }
  return line;
}

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE previous, PWSTR unused, int show) {
  (void)instance;
  (void)previous;
  (void)unused;
  (void)show;
  SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32);

  wchar_t self[WJ_PATH];
  DWORD n = GetModuleFileNameW(NULL, self, WJ_PATH);
  if (n == 0 || n >= WJ_PATH) return 2;
  wchar_t *name = wcsrchr(self, L'\\');
  if (name == NULL) return 2;
  *name++ = 0;

  wchar_t program[WJ_PATH];
  if (_snwprintf_s(program, WJ_PATH, _TRUNCATE, L"%s\\app\\%s", self, name) < 0) return 2;
  DWORD attributes = GetFileAttributesW(program);
  if (attributes == INVALID_FILE_ATTRIBUTES || (attributes & FILE_ATTRIBUTE_DIRECTORY) != 0) {
    wchar_t text[WJ_PATH + 160];
    _snwprintf_s(text, sizeof(text) / sizeof(text[0]), _TRUNCATE,
                 L"%s needs its app folder beside it, holding %s.\n\nKeep the two together: copy or move the whole "
                 L"folder they came in.",
                 name, name);
    wj_say(text);
    return 3;
  }

  const wchar_t *rest = wj_rest(GetCommandLineW());
  size_t length = wcslen(program) + wcslen(rest) + 3;
  wchar_t *command = (wchar_t *)HeapAlloc(GetProcessHeap(), 0, (length + 1) * sizeof(wchar_t));
  if (command == NULL) return 2;
  if (_snwprintf_s(command, length + 1, _TRUNCATE, L"\"%s\"%s", program, rest) < 0) return 2;

  STARTUPINFOW si;
  PROCESS_INFORMATION pi;
  ZeroMemory(&si, sizeof(si));
  si.cb = sizeof(si);
  ZeroMemory(&pi, sizeof(pi));
  HANDLE in = GetStdHandle(STD_INPUT_HANDLE), out = GetStdHandle(STD_OUTPUT_HANDLE),
         err = GetStdHandle(STD_ERROR_HANDLE);
  BOOL inherit = FALSE;
  if (out != NULL && out != INVALID_HANDLE_VALUE) {
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdInput = in;
    si.hStdOutput = out;
    si.hStdError = err;
    inherit = TRUE;
  }
  if (!CreateProcessW(program, command, NULL, NULL, inherit, 0, NULL, NULL, &si, &pi)) {
    wj_say(L"The application could not be started.");
    return 4;
  }
  CloseHandle(pi.hThread);
  WaitForSingleObject(pi.hProcess, INFINITE);
  DWORD code = 0;
  GetExitCodeProcess(pi.hProcess, &code);
  CloseHandle(pi.hProcess);
  return (int)code;
}
