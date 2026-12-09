// Naran spike: Windows 11 modern context menu via IExplorerCommand + sparse package.
// Two top-level verbs are registered:
//   CompareTwoCommand  - visible when exactly 2 items of the same kind are selected
//   NaranMenuCommand   - visible when exactly 1 item is selected; has sub commands
// State ("pending left") is owned by this DLL only (HKCU\Software\Naran\Spike3). Spike 3: built per version (NARAN_VERSION) to test updates.

#ifndef NARAN_VERSION
#define NARAN_VERSION L"dev"
#endif

#include <windows.h>
#include <shobjidl_core.h>
#include <shlwapi.h>
#include <shellapi.h>
#include <wrl/module.h>
#include <wrl/implements.h>
#include <wrl/client.h>

#include <algorithm>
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

constexpr wchar_t kRegKey[] = L"Software\\Naran\\Spike3";
constexpr wchar_t kPendingPath[] = L"PendingLeft";
constexpr wchar_t kPendingIsFolder[] = L"PendingLeftIsFolder";
constexpr wchar_t kPendingTime[] = L"PendingLeftTime";
constexpr ULONGLONG kPendingTtl100ns = 24ULL * 60 * 60 * 10'000'000;  // 24h
constexpr DWORD kMaxItems = 3;

struct Item {
    std::wstring path;
    bool isFolder = false;
};

std::wstring ModuleDir() {
    wchar_t buf[MAX_PATH]{};
    GetModuleFileNameW(reinterpret_cast<HMODULE>(&__ImageBase), buf, MAX_PATH);
    PathRemoveFileSpecW(buf);
    return buf;
}

DWORD ItemCount(IShellItemArray* items) {
    DWORD count = 0;
    if (!items || FAILED(items->GetCount(&count))) return 0;
    return count;
}

// Reads at most kMaxItems items. Never touches file contents.
std::vector<Item> GetItems(IShellItemArray* items) {
    std::vector<Item> out;
    const DWORD count = ItemCount(items);
    if (count == 0 || count > kMaxItems) return out;
    for (DWORD i = 0; i < count; ++i) {
        ComPtr<IShellItem> item;
        if (FAILED(items->GetItemAt(i, &item))) return {};
        PWSTR path = nullptr;
        if (FAILED(item->GetDisplayName(SIGDN_FILESYSPATH, &path))) return {};
        SFGAOF attrs = 0;
        item->GetAttributes(SFGAO_FOLDER | SFGAO_STREAM, &attrs);
        out.push_back({path, (attrs & SFGAO_FOLDER) && !(attrs & SFGAO_STREAM)});
        CoTaskMemFree(path);
    }
    return out;
}

ULONGLONG NowFileTime() {
    FILETIME ft{};
    GetSystemTimeAsFileTime(&ft);
    return (static_cast<ULONGLONG>(ft.dwHighDateTime) << 32) | ft.dwLowDateTime;
}

std::optional<Item> ReadPending() {
    wchar_t path[32768]{};
    DWORD size = sizeof(path);
    if (RegGetValueW(HKEY_CURRENT_USER, kRegKey, kPendingPath, RRF_RT_REG_SZ, nullptr, path, &size) != ERROR_SUCCESS)
        return std::nullopt;
    DWORD isFolder = 0;
    size = sizeof(isFolder);
    RegGetValueW(HKEY_CURRENT_USER, kRegKey, kPendingIsFolder, RRF_RT_REG_DWORD, nullptr, &isFolder, &size);
    ULONGLONG time = 0;
    size = sizeof(time);
    RegGetValueW(HKEY_CURRENT_USER, kRegKey, kPendingTime, RRF_RT_REG_QWORD, nullptr, &time, &size);
    if (NowFileTime() - time > kPendingTtl100ns) return std::nullopt;
    return Item{path, isFolder != 0};
}

void WritePending(const Item& item) {
    HKEY key = nullptr;
    if (RegCreateKeyExW(HKEY_CURRENT_USER, kRegKey, 0, nullptr, 0, KEY_SET_VALUE, nullptr, &key, nullptr) != ERROR_SUCCESS)
        return;
    RegSetValueExW(key, kPendingPath, 0, REG_SZ, reinterpret_cast<const BYTE*>(item.path.c_str()),
                   static_cast<DWORD>((item.path.size() + 1) * sizeof(wchar_t)));
    const DWORD isFolder = item.isFolder ? 1 : 0;
    RegSetValueExW(key, kPendingIsFolder, 0, REG_DWORD, reinterpret_cast<const BYTE*>(&isFolder), sizeof(isFolder));
    const ULONGLONG now = NowFileTime();
    RegSetValueExW(key, kPendingTime, 0, REG_QWORD, reinterpret_cast<const BYTE*>(&now), sizeof(now));
    RegCloseKey(key);
}

void ClearPending() {
    RegDeleteTreeW(HKEY_CURRENT_USER, kRegKey);
}

