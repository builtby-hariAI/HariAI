// Built by Hari - MIT License
'use strict';
// electron-builder afterPack hook: put the HariAI icon into HariAI.exe, so Explorer, the Start menu, the desktop shortcut and a pinned
// taskbar button show it. electron-builder's own step for this (rcedit) is switched off on this PC (signAndEditExecutable: false, see
// electron-builder.yml), so this does the one thing we need with Windows' own resource API, called from Windows PowerShell 5.1
// (in-box, no download, no extra package). Windows builds only; any failure is reported and the build goes on with the old icon.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CS = String.raw`
using System; using System.IO; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class HariIcon {
  [DllImport("kernel32", SetLastError=true, CharSet=CharSet.Unicode)] static extern IntPtr BeginUpdateResource(string file, bool deleteExisting);
  [DllImport("kernel32", SetLastError=true)] static extern bool UpdateResource(IntPtr h, IntPtr type, IntPtr name, ushort lang, byte[] data, uint size);
  [DllImport("kernel32", SetLastError=true)] static extern bool EndUpdateResource(IntPtr h, bool discard);
  [DllImport("kernel32", SetLastError=true, CharSet=CharSet.Unicode)] static extern IntPtr LoadLibraryEx(string file, IntPtr z, uint flags);
  [DllImport("kernel32")] static extern bool FreeLibrary(IntPtr h);
  delegate bool NameProc(IntPtr h, IntPtr type, IntPtr name, IntPtr p);
  delegate bool LangProc(IntPtr h, IntPtr type, IntPtr name, ushort lang, IntPtr p);
  [DllImport("kernel32", SetLastError=true)] static extern bool EnumResourceNames(IntPtr h, IntPtr type, NameProc cb, IntPtr p);
  [DllImport("kernel32", SetLastError=true)] static extern bool EnumResourceLanguages(IntPtr h, IntPtr type, IntPtr name, LangProc cb, IntPtr p);
  static readonly IntPtr RT_ICON = (IntPtr)3, RT_GROUP_ICON = (IntPtr)14;
  static bool IsInt(IntPtr p) { return ((ulong)p.ToInt64() >> 16) == 0; }

  public static int Apply(string exe, string ico) {
    byte[] f = File.ReadAllBytes(ico);
    int n = BitConverter.ToUInt16(f, 4);
    // what is there now: every icon group and icon (integer ids only, which is what Electron ships)
    var old = new List<KeyValuePair<IntPtr, KeyValuePair<IntPtr, ushort>>>();
    IntPtr lib = LoadLibraryEx(exe, IntPtr.Zero, 0x22);   // as data + image resource, nothing is run
    if (lib == IntPtr.Zero) throw new Exception("cannot open " + exe);
    foreach (IntPtr type in new[] { RT_GROUP_ICON, RT_ICON }) {
      IntPtr ty = type;
      EnumResourceNames(lib, ty, (h, t, name, p) => {
        if (IsInt(name)) EnumResourceLanguages(h, ty, name, (h2, t2, n2, lang, p2) => { old.Add(new KeyValuePair<IntPtr, KeyValuePair<IntPtr, ushort>>(ty, new KeyValuePair<IntPtr, ushort>(n2, lang))); return true; }, IntPtr.Zero);
        return true; }, IntPtr.Zero);
    }
    FreeLibrary(lib);
    IntPtr u = BeginUpdateResource(exe, false);
    if (u == IntPtr.Zero) throw new Exception("BeginUpdateResource failed " + Marshal.GetLastWin32Error());
    foreach (var o in old) UpdateResource(u, o.Key, o.Value.Key, o.Value.Value, null, 0);
    // the group: same as the .ico directory, but each entry ends in a 2-byte icon id instead of a 4-byte file offset
    var grp = new MemoryStream(); grp.Write(f, 0, 6);
    for (int i = 0; i < n; i++) {
      int e = 6 + 16 * i; int size = BitConverter.ToInt32(f, e + 8); int off = BitConverter.ToInt32(f, e + 12);
      byte[] img = new byte[size]; Array.Copy(f, off, img, 0, size);
      if (!UpdateResource(u, RT_ICON, (IntPtr)(i + 1), 1033, img, (uint)size)) throw new Exception("icon " + i + " failed " + Marshal.GetLastWin32Error());
      grp.Write(f, e, 12); grp.Write(BitConverter.GetBytes((ushort)(i + 1)), 0, 2);
    }
    byte[] g = grp.ToArray();
    if (!UpdateResource(u, RT_GROUP_ICON, (IntPtr)1, 1033, g, (uint)g.Length)) throw new Exception("group failed " + Marshal.GetLastWin32Error());
    if (!EndUpdateResource(u, false)) throw new Exception("EndUpdateResource failed " + Marshal.GetLastWin32Error());
    return n;
  }
}`;

/** Replace the icon inside a Windows .exe with the images of an .ico file. Returns {ok, count?, error?}. */
function setExeIcon(exe, ico) {
  if (process.platform !== 'win32') return { ok: false, error: 'Windows only' };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hariai-icon-'));
  const ps1 = path.join(dir, 'set-icon.ps1');
  fs.writeFileSync(ps1, `param([string]$Exe, [string]$Ico)\n$ErrorActionPreference = 'Stop'\nAdd-Type -TypeDefinition @'\n${CS}\n'@\n[HariIcon]::Apply($Exe, $Ico)\n`);
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps1, '-Exe', exe, '-Ico', ico], { windowsHide: true, encoding: 'utf8' });
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp folder */ }
  if (r.status !== 0) return { ok: false, error: String(r.stderr || r.stdout || r.error || 'failed').trim().slice(0, 400) };
  return { ok: true, count: Number(String(r.stdout).trim()) || 0 };
}

/** electron-builder calls this after the app folder is put together and before the installer is made. */
async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const exe = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`);
  const ico = path.join(__dirname, '..', 'assets', 'icon.ico');
  const r = setExeIcon(exe, ico);
  console.log(r.ok ? `  • app icon set in ${path.basename(exe)} (${r.count} sizes)` : `  • app icon NOT set in ${path.basename(exe)}: ${r.error}`);
}

module.exports = afterPack;
module.exports.default = afterPack;
module.exports.setExeIcon = setExeIcon;
