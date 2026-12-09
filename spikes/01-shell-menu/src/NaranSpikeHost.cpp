// Stand-in for naran.exe: shows the arguments it received and whether it runs
// with package identity, and appends the same line to %TEMP%\naran-spike.log.

#include <windows.h>
#include <appmodel.h>
#include <shellapi.h>

#include <fstream>
#include <string>

#pragma comment(lib, "shell32.lib")
#pragma comment(lib, "user32.lib")

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR, int) {
    int argc = 0;
    LPWSTR* argv = CommandLineToArgvW(GetCommandLineW(), &argc);

    std::wstring args;
    for (int i = 1; i < argc; ++i) args += L"[" + std::to_wstring(i) + L"] " + argv[i] + L"\n";

    UINT32 len = 0;
    const LONG rc = GetCurrentPackageFullName(&len, nullptr);
    const bool hasIdentity = rc != APPMODEL_ERROR_NO_PACKAGE;

    wchar_t temp[MAX_PATH]{};
    GetTempPathW(MAX_PATH, temp);
    std::wofstream log(std::wstring(temp) + L"naran-spike.log", std::ios::app);
    if (log) {
        log << L"identity=" << (hasIdentity ? L"yes" : L"no") << L" args=";
        for (int i = 1; i < argc; ++i) log << L"<" << argv[i] << L">";
        log << L"\n";
    }

    std::wstring msg = L"Naran 검증용 실행 파일\n\n" + args +
                       L"\n패키지 ID: " + (hasIdentity ? L"있음" : L"없음");
    MessageBoxW(nullptr, msg.c_str(), L"Naran Spike", MB_OK | MB_ICONINFORMATION);

    LocalFree(argv);
    return 0;
}
