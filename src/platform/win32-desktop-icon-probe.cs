using System;
using System.Runtime.InteropServices;
using System.Text;

/// <summary>
/// Reads one desktop icon's screen position from Explorer's SysListView32. The C# source is compiled by
/// PowerShell on demand (src/platform/win32-desktop-icon.js), so it needs no build-time reference.
/// </summary>
public static class DeskIconProbe
{
    const uint LVM_GETITEMCOUNT = 0x1004;
    const uint LVM_GETITEMRECT = 0x100E;
    const uint LVM_GETITEMPOSITION = 0x1010;
    const uint LVM_GETITEMTEXTW = 0x1073;
    const int LVIR_ICON = 1;
    const uint PROCESS_VM_OPERATION = 0x0008;
    const uint PROCESS_VM_READ = 0x0010;
    const uint PROCESS_VM_WRITE = 0x0020;
    const uint MEM_COMMIT = 0x1000;
    const uint MEM_RESERVE = 0x2000;
    const uint MEM_RELEASE = 0x8000;
    const uint PAGE_READWRITE = 0x04;

    [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct LVITEMW
    {
        public uint mask;
        public int iItem, iSubItem;
        public uint state, stateMask;
        public IntPtr pszText;
        public int cchTextMax, iImage;
        public IntPtr lParam;
        public int iIndent, iGroupId;
        public uint cColumns;
        public IntPtr puColumns, piColFmt;
        public int iGroup;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string title);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr hwnd, uint msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr hwnd, ref POINT point);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] static extern IntPtr VirtualAllocEx(IntPtr process, IntPtr address, UIntPtr size, uint type, uint protect);
    [DllImport("kernel32.dll")] static extern bool VirtualFreeEx(IntPtr process, IntPtr address, UIntPtr size, uint type);
    [DllImport("kernel32.dll")] static extern bool WriteProcessMemory(IntPtr process, IntPtr address, byte[] bytes, UIntPtr size, out UIntPtr written);
    [DllImport("kernel32.dll")] static extern bool ReadProcessMemory(IntPtr process, IntPtr address, byte[] bytes, UIntPtr size, out UIntPtr read);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

    static byte[] Bytes<T>(T value)
    {
        int size = Marshal.SizeOf(typeof(T));
        IntPtr buffer = Marshal.AllocHGlobal(size);
        try
        {
            Marshal.StructureToPtr(value, buffer, false);
            var bytes = new byte[size];
            Marshal.Copy(buffer, bytes, 0, size);
            return bytes;
        }
        finally { Marshal.FreeHGlobal(buffer); }
    }

    static T From<T>(byte[] bytes)
    {
        IntPtr buffer = Marshal.AllocHGlobal(bytes.Length);
        try
        {
            Marshal.Copy(bytes, 0, buffer, bytes.Length);
            return (T)Marshal.PtrToStructure(buffer, typeof(T));
        }
        finally { Marshal.FreeHGlobal(buffer); }
    }

    /// <summary>The icon label, screen centre and desktop window, or an empty string when it is not on the desktop.</summary>
    public static string Find(string target)
    {
        target = (target ?? "").Trim();
        if (target.Length == 0) return "";
        SetProcessDPIAware();
        IntPtr progman = FindWindow("Progman", null);
        IntPtr defView = FindWindowEx(progman, IntPtr.Zero, "SHELLDLL_DefView", null);
        if (defView == IntPtr.Zero)
        {
            IntPtr worker = IntPtr.Zero;
            while ((worker = FindWindowEx(IntPtr.Zero, worker, "WorkerW", null)) != IntPtr.Zero)
            {
                defView = FindWindowEx(worker, IntPtr.Zero, "SHELLDLL_DefView", null);
                if (defView != IntPtr.Zero) break;
            }
        }
        IntPtr list = FindWindowEx(defView, IntPtr.Zero, "SysListView32", "FolderView");
        if (list == IntPtr.Zero) list = FindWindowEx(defView, IntPtr.Zero, "SysListView32", null);
        if (list == IntPtr.Zero) return "";

        int count = (int)SendMessage(list, LVM_GETITEMCOUNT, IntPtr.Zero, IntPtr.Zero);
        if (count <= 0) return "";
        uint pid;
        GetWindowThreadProcessId(list, out pid);
        IntPtr process = OpenProcess(PROCESS_VM_OPERATION | PROCESS_VM_READ | PROCESS_VM_WRITE, false, pid);
        if (process == IntPtr.Zero) return "";
        int itemSize = Marshal.SizeOf(typeof(LVITEMW));
        int textOffset = itemSize;
        int rectOffset = textOffset + 520;
        int pointOffset = rectOffset + 16;
        IntPtr memory = VirtualAllocEx(process, IntPtr.Zero, (UIntPtr)(pointOffset + 16),
            MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
        if (memory == IntPtr.Zero) { CloseHandle(process); return ""; }
        try
        {
            UIntPtr written, read;
            for (int i = 0; i < count; i++)
            {
                var item = new LVITEMW { mask = 1, iItem = i, iSubItem = 0, pszText = IntPtr.Add(memory, textOffset), cchTextMax = 260 };
                byte[] itemBytes = Bytes(item);
                WriteProcessMemory(process, memory, itemBytes, (UIntPtr)itemBytes.Length, out written);
                SendMessage(list, LVM_GETITEMTEXTW, (IntPtr)i, memory);
                var textBytes = new byte[520];
                ReadProcessMemory(process, IntPtr.Add(memory, textOffset), textBytes, (UIntPtr)textBytes.Length, out read);
                string name = Encoding.Unicode.GetString(textBytes);
                int zero = name.IndexOf('\0');
                if (zero >= 0) name = name.Substring(0, zero);
                if (!string.Equals(name.Trim(), target, StringComparison.OrdinalIgnoreCase)) continue;

                int x, y;
                var rect = new RECT { Left = LVIR_ICON };
                byte[] rectBytes = Bytes(rect);
                WriteProcessMemory(process, IntPtr.Add(memory, rectOffset), rectBytes, (UIntPtr)rectBytes.Length, out written);
                SendMessage(list, LVM_GETITEMRECT, (IntPtr)i, IntPtr.Add(memory, rectOffset));
                ReadProcessMemory(process, IntPtr.Add(memory, rectOffset), rectBytes, (UIntPtr)rectBytes.Length, out read);
                rect = From<RECT>(rectBytes);
                if (rect.Right > rect.Left && rect.Bottom > rect.Top)
                {
                    var topLeft = new POINT { X = rect.Left, Y = rect.Top };
                    var bottomRight = new POINT { X = rect.Right, Y = rect.Bottom };
                    ClientToScreen(list, ref topLeft);
                    ClientToScreen(list, ref bottomRight);
                    x = (topLeft.X + bottomRight.X) / 2;
                    y = (topLeft.Y + bottomRight.Y) / 2;
                }
                else
                {
                    var point = new POINT();
                    byte[] pointBytes = Bytes(point);
                    WriteProcessMemory(process, IntPtr.Add(memory, pointOffset), pointBytes, (UIntPtr)pointBytes.Length, out written);
                    SendMessage(list, LVM_GETITEMPOSITION, (IntPtr)i, IntPtr.Add(memory, pointOffset));
                    ReadProcessMemory(process, IntPtr.Add(memory, pointOffset), pointBytes, (UIntPtr)pointBytes.Length, out read);
                    point = From<POINT>(pointBytes);
                    ClientToScreen(list, ref point);
                    x = point.X + 24;
                    y = point.Y + 24;
                }
                RECT frame;
                GetWindowRect(progman, out frame);
                return string.Join("\t", name, x.ToString(), y.ToString(), progman.ToInt64().ToString(),
                    frame.Left.ToString(), frame.Top.ToString(), (frame.Right - frame.Left).ToString(), (frame.Bottom - frame.Top).ToString());
            }
        }
        finally
        {
            VirtualFreeEx(process, memory, UIntPtr.Zero, MEM_RELEASE);
            CloseHandle(process);
        }
        return "";
    }
}
