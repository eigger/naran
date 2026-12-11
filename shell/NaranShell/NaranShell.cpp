// NaranShell: Explorer context menu for Naran (IExplorerCommand + WRL).
//
// Two top-level verbs:
//   CompareTwoCommand - visible when exactly 2 items of the same kind are selected
//   NaranMenuCommand  - visible when exactly 1 item is selected; has sub commands
//                       (select as left / compare with left / clear)
//
// Two registration paths reach the same classes (docs/05-shell-integration.md, D-012):
//   1. Windows 11 first menu: packaging/msix/AppxManifest.xml (windows.fileExplorerContextMenus +
//      packaged COM surrogate). The classes run in dllhost.exe with the package identity. The CLSIDs
//      are the uuid() values on the classes below.
//   2. Classic menu ("Show more options" / Shift+F10): naran-setup.ps1 writes HKCU
//      Software\Classes\{*,Directory}\shell\<verb> with ExplorerCommandHandler = a separate CLSID
//      (kClassicCompare / kClassicMenu) whose InprocServer32 points at this DLL. DllGetClassObject maps
//      those CLSIDs to the same classes. This path runs IN-PROC inside explorer.exe (and inside any
//      app's file dialog), so the stability rules below matter even more.
//   Neither CLSID set may ever change after release.
//
// Rules (docs/05-shell-integration.md):
//   * never read file contents, only paths and the folder/file attribute
//   * every COM entry point catches all exceptions
//   * the "left" selection lives in HKCU\Software\Naran\Shell and is owned by this DLL only
//   * naran.exe is looked up next to this DLL
//   * troubleshooting log: %LOCALAPPDATA%\Naran\logs\shell.log

#ifndef NARAN_VERSION
#define NARAN_VERSION L"dev"
#endif

#include <windows.h>
#include <shobjidl_core.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <shellapi.h>
#include <appmodel.h>
#include <wrl/module.h>
#include <wrl/implements.h>
#include <wrl/client.h>

#include <algorithm>
#include <cstdarg>
#include <cstdio>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

#pragma comment(lib, "shlwapi.lib")
#pragma comment(lib, "shell32.lib")
#pragma comment(lib, "advapi32.lib")
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "runtimeobject.lib")

using namespace Microsoft::WRL;

EXTERN_C IMAGE_DOS_HEADER __ImageBase;

namespace {

constexpr wchar_t kRegKey[] = L"Software\\Naran\\Shell";
constexpr wchar_t kPendingPath[] = L"PendingLeft";
constexpr wchar_t kPendingIsFolder[] = L"PendingLeftIsFolder";
constexpr wchar_t kPendingTime[] = L"PendingLeftTime";
constexpr wchar_t kDebugValue[] = L"Debug";  // DWORD 1 = also log GetState/GetTitle (noisy)
constexpr ULONGLONG kPendingTtl100ns = 24ULL * 60 * 60 * 10'000'000;  // 24 hours
constexpr DWORD kMaxItems = 2;  // 3-way merge (3 items) is P1
constexpr ULONGLONG kMaxLogBytes = 512 * 1024;

struct Item {
    std::wstring path;
    bool isFolder = false;
};

// ---------------------------------------------------------------------------
// Logging. Best effort only: a failure to log must never affect Explorer.
// ---------------------------------------------------------------------------

bool DebugLogging() {
    DWORD v = 0;
    DWORD size = sizeof(v);
    RegGetValueW(HKEY_CURRENT_USER, kRegKey, kDebugValue, RRF_RT_REG_DWORD, nullptr, &v, &size);
    return v == 1;
}

std::wstring KnownFolder(REFKNOWNFOLDERID id) {
    PWSTR p = nullptr;
    std::wstring r;
    if (SUCCEEDED(SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, nullptr, &p)) && p) r = p;
    CoTaskMemFree(p);
    return r;
}

std::wstring LogFilePath() {
    const std::wstring base = KnownFolder(FOLDERID_LocalAppData);
    if (!base.empty()) {
        const std::wstring naran = base + L"\\Naran";
        const std::wstring logs = naran + L"\\logs";
        CreateDirectoryW(naran.c_str(), nullptr);
        CreateDirectoryW(logs.c_str(), nullptr);
        if (PathIsDirectoryW(logs.c_str())) return logs + L"\\shell.log";
    }
    wchar_t tmp[MAX_PATH]{};
    GetTempPathW(MAX_PATH, tmp);
    return std::wstring(tmp) + L"naran-shell.log";
}

