# What was running and holding the installation when an installer did not finish. Dot-sourced by
# clean-install.ps1. It only reads: processes, window texts and file handles.
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class OpenGTMDiagnostics {
  delegate bool Callback(IntPtr window, IntPtr state);
  [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback, IntPtr state);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr window, Callback callback, IntPtr state);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr size, StringBuilder text, uint flags, uint timeout, out IntPtr result);

  static string Text(IntPtr window) {
    var text = new StringBuilder(1024);
    IntPtr result;
    SendMessageTimeout(window, 0x000D, (IntPtr)text.Capacity, text, 2, 1000, out result);
    return text.ToString();
  }

  static string Class(IntPtr window) {
    var text = new StringBuilder(256);
    GetClassName(window, text, text.Capacity);
    return text.ToString();
  }

  // Every top-level window of the given processes that carries text, with the texts of its controls.
  public static string[] Windows(int[] processes) {
    var wanted = new HashSet<int>(processes);
    var lines = new List<string>();
    EnumWindows((window, state) => {
      uint process;
      GetWindowThreadProcessId(window, out process);
      if (!wanted.Contains((int)process)) return true;
      var parts = new List<string>();
      EnumChildWindows(window, (child, inner) => {
        var text = Text(child);
        if (text.Length > 0) parts.Add(Class(child) + "=" + text);
        return true;
      }, IntPtr.Zero);
      var title = Text(window);
      if (title.Length > 0 || parts.Count > 0)
        lines.Add("pid " + process + " visible=" + IsWindowVisible(window) + " " + Class(window) + " '" + title + "' " + string.Join(" | ", parts));
      return true;
    }, IntPtr.Zero);
    return lines.ToArray();
  }

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateFile(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

  // 0 when the file can be opened for renaming while sharing everything, otherwise the Windows error.
  public static int RenameError(string path) {
    var handle = CreateFile(path, 0x00010000, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero);
    if (handle == (IntPtr)(-1)) return Marshal.GetLastWin32Error();
    CloseHandle(handle);
    return 0;
  }

  [StructLayout(LayoutKind.Sequential)] struct UniqueProcess { public int Id; public System.Runtime.InteropServices.ComTypes.FILETIME Started; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct ProcessInfo {
    public UniqueProcess Process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string Name;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string Service;
    public int Type; public uint Status; public uint Session;
    [MarshalAs(UnmanagedType.Bool)] public bool Restartable;
  }
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmStartSession(out uint session, int flags, StringBuilder key);
  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint session);
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmRegisterResources(uint session, uint files, string[] names, uint applications, UniqueProcess[] processes, uint services, string[] serviceNames);
  [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint session, out uint needed, ref uint count, [In, Out] ProcessInfo[] processes, ref uint reasons);

  // Process ids that the Restart Manager reports for one file.
  public static int[] Holders(string path) {
    uint session;
    if (RmStartSession(out session, 0, new StringBuilder(64)) != 0) return new int[0];
    try {
      if (RmRegisterResources(session, 1, new[] { path }, 0, null, 0, null) != 0) return new int[0];
      uint needed, count = 64, reasons = 0;
      var found = new ProcessInfo[count];
      if (RmGetList(session, out needed, ref count, found, ref reasons) != 0) return new int[0];
      var ids = new int[count];
      for (var index = 0; index < count; index++) ids[index] = found[index].Process.Id;
      return ids;
    } finally { RmEndSession(session); }
  }
}
'@

function Show-Diagnostics([string]$Label) {
  Write-Host "::group::Diagnostics: $Label"
  $all = Get-CimInstance Win32_Process
  $pattern = 'opengtm|wsl|uninstall|Au_|^Un_|nsis|powershell|pwsh|cmd\.exe|node|conhost|tasklist|findstr'
  $related = $all | Where-Object { $_.Name -match $pattern -or "$($_.ExecutablePath)" -match 'OpenGTM|\\Temp\\ns' }
  Write-Host ($related | Sort-Object CreationDate | ForEach-Object {
      "pid $($_.ProcessId) parent $($_.ParentProcessId) started $($_.CreationDate.ToString('HH:mm:ss')) $($_.Name) [$($_.ExecutablePath)] $($_.CommandLine)" } | Out-String -Width 4000)
  Write-Host 'Windows of those processes:'
  [OpenGTMDiagnostics]::Windows([int[]]@($related.ProcessId)) | Where-Object { $_ -notmatch ' (IME|MSCTFIME UI|ConsoleWindowClass) ' } | ForEach-Object { Write-Host $_ }
  $target = Join-Path $env:LOCALAPPDATA 'Programs\OpenGTM'
  $files = @(Get-ChildItem $target -Recurse -File -ErrorAction SilentlyContinue)
  Write-Host "$($files.Count) files in $target. Files that cannot be renamed or that a process holds:"
  foreach ($file in $files) {
    $code = [OpenGTMDiagnostics]::RenameError($file.FullName)
    $holders = [OpenGTMDiagnostics]::Holders($file.FullName)
    if ($code -or $holders.Count) {
      $names = $holders | ForEach-Object { $id = $_; "$id $(($all | Where-Object ProcessId -eq $id).Name)" }
      Write-Host "$($file.FullName.Substring($target.Length)) rename error $code holders: $($names -join ', ')"
    }
  }
  $handle = $env:OPENGTM_HANDLE_EXE
  if ($handle -and (Test-Path $handle)) {
    Write-Host 'Open handles below the installation directory:'
    & $handle -accepteula -nobanner $target | ForEach-Object { Write-Host $_ }
    $global:LASTEXITCODE = 0
  }
  Write-Host '::endgroup::'
}
