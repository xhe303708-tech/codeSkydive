// Desktop .lnk launcher keeping physical double-click honest when user windows cover the Shell's
// chosen icon slot: locates ONLY our own .lnk item index by ListView item text (read-only
// LVM_GETITEMTEXTW), moves ONLY that item (LVM_SETITEMPOSITION32) to a verified uncovered desktop
// point, reads back its exact screen coords, and performs real physical SendInput double-click.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { psSync, createLnk, removeLnk, cleanupBrowser, snapshotEdgeWindows, findProgman,
  findEdgeWindowByMarker, toImagePoint, nearestMark, parentChain } from "./gui-launch.mjs";

const EDGE_EXE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const LV_CS = `using System;using System.Runtime.InteropServices;using System.Text;public class LV3{
 [StructLayout(LayoutKind.Sequential)]public struct LVITEM{public uint mask;public int iItem;public int iSubItem;public uint state;public uint stateMask;public IntPtr pszText;public int cchTextMax;public int iImage;}
 [StructLayout(LayoutKind.Sequential)]public struct POINT{public int X;public int Y;}
 [DllImport("user32.dll")]public static extern bool EnumWindows(EnumProc cb,IntPtr l);public delegate bool EnumProc(IntPtr h,IntPtr l);
 [DllImport("user32.dll")]public static extern IntPtr FindWindowEx(IntPtr p,IntPtr a,string c,string t);
 [DllImport("user32.dll")]public static extern IntPtr SendMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
 [DllImport("user32.dll")]public static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")]public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 [DllImport("user32.dll")]public static extern bool ClientToScreen(IntPtr h,ref POINT p);
 [DllImport("user32.dll")]public static extern int GetClassName(IntPtr h,StringBuilder s,int n);
 [DllImport("user32.dll")]public static extern IntPtr WindowFromPoint(POINT p);
 [DllImport("user32.dll")]public static extern IntPtr GetAncestor(IntPtr h,uint f);
 [DllImport("kernel32.dll")]public static extern IntPtr OpenProcess(uint a,bool b,uint p);
 [DllImport("kernel32.dll")]public static extern IntPtr VirtualAllocEx(IntPtr h,IntPtr a,uint sz,uint t,uint pr);
 [DllImport("kernel32.dll")]public static extern bool ReadProcessMemory(IntPtr h,IntPtr a,byte[] b,int sz,out int rd);
 [DllImport("kernel32.dll")]public static extern bool WriteProcessMemory(IntPtr h,IntPtr a,byte[] b,int sz,out int wr);
 [DllImport("kernel32.dll")]public static extern bool VirtualFreeEx(IntPtr h,IntPtr a,uint sz,uint t);
 [DllImport("kernel32.dll")]public static extern bool CloseHandle(IntPtr h);
 public static IntPtr FindLV(){IntPtr found=IntPtr.Zero;EnumWindows((h,l)=>{string c=Cls(h);if(c!="Progman"&&c!="WorkerW")return true;IntPtr d=FindWindowEx(h,IntPtr.Zero,"SHELLDLL_DefView",null);IntPtr lv=d==IntPtr.Zero?IntPtr.Zero:FindWindowEx(d,IntPtr.Zero,"SysListView32",null);if(lv!=IntPtr.Zero&&IsWindowVisible(lv)){found=lv;return false;}return true;},IntPtr.Zero);return found;}
 public static string Cls(IntPtr h){var s=new StringBuilder(64);s.Length=0;GetClassName(h,s,64);return s.ToString();}
 public static string RootClassAt(int x,int y){POINT p=new POINT{X=x,Y=y};IntPtr h=WindowFromPoint(p);if(h==IntPtr.Zero)return"";return Cls(GetAncestor(h,2));}
 static string ItemText(IntPtr ph,IntPtr lv,IntPtr mem,int i){int wr,rd;byte[] z=new byte[1024];WriteProcessMemory(ph,(IntPtr)(mem.ToInt64()+256),z,1024,out wr);
  LVITEM it=new LVITEM{mask=1,iItem=i,iSubItem=0,pszText=(IntPtr)(mem.ToInt64()+256),cchTextMax=500};int sz=Marshal.SizeOf(typeof(LVITEM));IntPtr loc=Marshal.AllocHGlobal(sz);Marshal.StructureToPtr(it,loc,false);byte[] b=new byte[sz];Marshal.Copy(loc,b,0,sz);Marshal.FreeHGlobal(loc);WriteProcessMemory(ph,mem,b,sz,out wr);
  SendMessage(lv,0x1073,(IntPtr)i,mem);ReadProcessMemory(ph,(IntPtr)(mem.ToInt64()+256),z,1024,out rd);string s=Encoding.Unicode.GetString(z);int nul=s.IndexOf((char)0);return nul>=0?s.Substring(0,nul):s;}
 public static string FindAndMove(string label,int lx,int ly){IntPtr lv=FindLV();if(lv==IntPtr.Zero)return"ERR:noLV";uint pid;GetWindowThreadProcessId(lv,out pid);int cnt=(int)SendMessage(lv,0x1004,IntPtr.Zero,IntPtr.Zero);
  IntPtr ph=OpenProcess(0x38,false,pid);if(ph==IntPtr.Zero)return"ERR:open";IntPtr mem=VirtualAllocEx(ph,IntPtr.Zero,4096,0x3000,0x04);
  for(int i=0;i<cnt;i++){string t=ItemText(ph,lv,mem,i).Replace(".lnk","").Trim();if(t.ToLowerInvariant()==label.ToLowerInvariant()){
    if(lx>=0)SendMessage(lv,0x1031,(IntPtr)i,(IntPtr)((ly<<16)|(lx&0xFFFF)));System.Threading.Thread.Sleep(180);
    byte[] pb=new byte[8];int rd;SendMessage(lv,0x1010,(IntPtr)i,mem);ReadProcessMemory(ph,mem,pb,8,out rd);
    POINT pt=new POINT{X=BitConverter.ToInt32(pb,0),Y=BitConverter.ToInt32(pb,4)};ClientToScreen(lv,ref pt);
    VirtualFreeEx(ph,mem,0,0x8000);CloseHandle(ph);return pt.X.ToString() + "," + pt.Y.ToString();}}
  VirtualFreeEx(ph,mem,0,0x8000);CloseHandle(ph);return"ERR:notfound";}}`;