void LogLine(const std::wstring& msg) noexcept {
    try {
        const std::wstring path = LogFilePath();

        WIN32_FILE_ATTRIBUTE_DATA fad{};
        if (GetFileAttributesExW(path.c_str(), GetFileExInfoStandard, &fad)) {
            const ULONGLONG size = (static_cast<ULONGLONG>(fad.nFileSizeHigh) << 32) | fad.nFileSizeLow;
            if (size > kMaxLogBytes)
                MoveFileExW(path.c_str(), (path + L".old").c_str(), MOVEFILE_REPLACE_EXISTING);
        }

        SYSTEMTIME st{};
        GetLocalTime(&st);
        wchar_t head[64]{};
        swprintf_s(head, L"%04u-%02u-%02u %02u:%02u:%02u.%03u [%lu] ", st.wYear, st.wMonth, st.wDay, st.wHour,
                   st.wMinute, st.wSecond, st.wMilliseconds, GetCurrentProcessId());
        const std::wstring line = std::wstring(head) + msg + L"\r\n";

        const int n = WideCharToMultiByte(CP_UTF8, 0, line.c_str(), static_cast<int>(line.size()), nullptr, 0,
                                          nullptr, nullptr);
        if (n <= 0) return;
        std::string utf8(static_cast<size_t>(n), '\0');
        WideCharToMultiByte(CP_UTF8, 0, line.c_str(), static_cast<int>(line.size()), utf8.data(), n, nullptr,
                            nullptr);

        HANDLE h = CreateFileW(path.c_str(), FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr,
                               OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (h == INVALID_HANDLE_VALUE) return;
        DWORD written = 0;
        WriteFile(h, utf8.data(), static_cast<DWORD>(utf8.size()), &written, nullptr);
        CloseHandle(h);
    } catch (...) {
    }
}

std::wstring Fmt(const wchar_t* fmt, ...) {
    wchar_t buf[1024]{};
    va_list ap;
    va_start(ap, fmt);
    _vsnwprintf_s(buf, _countof(buf), _TRUNCATE, fmt, ap);
    va_end(ap);
    return buf;
}

void LogIdentityOnce() {
    static bool done = false;
    if (done) return;
    done = true;
    UINT32 len = 0;
    const LONG rc = GetCurrentPackageFullName(&len, nullptr);
    if (rc == APPMODEL_ERROR_NO_PACKAGE) {
        LogLine(L"process has NO package identity");
        return;
    }
    std::wstring name(len ? len : 1, L'\0');
    if (GetCurrentPackageFullName(&len, name.data()) == ERROR_SUCCESS) {
        name.resize(wcslen(name.c_str()));
        LogLine(L"package identity: " + name);
    }
}

// ---------------------------------------------------------------------------
// Localization (Korean / English by the user's UI language)
// ---------------------------------------------------------------------------

struct Strings {
    const wchar_t* compareTwo;
    const wchar_t* menu;
    const wchar_t* selectLeft;
    const wchar_t* selectLeftAgain;
    const wchar_t* compareWithFmt;  // %s = left name
    const wchar_t* clearLeft;
};

const Strings& Text() {
    static const Strings ko{L"Naran으로 비교", L"Naran", L"왼쪽으로 선택", L"왼쪽으로 다시 선택",
                            L"'%s'와 비교", L"선택 지우기"};
    static const Strings en{L"Compare with Naran", L"Naran", L"Select as left", L"Select left again",
                            L"Compare with '%s'", L"Clear selection"};
    return PRIMARYLANGID(GetUserDefaultUILanguage()) == LANG_KOREAN ? ko : en;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

std::wstring ModuleDir() {
    // Grow-and-retry: the path may be longer than MAX_PATH (long path support).
    std::wstring buf(MAX_PATH, L'\0');
    for (;;) {
        const DWORD n = GetModuleFileNameW(reinterpret_cast<HMODULE>(&__ImageBase), buf.data(),
                                           static_cast<DWORD>(buf.size()));
        if (n == 0) return {};
        if (n < buf.size()) {
            buf.resize(n);
            break;
        }
        if (buf.size() >= 32768) return {};
        buf.resize(buf.size() * 2);
    }
    const size_t slash = buf.find_last_of(L'\\');
    return slash == std::wstring::npos ? std::wstring() : buf.substr(0, slash);
}

std::wstring NaranExe() { return ModuleDir() + L"\\naran.exe"; }

DWORD ItemCount(IShellItemArray* items) {
    DWORD count = 0;
    if (!items || FAILED(items->GetCount(&count))) return 0;
    return count;
}

// Reads at most kMaxItems items. Only paths and the folder attribute are queried.
// Returns an empty vector when any item has no file system path (e.g. "This PC").
std::vector<Item> GetItems(IShellItemArray* items) {
    std::vector<Item> out;
    const DWORD count = ItemCount(items);
    if (count == 0 || count > kMaxItems) return out;
    for (DWORD i = 0; i < count; ++i) {
        ComPtr<IShellItem> item;
        if (FAILED(items->GetItemAt(i, &item))) return {};
        PWSTR path = nullptr;
        if (FAILED(item->GetDisplayName(SIGDN_FILESYSPATH, &path)) || !path) return {};
        std::wstring p = path;
        CoTaskMemFree(path);
        SFGAOF attrs = 0;
        item->GetAttributes(SFGAO_FOLDER | SFGAO_STREAM, &attrs);
        // Archives (.zip) are both folder and stream: treat them as files.
        out.push_back({std::move(p), (attrs & SFGAO_FOLDER) && !(attrs & SFGAO_STREAM)});
    }
    return out;
}

ULONGLONG NowFileTime() {
    FILETIME ft{};
    GetSystemTimeAsFileTime(&ft);
    return (static_cast<ULONGLONG>(ft.dwHighDateTime) << 32) | ft.dwLowDateTime;
}

std::optional<Item> ReadPending() {
    // Ask for the size first instead of always allocating a worst-case buffer.
    DWORD size = 0;
    if (RegGetValueW(HKEY_CURRENT_USER, kRegKey, kPendingPath, RRF_RT_REG_SZ, nullptr, nullptr, &size) !=
            ERROR_SUCCESS ||
        size < sizeof(wchar_t) || size > 65536 * sizeof(wchar_t))
        return std::nullopt;
    std::vector<wchar_t> path(size / sizeof(wchar_t) + 1, L'\0');
    size = static_cast<DWORD>((path.size() - 1) * sizeof(wchar_t));
    if (RegGetValueW(HKEY_CURRENT_USER, kRegKey, kPendingPath, RRF_RT_REG_SZ, nullptr, path.data(), &size) !=
        ERROR_SUCCESS)
        return std::nullopt;
    DWORD isFolder = 0;
    size = sizeof(isFolder);
    RegGetValueW(HKEY_CURRENT_USER, kRegKey, kPendingIsFolder, RRF_RT_REG_DWORD, nullptr, &isFolder, &size);
    ULONGLONG time = 0;
    size = sizeof(time);
    RegGetValueW(HKEY_CURRENT_USER, kRegKey, kPendingTime, RRF_RT_REG_QWORD, nullptr, &time, &size);
    if (NowFileTime() - time > kPendingTtl100ns) return std::nullopt;  // expired (also when time is missing)
    return Item{path.data(), isFolder != 0};
}

void WritePending(const Item& item) {
    HKEY key = nullptr;
    const LONG rc =
        RegCreateKeyExW(HKEY_CURRENT_USER, kRegKey, 0, nullptr, 0, KEY_SET_VALUE, nullptr, &key, nullptr);
    if (rc != ERROR_SUCCESS) {
        LogLine(Fmt(L"WritePending: RegCreateKeyEx failed (%ld)", rc));
        return;
    }
    RegSetValueExW(key, kPendingPath, 0, REG_SZ, reinterpret_cast<const BYTE*>(item.path.c_str()),
                   static_cast<DWORD>((item.path.size() + 1) * sizeof(wchar_t)));
    const DWORD isFolder = item.isFolder ? 1 : 0;
    RegSetValueExW(key, kPendingIsFolder, 0, REG_DWORD, reinterpret_cast<const BYTE*>(&isFolder), sizeof(isFolder));
    const ULONGLONG now = NowFileTime();
    RegSetValueExW(key, kPendingTime, 0, REG_QWORD, reinterpret_cast<const BYTE*>(&now), sizeof(now));
    RegCloseKey(key);
}

void ClearPending() {
    HKEY key = nullptr;
    if (RegOpenKeyExW(HKEY_CURRENT_USER, kRegKey, 0, KEY_SET_VALUE, &key) == ERROR_SUCCESS) {
        RegDeleteValueW(key, kPendingPath);
        RegDeleteValueW(key, kPendingIsFolder);
        RegDeleteValueW(key, kPendingTime);
        RegCloseKey(key);
    }
}

// ---------------------------------------------------------------------------
// Per-menu-open cache. Explorer calls GetState/GetTitle on every command (and sub command) for the
// same IShellItemArray within a few milliseconds; reading the items and the registry once per menu
// open is enough. Keyed by the array pointer plus a short time window (the pointer alone could be
// reused by a later menu). Only the pointer value is kept (no COM reference). Invoke never uses it.
// ---------------------------------------------------------------------------

struct Snapshot {
    std::vector<Item> items;
    std::optional<Item> pending;
};

constexpr ULONGLONG kSnapshotWindowMs = 750;
std::mutex g_snapshotLock;
const void* g_snapshotKey = nullptr;
ULONGLONG g_snapshotTick = 0;
std::shared_ptr<const Snapshot> g_snapshot;

void InvalidateSnapshot() {
    std::lock_guard<std::mutex> lock(g_snapshotLock);
    g_snapshot.reset();
    g_snapshotKey = nullptr;
}

std::shared_ptr<const Snapshot> GetSnapshot(IShellItemArray* items) {
    const ULONGLONG now = GetTickCount64();
    {
        std::lock_guard<std::mutex> lock(g_snapshotLock);
        if (g_snapshot && items && g_snapshotKey == items && now - g_snapshotTick < kSnapshotWindowMs)
            return g_snapshot;
    }
    auto snap = std::make_shared<Snapshot>();
    snap->items = GetItems(items);
    snap->pending = ReadPending();
    if (items) {
        std::lock_guard<std::mutex> lock(g_snapshotLock);
        g_snapshot = snap;
        g_snapshotKey = items;
        g_snapshotTick = now;
    }
    return snap;
}

// Quotes a path for a command line; doubles a trailing backslash (e.g. "C:\").
std::wstring Quote(const std::wstring& s) {
    std::wstring q = L"\"" + s;
    if (!s.empty() && s.back() == L'\\') q += L'\\';
    return q + L"\"";
}

void LaunchNaran(const std::wstring& args) {
    LogIdentityOnce();
    const std::wstring exe = NaranExe();
    LogLine(L"launch: " + exe + L" " + args);
    if (!PathFileExistsW(exe.c_str())) {
        LogLine(L"launch FAILED: naran.exe not found");
        return;
    }
    const std::wstring dir = ModuleDir();
    SHELLEXECUTEINFOW sei{sizeof(sei)};
    sei.fMask = SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI;
    sei.lpFile = exe.c_str();
    sei.lpParameters = args.c_str();
    sei.lpDirectory = dir.c_str();
    sei.nShow = SW_SHOWNORMAL;
    if (ShellExecuteExW(&sei))
        LogLine(L"launch ok");
    else
        LogLine(Fmt(L"launch FAILED: ShellExecuteEx error %lu", GetLastError()));  // never disturb Explorer
}

std::wstring FileName(const std::wstring& path) {
    std::wstring p = path;
    while (p.size() > 3 && p.back() == L'\\') p.pop_back();
    const wchar_t* n = PathFindFileNameW(p.c_str());
    std::wstring name = (n && *n) ? n : p;
    constexpr size_t kMaxName = 40;
    if (name.size() > kMaxName) name = name.substr(0, kMaxName - 1) + L"…";
    return name;
}

// ---------------------------------------------------------------------------
// COM plumbing
// ---------------------------------------------------------------------------

class CommandBase : public RuntimeClass<RuntimeClassFlags<ClassicCom>, IExplorerCommand> {
public:
    IFACEMETHODIMP GetTitle(IShellItemArray* items, LPWSTR* name) override try {
        *name = nullptr;
        return SHStrDupW(Title(items).c_str(), name);
    } catch (...) {
        return E_FAIL;
    }

    IFACEMETHODIMP GetIcon(IShellItemArray*, LPWSTR* icon) override try {
        *icon = nullptr;
        const std::wstring res = NaranExe() + L",0";
        return SHStrDupW(res.c_str(), icon);
    } catch (...) {
        return E_FAIL;
    }

    IFACEMETHODIMP GetToolTip(IShellItemArray*, LPWSTR* tip) override {
        *tip = nullptr;
        return E_NOTIMPL;
    }

    IFACEMETHODIMP GetCanonicalName(GUID* guid) override {
        *guid = GUID_NULL;
        return S_OK;
    }

    // fOkToBeSlow is ignored on purpose: the work here is a registry read plus path queries of at
    // most kMaxItems items, and it is cached per menu open (GetSnapshot), so it is never slow.
    IFACEMETHODIMP GetState(IShellItemArray* items, BOOL, EXPCMDSTATE* state) override try {
        *state = Visible(items) ? ECS_ENABLED : ECS_HIDDEN;
        if (DebugLogging()) LogLine(Fmt(L"GetState %s -> %s", Name(), *state == ECS_ENABLED ? L"visible" : L"hidden"));
        return S_OK;
    } catch (...) {
        *state = ECS_HIDDEN;
        return S_OK;
    }

    IFACEMETHODIMP Invoke(IShellItemArray* items, IBindCtx*) override try {
        LogLine(Fmt(L"Invoke %s (%lu items)", Name(), ItemCount(items)));
        Run(items);
        return S_OK;
    } catch (...) {
        LogLine(Fmt(L"Invoke %s: exception swallowed", Name()));
        return E_FAIL;
    }

    IFACEMETHODIMP GetFlags(EXPCMDFLAGS* flags) override {
        *flags = Flags();
        return S_OK;
    }

    IFACEMETHODIMP EnumSubCommands(IEnumExplorerCommand** e) override {
        *e = nullptr;
        return E_NOTIMPL;
    }

protected:
    virtual const wchar_t* Name() = 0;  // for the log only
    virtual std::wstring Title(IShellItemArray* items) = 0;
    virtual bool Visible(IShellItemArray* items) = 0;
    virtual void Run(IShellItemArray*) {}
    virtual EXPCMDFLAGS Flags() { return ECF_DEFAULT; }
};

class SubCommandEnum final : public RuntimeClass<RuntimeClassFlags<ClassicCom>, IEnumExplorerCommand> {
public:
    explicit SubCommandEnum(std::vector<ComPtr<IExplorerCommand>> cmds) : cmds_(std::move(cmds)) {}

    IFACEMETHODIMP Next(ULONG celt, IExplorerCommand** out, ULONG* fetched) override {
        ULONG n = 0;
        for (; n < celt && pos_ < cmds_.size(); ++n, ++pos_) cmds_[pos_].CopyTo(&out[n]);
        if (fetched) *fetched = n;
        return n == celt ? S_OK : S_FALSE;
    }
    IFACEMETHODIMP Skip(ULONG celt) override {
        pos_ = (std::min)(pos_ + celt, cmds_.size());
        return S_OK;
    }
    IFACEMETHODIMP Reset() override {
        pos_ = 0;
        return S_OK;
    }
    IFACEMETHODIMP Clone(IEnumExplorerCommand** e) override {
        *e = nullptr;
        return E_NOTIMPL;
    }

private:
    std::vector<ComPtr<IExplorerCommand>> cmds_;
    size_t pos_ = 0;
};

// --- Sub commands (shown under NaranMenuCommand) ---------------------------

class SelectLeftCommand final : public CommandBase {
protected:
    const wchar_t* Name() override { return L"SelectLeft"; }
    std::wstring Title(IShellItemArray* items) override {
        return GetSnapshot(items)->pending ? Text().selectLeftAgain : Text().selectLeft;
    }
    bool Visible(IShellItemArray* items) override { return GetSnapshot(items)->items.size() == 1; }
    void Run(IShellItemArray* items) override {
        const auto sel = GetItems(items);
        if (sel.size() != 1) return;
        WritePending(sel[0]);
        InvalidateSnapshot();
        LogLine(L"left selected: " + sel[0].path);
    }
};

class CompareWithLeftCommand final : public CommandBase {
protected:
    const wchar_t* Name() override { return L"CompareWithLeft"; }
    std::wstring Title(IShellItemArray* items) override {
        const auto snap = GetSnapshot(items);
        return snap->pending ? Fmt(Text().compareWithFmt, FileName(snap->pending->path).c_str())
                             : std::wstring(L"Naran");
    }
    bool Visible(IShellItemArray* items) override {
        const auto snap = GetSnapshot(items);
        const auto& pending = snap->pending;
        if (!pending) return false;
        const auto& sel = snap->items;
        return sel.size() == 1 && sel[0].isFolder == pending->isFolder &&
               _wcsicmp(sel[0].path.c_str(), pending->path.c_str()) != 0;
    }
    void Run(IShellItemArray* items) override {
        const auto pending = ReadPending();
        const auto sel = GetItems(items);
        if (!pending || sel.size() != 1) return;
        LaunchNaran(L"compare " + Quote(pending->path) + L" " + Quote(sel[0].path));
        ClearPending();
        InvalidateSnapshot();
    }
};

class ClearLeftCommand final : public CommandBase {
protected:
    const wchar_t* Name() override { return L"ClearLeft"; }
    std::wstring Title(IShellItemArray*) override { return Text().clearLeft; }
    bool Visible(IShellItemArray* items) override { return GetSnapshot(items)->pending.has_value(); }
    void Run(IShellItemArray*) override {
        ClearPending();
        InvalidateSnapshot();
    }
};

}  // namespace

// --- Top-level verbs (CLSIDs referenced by packaging/msix/AppxManifest.xml; NEVER change them) ---

class __declspec(uuid("AD28503F-69B6-4185-9FDD-2A6595DA27C0")) CompareTwoCommand final : public CommandBase {
protected:
    const wchar_t* Name() override { return L"CompareTwo"; }
    std::wstring Title(IShellItemArray*) override { return Text().compareTwo; }
    bool Visible(IShellItemArray* items) override {
        if (ItemCount(items) != 2) return false;
        const auto& sel = GetSnapshot(items)->items;
        return sel.size() == 2 && sel[0].isFolder == sel[1].isFolder;
    }
    void Run(IShellItemArray* items) override {
        const auto sel = GetItems(items);
        if (sel.size() != 2 || sel[0].isFolder != sel[1].isFolder) return;
        LaunchNaran(L"compare " + Quote(sel[0].path) + L" " + Quote(sel[1].path));
    }
};

class __declspec(uuid("10EBCFCB-3F0C-4804-9F70-9E62FEF8D52D")) NaranMenuCommand final : public CommandBase {
public:
    IFACEMETHODIMP EnumSubCommands(IEnumExplorerCommand** e) override try {
        *e = nullptr;
        std::vector<ComPtr<IExplorerCommand>> cmds;
        cmds.push_back(Make<CompareWithLeftCommand>());
        cmds.push_back(Make<SelectLeftCommand>());
        cmds.push_back(Make<ClearLeftCommand>());
        auto en = Make<SubCommandEnum>(std::move(cmds));
        return en ? en.CopyTo(e) : E_OUTOFMEMORY;
    } catch (...) {
        return E_FAIL;
    }

protected:
    const wchar_t* Name() override { return L"NaranMenu"; }
    std::wstring Title(IShellItemArray*) override { return Text().menu; }
    bool Visible(IShellItemArray* items) override { return GetSnapshot(items)->items.size() == 1; }
    EXPCMDFLAGS Flags() override { return ECF_HASSUBCOMMANDS; }
};

CoCreatableClass(CompareTwoCommand)
CoCreatableClass(NaranMenuCommand)

// CLSIDs for the classic menu (in-proc, registered under HKCU\Software\Classes\CLSID by
// naran-setup.ps1). They are NOT in the sparse package. Never change them.
//   {8FD5F688-9278-4FEB-93BC-952B72F6EC22} -> CompareTwoCommand
//   {F455B408-D37E-42EA-83B8-5287EFD266AD} -> NaranMenuCommand
const GUID kClassicCompare = {0x8FD5F688, 0x9278, 0x4FEB, {0x93, 0xBC, 0x95, 0x2B, 0x72, 0xF6, 0xEC, 0x22}};
const GUID kClassicMenu = {0xF455B408, 0xD37E, 0x42EA, {0x83, 0xB8, 0x52, 0x87, 0xEF, 0xD2, 0x66, 0xAD}};

STDAPI DllGetClassObject(REFCLSID rclsid, REFIID riid, LPVOID* ppv) {
    try {
        auto& module = Module<InProc>::GetModule();
        if (IsEqualCLSID(rclsid, kClassicCompare)) return module.GetClassObject(__uuidof(CompareTwoCommand), riid, ppv);
        if (IsEqualCLSID(rclsid, kClassicMenu)) return module.GetClassObject(__uuidof(NaranMenuCommand), riid, ppv);
        return module.GetClassObject(rclsid, riid, ppv);
    } catch (...) {
        return E_FAIL;
    }
}

STDAPI DllCanUnloadNow() {
    try {
        return Module<InProc>::GetModule().Terminate() ? S_OK : S_FALSE;
    } catch (...) {
        return S_FALSE;
    }
}

BOOL APIENTRY DllMain(HMODULE module, DWORD reason, LPVOID) {
    if (reason == DLL_PROCESS_ATTACH) DisableThreadLibraryCalls(module);
    return TRUE;
}
