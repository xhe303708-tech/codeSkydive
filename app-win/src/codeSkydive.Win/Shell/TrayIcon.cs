using System.Runtime.InteropServices;

namespace codeSkydive.Win.Shell;

/// <summary>
/// Native Win32 system tray icon (Shell_NotifyIconW). A left click asks for the command bar; a right
/// click asks the shell to open its custom WinUI tray menu. The menu is deliberately not a Win32
/// HMENU: the shell draws a modern card that follows the app theme and localization.
/// </summary>
public sealed class TrayIcon : IDisposable
{
    private const uint WmApp = 0x8000;
    private const uint WmTrayIcon = WmApp + 1;
    private const uint WmLButtonUp = 0x0202;
    private const uint WmRButtonUp = 0x0205;
    private const uint WmContextMenu = 0x007B;

    private const uint NifMessage = 0x00000001;
    private const uint NifIcon = 0x00000002;
    private const uint NifTip = 0x00000004;
    private const uint NimAdd = 0x00000000;
    private const uint NimModify = 0x00000001;
    private const uint NimDelete = 0x00000002;

    private readonly WndProcDelegate _wndProc;
    private readonly uint _taskbarCreatedMsg;
    private nint _hwnd;
    private nint _hIcon;
    private bool _added;
    private bool _disposed;

    /// <summary>A left click on the icon, with the icon's centre in screen pixels.</summary>
    public event Action<(int X, int Y)?>? IconClicked;
    /// <summary>A right click on the icon, with its centre in screen pixels: open the custom tray menu.</summary>
    public event Action<(int X, int Y)?>? MenuRequested;

    public TrayIcon()
    {
        _wndProc = WindowProc;
        _taskbarCreatedMsg = RegisterWindowMessage("TaskbarCreated");
        CreateMessageWindow();
        LoadIcon();
        AddIcon();
    }

    public void UpdateTooltip(string tip)
    {
        if (_disposed || !_added || _hwnd == 0) return;
        var data = MakeNotifyData(tip);
        Shell_NotifyIcon(NimModify, ref data);
    }

    private void CreateMessageWindow()
    {
        var className = "codeSkydiveTrayHost_" + Environment.ProcessId;
        var wc = new WNDCLASSEX
        {
            cbSize = (uint)Marshal.SizeOf<WNDCLASSEX>(),
            lpfnWndProc = Marshal.GetFunctionPointerForDelegate(_wndProc),
            hInstance = GetModuleHandle(null),
            lpszClassName = className
        };
        RegisterClassEx(ref wc);
        _hwnd = CreateWindowEx(0, className, "codeSkydiveTray", 0, 0, 0, 0, 0, 0, 0, wc.hInstance, 0);
    }

    private void LoadIcon()
    {
        var icoPath = Path.Combine(AppContext.BaseDirectory, "Assets", "codeSkydive.ico");
        if (File.Exists(icoPath))
            _hIcon = LoadImage(0, icoPath, 1 /* IMAGE_ICON */, 32, 32, 0x0010 /* LR_LOADFROMFILE */);
        if (_hIcon == 0)
            _hIcon = LoadIconNative(0, 32512 /* IDI_APPLICATION */);
    }

    private void AddIcon()
    {
        if (_hwnd == 0) return;
        var data = MakeNotifyData(Loc.T("AppTitle"));
        _added = Shell_NotifyIcon(NimAdd, ref data);
    }

    private NOTIFYICONDATA MakeNotifyData(string tip) => new()
    {
        cbSize = (uint)Marshal.SizeOf<NOTIFYICONDATA>(),
        hWnd = _hwnd,
        uID = 1,
        uFlags = NifMessage | NifIcon | NifTip,
        uCallbackMessage = WmTrayIcon,
        hIcon = _hIcon,
        szTip = tip.Length > 127 ? tip[..127] : tip
    };

    private nint WindowProc(nint hwnd, uint msg, nint wParam, nint lParam)
    {
        if (msg == _taskbarCreatedMsg && _taskbarCreatedMsg != 0)
        {
            AddIcon();
            return 0;
        }
        if (msg == WmTrayIcon)
        {
            var evt = (uint)(lParam.ToInt64() & 0xFFFF);
            if (evt == WmLButtonUp)
                IconClicked?.Invoke(TrayAnchor.Centre(_hwnd, 1));
            else if (evt == WmRButtonUp || evt == WmContextMenu)
                MenuRequested?.Invoke(TrayAnchor.Centre(_hwnd, 1));
            return 0;
        }
        return DefWindowProc(hwnd, msg, wParam, lParam);
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        if (_added && _hwnd != 0)
        {
            var data = MakeNotifyData("");
            Shell_NotifyIcon(NimDelete, ref data);
            _added = false;
        }
        if (_hwnd != 0) { DestroyWindow(_hwnd); _hwnd = 0; }
        if (_hIcon != 0) { DestroyIcon(_hIcon); _hIcon = 0; }
    }

    private delegate nint WndProcDelegate(nint hwnd, uint msg, nint wParam, nint lParam);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WNDCLASSEX
    {
        public uint cbSize, style;
        public nint lpfnWndProc;
        public int cbClsExtra, cbWndExtra;
        public nint hInstance, hIcon, hCursor, hbrBackground;
        public string? lpszMenuName, lpszClassName;
        public nint hIconSm;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct NOTIFYICONDATA
    {
        public uint cbSize;
        public nint hWnd;
        public uint uID, uFlags, uCallbackMessage;
        public nint hIcon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string szTip;
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] private static extern bool Shell_NotifyIcon(uint dwMessage, ref NOTIFYICONDATA lpData);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern ushort RegisterClassEx(ref WNDCLASSEX lpwcx);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern uint RegisterWindowMessage(string lpString);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern nint CreateWindowEx(uint exStyle, string cls, string title, uint style, int x, int y, int w, int h, nint parent, nint menu, nint inst, nint param);
    [DllImport("user32.dll")] private static extern bool DestroyWindow(nint hwnd);
    [DllImport("user32.dll")] private static extern nint DefWindowProc(nint hwnd, uint msg, nint wParam, nint lParam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern nint LoadImage(nint hInst, string name, uint type, int cx, int cy, uint fuLoad);
    [DllImport("user32.dll", EntryPoint = "LoadIconW")] private static extern nint LoadIconNative(nint hInst, nint name);
    [DllImport("user32.dll")] private static extern bool DestroyIcon(nint hIcon);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern nint GetModuleHandle(string? lpModuleName);
}