function lvFindAndMove(label, lx, ly) {
  const r = psSync(`Add-Type -TypeDefinition '${LV_CS}'; [LV3]::FindAndMove('${label.replace(/'/g, "''")}', ${lx}, ${ly})`);
  return r.stdout.trim();
}
async function findVisibleSpot() {
  for (const y of [880, 780, 660, 540, 420, 300]) {
    for (const x of [1560, 1680, 1780, 180, 1350]) {
      const code = LV_CS;
      const js = `Add-Type -TypeDefinition '${code}'; [LV3]::RootClassAt(${x}, ${y})`;
      const rc = psSync(js).stdout.trim();
      if (rc === "Progman" || rc === "WorkerW") return [x, y];
    }
  }
  return null;
}

export async function launchVisibleBrowserByLnk(client, guard, { marker, label, edgeExe = EDGE_EXE, extraArgs = "", workdir = os.tmpdir() }) {
  const tmpDir = path.join(os.tmpdir(), marker);
  fs.mkdirSync(tmpDir, { recursive: true });
  const exclude = snapshotEdgeWindows();
  const lnkPath = path.join(os.homedir(), "Desktop", `${label}.lnk`);
  const args = `--user-data-dir="${tmpDir}" --no-first-run --no-default-browser-check --start-maximized ${extraArgs}`;
  createLnk(lnkPath, edgeExe, args, workdir);
  try {
    const progman = findProgman();
    if (!progman) throw new Error("desktop Progman shell window not found");
    const shell = { app: "explorer.exe", pid: progman.pid, window: progman.hwnd };
    let sx = -1, sy = -1;
    for (let attempt = 0; attempt < 8; attempt++) {
      await sleep(400);
      const posStr = lvFindAndMove(label, attempt === 0 ? -1 : 100 + attempt * 120, 860 + (attempt % 2) * 20);
      const [ix, iy] = posStr.split(",").map(Number);
      if (!Number.isFinite(ix) || ix < 0) continue;
      await sleep(250);
      for (const [tx, ty] of [[ix + 34, iy + 24], [ix + 36, iy + 52], [ix + 20, iy + 20], [ix + 52, iy + 36]]) {
        const rc = psSync(`Add-Type -TypeDefinition '${LV_CS}'; [LV3]::RootClassAt(${tx}, ${ty})`).stdout.trim();
        if (rc === "Progman" || rc === "WorkerW") { sx = tx; sy = ty; break; }
      }
      if (sx > 0) break;
    }
    if (!(sx > 0 && sy > 0)) throw new Error("could not place own .lnk icon at an uncovered desktop point");
    const fr = await client.call("frame", { ...shell, max_width: 0, ocr: false, annotate: { som: true, rulers: false, max_marks: 120 } }, { timeoutMs: 8000 });
    const [imgX, imgY] = toImagePoint(fr, sx, sy);
    const mark = nearestMark(fr.marks, imgX, imgY);
    let dblClick = null, appeared = null;
    for (let attempt = 0; attempt < 2 && !appeared; attempt++) {
      guard.beginAction();
      try {
        dblClick = await client.call("click", { ...shell, target: [imgX, imgY], route: "physical",
          count: 2, verify: false, size: { width: fr.width, height: fr.height } }, { timeoutMs: 8000 });
      } finally { guard.endAction(); }
      for (let i = 0; i < 50 && !appeared; i++) {
        await sleep(200);
        appeared = findEdgeWindowByMarker(marker, exclude);
      }
      if (appeared) {
        const ctx = { app: "msedge", pid: appeared.pid, window: appeared.window, lnkPath, tmpDir, marker,
          launchVia: dblClick?.via ?? null, doubleClickAttempts: attempt + 1, iconMarkId: mark?.id ?? null,
          iconImageTarget: [imgX, imgY], iconScreenTarget: [sx, sy], iconSpotRepositioned: true };
        const chain = parentChain(appeared.pid);
        ctx.parentChain = chain.chain; ctx.parentExplorerOk = chain.explorerInChain;
        ctx.firstBrowserParentName = chain.firstBrowserParentName;
        return ctx;
      }
    }
    throw new Error("isolated Edge window did not appear after 2 physical double-clicks");
  } catch (e) {
    removeLnk(lnkPath);
    try { cleanupBrowser(marker); } catch { /* ignore */ }
    throw e;
  }
}