// Quotes a path for a command line; doubles a trailing backslash (e.g. "C:\").
std::wstring Quote(const std::wstring& s) {
    std::wstring q = L"\"" + s;
    if (!s.empty() && s.back() == L'\\') q += L'\\';
    return q + L"\"";
}

void LaunchHost(const std::wstring& args) {
    const std::wstring exe = ModuleDir() + L"\\naran-spike3.exe";
    SHELLEXECUTEINFOW sei{sizeof(sei)};
    sei.fMask = SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI;
    sei.lpFile = exe.c_str();
    sei.lpParameters = args.c_str();
    sei.nShow = SW_SHOWNORMAL;
    ShellExecuteExW(&sei);  // failure is ignored on purpose: never disturb Explorer
}

std::wstring FileName(const std::wstring& path) {
    return PathFindFileNameW(path.c_str());
}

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
        const std::wstring res = ModuleDir() + L"\\naran-spike3.exe,0";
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

    IFACEMETHODIMP GetState(IShellItemArray* items, BOOL, EXPCMDSTATE* state) override try {
        *state = Visible(items) ? ECS_ENABLED : ECS_HIDDEN;
        return S_OK;
    } catch (...) {
        *state = ECS_HIDDEN;
        return S_OK;
    }

    IFACEMETHODIMP Invoke(IShellItemArray* items, IBindCtx*) override try {
        Run(items);
        return S_OK;
    } catch (...) {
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
    std::wstring Title(IShellItemArray*) override {
        return ReadPending() ? L"왼쪽으로 다시 선택" : L"왼쪽으로 선택";
    }
    bool Visible(IShellItemArray* items) override { return ItemCount(items) == 1; }
    void Run(IShellItemArray* items) override {
        const auto sel = GetItems(items);
        if (sel.size() == 1) WritePending(sel[0]);
    }
};

class CompareWithLeftCommand final : public CommandBase {
protected:
    std::wstring Title(IShellItemArray*) override {
        const auto pending = ReadPending();
        return pending ? L"'" + FileName(pending->path) + L"'와 비교" : L"비교";
    }
    bool Visible(IShellItemArray* items) override {
        const auto pending = ReadPending();
        if (!pending) return false;
        const auto sel = GetItems(items);
        return sel.size() == 1 && sel[0].isFolder == pending->isFolder &&
               _wcsicmp(sel[0].path.c_str(), pending->path.c_str()) != 0;
    }
    void Run(IShellItemArray* items) override {
        const auto pending = ReadPending();
        const auto sel = GetItems(items);
        if (!pending || sel.size() != 1) return;
        LaunchHost(L"compare " + Quote(pending->path) + L" " + Quote(sel[0].path));
        ClearPending();
    }
};

class ClearLeftCommand final : public CommandBase {
protected:
    std::wstring Title(IShellItemArray*) override { return L"선택 지우기"; }
    bool Visible(IShellItemArray*) override { return ReadPending().has_value(); }
    void Run(IShellItemArray*) override { ClearPending(); }
};

}  // namespace

// --- Top-level verbs (CLSIDs referenced by AppxManifest.xml) ---------------

class __declspec(uuid("3DF3DA28-10B1-4DDB-AED3-EEF8015D5978")) CompareTwoCommand final : public CommandBase {
protected:
    std::wstring Title(IShellItemArray*) override { return L"Naran 3으로 비교 (v" NARAN_VERSION L")"; }
    bool Visible(IShellItemArray* items) override {
        if (ItemCount(items) != 2) return false;
        const auto sel = GetItems(items);
        return sel.size() == 2 && sel[0].isFolder == sel[1].isFolder;
    }
    void Run(IShellItemArray* items) override {
        const auto sel = GetItems(items);
        if (sel.size() != 2) return;
        LaunchHost(L"compare " + Quote(sel[0].path) + L" " + Quote(sel[1].path));
    }
};

class __declspec(uuid("DACE519B-E850-491B-B893-952ED4A85A05")) NaranMenuCommand final : public CommandBase {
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
    std::wstring Title(IShellItemArray*) override { return L"Naran 3 (v" NARAN_VERSION L")"; }
    bool Visible(IShellItemArray* items) override { return ItemCount(items) == 1; }
    EXPCMDFLAGS Flags() override { return ECF_HASSUBCOMMANDS; }
};

CoCreatableClass(CompareTwoCommand)
CoCreatableClass(NaranMenuCommand)

STDAPI DllGetClassObject(REFCLSID rclsid, REFIID riid, LPVOID* ppv) {
    return Module<InProc>::GetModule().GetClassObject(rclsid, riid, ppv);
}

STDAPI DllCanUnloadNow() {
    return Module<InProc>::GetModule().Terminate() ? S_OK : S_FALSE;
}

BOOL APIENTRY DllMain(HMODULE module, DWORD reason, LPVOID) {
    if (reason == DLL_PROCESS_ATTACH) DisableThreadLibraryCalls(module);
    return TRUE;
}
