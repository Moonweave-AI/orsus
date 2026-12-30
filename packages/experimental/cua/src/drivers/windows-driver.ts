/**
 * L2 Windows non-intrusive Host CUA driver:
 * - Persistent PowerShell + UI Automation (`System.Windows.Automation`) helper for `InvokePattern`,
 *   `ValuePattern`, `ScrollPattern`, `TogglePattern`, and structured tree traversal.
 * - `PrintWindow` / WGC per-HWND background window capture without forcing foreground focus.
 * - `PostMessageW` targeted window input (zero global `SendInput` or physical cursor hijacking).
 * - Registers with `scope: 'host'` on `win32`.
 * @module @moonweaveai/orsus-cua/drivers/windows-driver
 */

import type { Context } from '@moonweaveai/cordis'
import type { SubprocessRuntime } from '@moonweaveai/orsus-subprocess'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { CuaBackend, CuaConfig } from '../index.ts'
import { installCua } from '../index.ts'
import { spawnHelperChannel } from './helper-channel.ts'
import type { NativeChannel, NativeChannelFactory, NativeClientConfig } from '../native-client.ts'
import type { CuaOperation } from '../types.ts'

/** Win32 message constants used for background per-HWND `PostMessageW` dispatch. */
export const WIN32_MESSAGES = {
  WM_MOUSEMOVE: 0x0200,
  WM_LBUTTONDOWN: 0x0201,
  WM_LBUTTONUP: 0x0202,
  WM_LBUTTONDBLCLK: 0x0203,
  WM_RBUTTONDOWN: 0x0204,
  WM_RBUTTONUP: 0x0205,
  WM_MBUTTONDOWN: 0x0207,
  WM_MBUTTONUP: 0x0208,
  WM_MOUSEWHEEL: 0x020a,
  WM_MOUSEHWHEEL: 0x020e,
  WM_KEYDOWN: 0x0100,
  WM_KEYUP: 0x0101,
  WM_CHAR: 0x0102,
} as const

/** One targeted Win32 `PostMessageW` packet delivered directly to an HWND without moving the physical cursor. */
export interface WindowsPostMessagePacket {
  /** Target HWND integer handle. */
  readonly hwnd: number
  /** Win32 `WM_*` message code. */
  readonly msg: number
  /** Message `wParam` payload. */
  readonly wParam: number
  /** Message `lParam` payload (packed client coordinates or scan code). */
  readonly lParam: number
}

/** Structured operation payload accepted by the persistent Windows UIA + Win32 helper. */
export interface WindowsOperationPayload {
  /** Driver mechanism selected to avoid global pointer hijacking. */
  readonly mechanism: 'uia-pattern' | 'post-message' | 'print-window' | 'uia-query' | 'window-control'
  /** UI Automation pattern invoked when `mechanism === 'uia-pattern'`. */
  readonly pattern?: 'InvokePattern' | 'ValuePattern' | 'ScrollPattern' | 'TogglePattern' | undefined
  /** Ordered targeted Win32 `PostMessageW` packets when `mechanism === 'post-message'`. */
  readonly messages?: readonly WindowsPostMessagePacket[] | undefined
  /** Original CUA method name. */
  readonly method: CuaOperation['method']
  /** Normalized JSON parameters. */
  readonly params: Record<string, JsonValue>
}

/** Options configuring the Windows Host CUA driver. */
export interface WindowsDriverOptions {
  /** PowerShell executable override; defaults to `powershell.exe`. */
  readonly shellExecutable?: string | undefined
  /** Host platform override for deterministic cross-platform tests; defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform | undefined
  /** Optional custom channel factory for tests. */
  readonly createChannel?: NativeChannelFactory | undefined
}

/** Platform guidance appended to the model prompt when running the Windows Host CUA driver. */
export const WINDOWS_DRIVER_GUIDANCE = [
  'Windows Host CUA driver (non-intrusive):',
  '- Uses UI Automation (InvokePattern, ValuePattern, SelectionItemPattern, TogglePattern) and per-HWND PostMessageW.',
  '- Window capture uses PrintWindow without stealing foreground focus or moving the physical mouse cursor.',
  '- Prefer element-indexed actions after getState; verify outcomes via post-action structural diffs.',
].join('\n')

/**
 * Persistent PowerShell JSONL helper implementing Windows UI Automation tree traversal, pattern execution,
 * per-HWND `PrintWindow` capture, and targeted `PostMessageW` input without global `SendInput`.
 */
export const WINDOWS_UIA_HELPER_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
# A PowerShell 7 parent leaves its module folders first in PSModulePath; Windows PowerShell cannot load Get-Acl,
# Get-FileHash or Get-AuthenticodeSignature from those, so its own folder goes in front.
$env:PSModulePath = "$PSHOME\Modules;$env:PSModulePath"
$languageMode = "$($ExecutionContext.SessionState.LanguageMode)"
if ($languageMode -ne 'FullLanguage') {
  # Only cmdlets and literals are available here, and requests cannot be read: say why once, then wait to be closed.
  Write-Output ('{"type":"fatal","error":{"code":"HELPER_CONSTRAINED","message":"Windows runs PowerShell in ' + $languageMode + ' mode on this computer (an AppLocker or App Control policy), so Computer Use cannot start. No permission is missing. Ask whoever manages this computer to allow PowerShell to run in Full Language mode for Orsus."}}')
  Start-Sleep -Seconds 600
  exit 1
}
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$startupFailure = $null
try {
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type -ReferencedAssemblies 'System.Windows.Forms','System.Drawing' -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class OrsusWin32 {
  public const int GWL_EXSTYLE = -20;
  public const int WS_EX_LAYERED = 0x80000;
  public const int WS_EX_TRANSPARENT = 0x20;
  public const int WS_EX_TOOLWINDOW = 0x80;
  public const int WS_EX_NOACTIVATE = 0x08000000;
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool PostMessageW(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int nIndex);
  [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr desktop);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern uint GetFinalPathNameByHandleW(Microsoft.Win32.SafeHandles.SafeFileHandle file, StringBuilder path, uint max, uint flags);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern int GetPackageFamilyName(IntPtr process, ref uint length, StringBuilder name);
  public static List<IntPtr> ListPidWindows(uint targetPid) {
    var list = new List<IntPtr>();
    EnumWindows((hWnd, _) => {
      if (!IsWindowVisible(hWnd)) return true;
      uint pid;
      GetWindowThreadProcessId(hWnd, out pid);
      if (pid == targetPid) list.Add(hWnd);
      return true;
    }, IntPtr.Zero);
    return list;
  }
}
public class OrsusOverlayForm : System.Windows.Forms.Form {
  protected override System.Windows.Forms.CreateParams CreateParams {
    get {
      var cp = base.CreateParams;
      cp.ExStyle |= OrsusWin32.WS_EX_LAYERED | OrsusWin32.WS_EX_TRANSPARENT | OrsusWin32.WS_EX_TOOLWINDOW | OrsusWin32.WS_EX_NOACTIVATE;
      return cp;
    }
  }
  protected override bool ShowWithoutActivation { get { return true; } }
}
"@
} catch { $startupFailure = $_.Exception.Message }
$apps = @{}
$snapshots = @{}
$seq = 0
function Send-Reply($obj) {
  [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 12))
  [Console]::Out.Flush()
}
function Get-WindowsForPid([int]$targetPid, [string]$appName) {
  $list = [OrsusWin32]::ListPidWindows([uint32]$targetPid)
  $out = @()
  foreach ($hwnd in $list) {
    $rect = New-Object OrsusWin32+RECT
    if (-not [OrsusWin32]::GetWindowRect($hwnd, [ref]$rect)) { continue }
    $w = $rect.Right - $rect.Left
    $h = $rect.Bottom - $rect.Top
    if ($w -le 0 -or $h -le 0) { continue }
    $sb = New-Object System.Text.StringBuilder 512
    [void][OrsusWin32]::GetWindowTextW($hwnd, $sb, 512)
    $out += @{
      windowId = $hwnd.ToInt64()
      pid = $targetPid
      appName = $appName
      title = $sb.ToString()
      bounds = @{ x = $rect.Left; y = $rect.Top; width = $w; height = $h }
      isOnScreen = $true
      onCurrentSpace = $true
    }
  }
  return ,$out
}
# Identity behind "Always allow". Anything that cannot be read leaves a process-only identity.
$programFacts = @{}
$otherAccounts = @('S-1-1-0', 'S-1-5-4', 'S-1-5-11', 'S-1-5-32-545', 'S-1-5-32-546')
function Get-Digest([string]$text) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($text))).Replace('-', '').ToLowerInvariant() } finally { $sha.Dispose() }
}
function Get-StartTicks($proc) { try { return $proc.StartTime.Ticks } catch { return $null } }
function Get-RealPath([string]$path) {
  $stream = [System.IO.File]::Open($path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]'ReadWrite, Delete')
  try {
    $buffer = New-Object System.Text.StringBuilder 4096
    $length = [OrsusWin32]::GetFinalPathNameByHandleW($stream.SafeFileHandle, $buffer, 4096, 0)
    if ($length -eq 0 -or $length -ge 4096) { return $null }
    $full = $buffer.ToString()
    if ($full.StartsWith('\\?\UNC\')) { return $null }
    if ($full.StartsWith('\\?\')) { $full = $full.Substring(4) }
    return $full
  } finally { $stream.Dispose() }
}
function Test-OthersMayChange([string]$target, [int]$mask) {
  $acl = Get-Acl -LiteralPath $target
  foreach ($rule in $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) {
    if ("$($rule.AccessControlType)" -ne 'Allow') { continue }
    if (([int]$rule.PropagationFlags -band 2) -ne 0) { continue }
    if ($otherAccounts -notcontains $rule.IdentityReference.Value) { continue }
    if (([int]$rule.FileSystemRights -band $mask) -ne 0) { return $true }
  }
  return $false
}
# The file and its folder: any change. Folders above: deleting, renaming or changing their permissions.
function Test-SharedLocation([string]$path) {
  if (Test-OthersMayChange $path 0x500D0046) { return $true }
  $folder = [System.IO.Path]::GetDirectoryName($path)
  if (Test-OthersMayChange $folder 0x500D0046) { return $true }
  $folder = [System.IO.Path]::GetDirectoryName($folder)
  while ($folder) {
    if (Test-OthersMayChange $folder 0x100D0040) { return $true }
    $folder = [System.IO.Path]::GetDirectoryName($folder)
  }
  return $false
}
# A valid Authenticode signer survives updates; otherwise the file content is the program.
function Get-ProgramAuthority([string]$path) {
  $file = Get-Item -LiteralPath $path -Force
  $key = "$path|$($file.Length)|$($file.LastWriteTimeUtc.Ticks)"
  if ($programFacts.ContainsKey($key)) { return $programFacts[$key] }
  $signature = Get-AuthenticodeSignature -LiteralPath $path
  if ("$($signature.Status)" -eq 'Valid' -and $null -ne $signature.SignerCertificate) {
    $authority = "signer:$($signature.SignerCertificate.Subject)"
  } else {
    $authority = "sha256:$((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant())"
  }
  $programFacts[$key] = $authority
  return $authority
}
# Store apps live in folders only Windows writes; a loosely registered package elsewhere is treated as a file.
function Get-StorePackage($proc, [string]$path) {
  $roots = @("$($env:ProgramFiles)\WindowsApps\", "$($env:SystemRoot)\SystemApps\")
  if (-not ($roots | Where-Object { $path.StartsWith($_, [StringComparison]::OrdinalIgnoreCase) })) { return $null }
  [uint32]$length = 256
  $name = New-Object System.Text.StringBuilder 256
  if ([OrsusWin32]::GetPackageFamilyName($proc.Handle, [ref]$length, $name) -ne 0) { return $null }
  return $name.ToString()
}
function Resolve-Application($proc) {
  $path = try { $proc.MainModule.FileName } catch { $null }
  $authority = $null
  if ($path) {
    try {
      $real = Get-RealPath $path
      if ($real) {
        $path = $real
        $package = Get-StorePackage $proc $real
        if ($package) { $authority = "package|$package" }
        elseif (-not (Test-SharedLocation $real)) { $authority = "file|$($real.ToLowerInvariant())|$(Get-ProgramAuthority $real)" }
      }
    } catch { $authority = $null }
  }
  if (-not $path) { $path = $proc.ProcessName }
  if ($null -eq $authority) {
    return @{ id = (Get-Digest "process|$($proc.Id)|$(Get-StartTicks $proc)|$path"); executablePath = $path; persistable = $false }
  }
  return @{ id = (Get-Digest $authority); executablePath = $path; persistable = $true }
}
function Walk-UiaTree($root, [int]$maxElements, [int]$maxDepth) {
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $elements = New-Object System.Collections.ArrayList
  $lines = New-Object System.Collections.ArrayList
  $truncated = $false
  $stack = New-Object System.Collections.Stack
  $stack.Push(@($root, 0))
  while ($stack.Count -gt 0) {
    $pair = $stack.Pop()
    $node = $pair[0]
    $depth = [int]$pair[1]
    if ($elements.Count -ge $maxElements) { $truncated = $true; break }
    $idx = $elements.Add($node)
    $ct = $node.Current.ControlType.ProgrammaticName
    $name = $node.Current.Name
    $rect = $node.Current.BoundingRectangle
    $val = $null
    $vp = $null
    if ($node.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) { $val = $vp.Current.Value }
    $indent = '  ' * $depth
    $b = if (-not [double]::IsInfinity($rect.X) -and -not [double]::IsNaN($rect.X) -and $rect.Width -gt 0 -and $rect.Height -gt 0) { " ($(([int]$rect.X)),$(([int]$rect.Y)),$(([int]$rect.Width))x$(([int]$rect.Height)))" } else { '' }
    $q = [char]34
    $vText = if ($null -ne $val -and $val -ne '') { " = $q$val$q" } else { '' }
    [void]$lines.Add("$indent[$idx] $ct $q$name$q$vText$b")
    if ($depth -lt $maxDepth) {
      $children = New-Object System.Collections.ArrayList
      $child = $walker.GetFirstChild($node)
      while ($null -ne $child) { [void]$children.Add($child); $child = $walker.GetNextSibling($child) }
      for ($i = $children.Count - 1; $i -ge 0; $i--) { $stack.Push(@($children[$i], $depth + 1)) }
    }
  }
  return @{ elements = $elements; tree = ($lines -join [char]10); truncated = $truncated }
}
function Capture-WindowPng([IntPtr]$hwnd) {
  $rect = New-Object OrsusWin32+RECT
  if (-not [OrsusWin32]::GetWindowRect($hwnd, [ref]$rect)) { throw 'WINDOW_UNAVAILABLE' }
  $w = [Math]::Max(1, $rect.Right - $rect.Left)
  $h = [Math]::Max(1, $rect.Bottom - $rect.Top)
  $bmp = New-Object System.Drawing.Bitmap($w, $h)
  try {
    $gfx = [System.Drawing.Graphics]::FromImage($bmp)
    try {
      $hdc = $gfx.GetHdc()
      try { if (-not [OrsusWin32]::PrintWindow($hwnd, $hdc, 2)) { throw 'CAPTURE_FAILED' } } finally { $gfx.ReleaseHdc($hdc) }
    } finally { $gfx.Dispose() }
    $ms = New-Object System.IO.MemoryStream
    try {
      $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
      return @{
        mimeType = 'image/png'
        data = [Convert]::ToBase64String($ms.ToArray())
        pixelWidth = $w
        pixelHeight = $h
        windowId = $hwnd.ToInt64()
        bounds = @{ x = $rect.Left; y = $rect.Top; width = $w; height = $h }
        coordinateSpace = 'window-points'
      }
    } finally { $ms.Dispose() }
  } finally { $bmp.Dispose() }
}
while (($line = [Console]::In.ReadLine()) -ne $null) {
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  $req = $line | ConvertFrom-Json
  if ($req.type -eq 'cancel') { continue }
  if ($null -ne $startupFailure) {
    Send-Reply @{ id = $req.id; error = @{ code = 'HELPER_UNAVAILABLE'; message = "The Windows UI Automation helper could not start: $startupFailure No permission is missing. Check whether PowerShell restrictions or security software block it." } }
    continue
  }
  try {
    $method = $req.method
    $p = $req.params
    if ($null -ne $p.appHandle) {
      $app = $apps[$p.appHandle]
      if ($null -eq $app) { throw 'STALE_APP' }
      # A process id is reused after its program exits; access stays with the process that was selected.
      $live = Get-Process -Id $app.pid -ErrorAction SilentlyContinue
      if ($null -eq $live -or (Get-StartTicks $live) -ne $app.started) { throw 'STALE_APP' }
      if ($null -ne $p.windowId) {
        [uint32]$ownerPid = 0
        [void][OrsusWin32]::GetWindowThreadProcessId([IntPtr][int64]$p.windowId, [ref]$ownerPid)
        if ($ownerPid -ne $app.pid) { throw 'WINDOW_UNAVAILABLE' }
      }
      if ($null -ne $p.elementIndex -and ($app.snapshotId -ne $p.snapshotId -or -not $snapshots.ContainsKey($p.snapshotId))) {
        throw 'STALE_SNAPSHOT'
      }
    }
    switch ($method) {
      'getCapabilities' {
        # DESKTOP_SWITCHDESKTOP is refused while the sign-in screen or a UAC prompt receives input.
        $desktop = [OrsusWin32]::OpenInputDesktop(0, $false, 0x0100)
        $locked = $desktop -eq [IntPtr]::Zero
        if (-not $locked) { [void][OrsusWin32]::CloseDesktop($desktop) }
        $automation = try { $null -ne [System.Windows.Automation.AutomationElement]::RootElement } catch { $false }
        Send-Reply @{ id = $req.id; result = @{
          platform = 'windows'
          permissions = @{ accessibility = [bool]($automation -and -not $locked); screenRecording = [bool](-not $locked) }
          sessionLocked = [bool]$locked
          methods = @('getCapabilities','listApps','findApps','getApp','listWindows','getState','hover','click','setValue','performSecondaryAction','scroll','typeText','pressKey','screenshot','show','activate')
          coordinateSpace = 'window-points'
          browser = $false
          fullDisplay = $false
        }}
      }
      'listApps' {
        $found = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { @{ pid = $_.Id; name = $_.ProcessName } }
        Send-Reply @{ id = $req.id; result = @($found) }
      }
      'findApps' {
        $q = ([string]$p.query).ToLowerInvariant()
        $limit = if ($null -ne $p.maxAppMatches) { [int]$p.maxAppMatches } else { 20 }
        $matches = Get-Process | Where-Object { $_.ProcessName.ToLowerInvariant().Contains($q) -or $_.MainWindowTitle.ToLowerInvariant().Contains($q) } | Select-Object -First $limit | ForEach-Object {
          $path = try { $_.MainModule.FileName } catch { $_.ProcessName }
          @{ id = "win-$($_.Id)"; displayName = $_.ProcessName; path = $path; isRunning = $true; pid = $_.Id }
        }
        Send-Reply @{ id = $req.id; result = @($matches) }
      }
      'getApp' {
        $sel = [string]$p.selector
        $proc = $null
        if ($sel -match '^(?:win-)?(\d+)$') { $proc = Get-Process -Id ([int]$Matches[1]) -ErrorAction SilentlyContinue }
        if ($null -eq $proc -and $sel -notmatch '^win-\d+$') {
          $proc = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and ($_.ProcessName -ieq $sel -or $_.MainWindowTitle -like "*$sel*") } | Select-Object -First 1
        }
        if ($null -eq $proc) { throw "APP_UNAVAILABLE: No running Windows application matched '$sel'" }
        $seq++
        $handle = "win-app-$seq"
        $authorization = Resolve-Application $proc
        $authorization.name = $proc.ProcessName
        $apps[$handle] = @{ pid = $proc.Id; name = $proc.ProcessName; hwnd = $proc.MainWindowHandle; started = (Get-StartTicks $proc) }
        Send-Reply @{ id = $req.id; result = @{
          appHandle = $handle; pid = $proc.Id; name = $proc.ProcessName
          authorization = $authorization
        }}
      }
      'listWindows' {
        $app = $apps[$p.appHandle]
        if ($null -eq $app) { throw 'STALE_APP' }
        Send-Reply @{ id = $req.id; result = (Get-WindowsForPid $app.pid $app.name) }
      }
      'getState' {
        $app = $apps[$p.appHandle]
        if ($null -eq $app) { throw 'STALE_APP' }
        $wins = Get-WindowsForPid $app.pid $app.name
        $winId = if ($null -ne $p.windowId) { [int64]$p.windowId } elseif ($wins.Count -gt 0) { [int64]$wins[0].windowId } else { [int64]$app.hwnd }
        $rootEl = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$winId)
        $maxElements = if ($null -ne $p.maxElements) { [int]$p.maxElements } else { 2000 }
        $maxDepth = if ($null -ne $p.maxDepth) { [int]$p.maxDepth } else { 25 }
        $walk = Walk-UiaTree $rootEl $maxElements $maxDepth
        $seq++
        $snapId = "win-snap-$seq"
        if ($app.snapshotId) { $snapshots.Remove($app.snapshotId) }
        $app.snapshotId = $snapId
        $snapshots[$snapId] = $walk.elements
        Send-Reply @{ id = $req.id; result = @{
          appHandle = $p.appHandle; pid = $app.pid; windowId = $winId; snapshotId = $snapId
          tree = $walk.tree; windows = $wins; truncated = $walk.truncated
        }}
      }
      'screenshot' {
        $res = Capture-WindowPng ([IntPtr][int64]$p.windowId)
        Send-Reply @{ id = $req.id; result = $res }
      }
      'hover' {
        if ($null -eq $p.windowId) { throw 'Use window coordinates for hover' }
        $lp = [IntPtr]((([int]$p.y -band 0xffff) -shl 16) -bor ([int]$p.x -band 0xffff))
        if (-not [OrsusWin32]::PostMessageW([IntPtr][int64]$p.windowId, 0x0200, [IntPtr]::Zero, $lp)) { throw 'INPUT_FAILED' }
        Send-Reply @{ id = $req.id; result = @{ dispatched = $true; verified = $false; hoverRoute = 'accessibility'; systemPointerMoved = $false } }
      }
      'performSecondaryAction' {
        $el = $snapshots[$p.snapshotId][$p.elementIndex]
        $pat = $null
        if ($p.action -eq 'toggle' -and $el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pat)) {
          $pat.Toggle()
        } elseif ($p.action -eq 'select' -and $el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pat)) {
          $pat.Select()
        } else { throw 'Unsupported UI Automation action' }
        Send-Reply @{ id = $req.id; result = @{ dispatched = $true; verified = $false } }
      }
      'click' {
        if ($null -ne $p.elementIndex -and $snapshots.ContainsKey($p.snapshotId)) {
          $el = $snapshots[$p.snapshotId][$p.elementIndex]
          $pat = $null
          if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pat)) {
            $pat.Invoke()
          } elseif ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pat)) {
            $pat.Toggle()
          } elseif ($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pat)) {
            $pat.Select()
          } else { throw 'Element does not support click' }
        } elseif ($null -ne $p.windowId) {
          $hwnd = [IntPtr][int64]$p.windowId
          $lp = [IntPtr]((([int]$p.y -band 0xffff) -shl 16) -bor ([int]$p.x -band 0xffff))
          $isRight = $p.mouseButton -eq 'right'
          $dn = if ($isRight) { 0x0204 } else { 0x0201 }
          $up = if ($isRight) { 0x0205 } else { 0x0202 }
          $wp = if ($isRight) { [IntPtr]2 } else { [IntPtr]1 }
          [void][OrsusWin32]::PostMessageW($hwnd, 0x0200, [IntPtr]::Zero, $lp)
          [void][OrsusWin32]::PostMessageW($hwnd, $dn, $wp, $lp)
          [void][OrsusWin32]::PostMessageW($hwnd, $up, [IntPtr]::Zero, $lp)
        }
        Send-Reply @{ id = $req.id; result = @{ dispatched = $true; verified = $false } }
      }
      'setValue' {
        $el = $snapshots[$p.snapshotId][$p.elementIndex]
        $pat = $null
        if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pat)) {
          $pat.SetValue([string]$p.value)
        } else { throw 'Element does not support setValue' }
        Send-Reply @{ id = $req.id; result = @{ dispatched = $true; verified = $false } }
      }
      'scroll' {
        if ($null -ne $p.windowId) {
          $hwnd = [IntPtr][int64]$p.windowId
          $lp = [IntPtr]((([int]$p.y -band 0xffff) -shl 16) -bor ([int]$p.x -band 0xffff))
          if ([int]$p.deltaLinesY -ne 0) {
            $delta = ([int]$p.deltaLinesY * 120) -band 0xffff
            [void][OrsusWin32]::PostMessageW($hwnd, 0x020a, [IntPtr]($delta -shl 16), $lp)
          }
          if ([int]$p.deltaLinesX -ne 0) {
            $deltaX = ([int]$p.deltaLinesX * 120) -band 0xffff
            [void][OrsusWin32]::PostMessageW($hwnd, 0x020e, [IntPtr]($deltaX -shl 16), $lp)
          }
        }
        Send-Reply @{ id = $req.id; result = @{ dispatched = $true; verified = $false } }
      }
      'typeText' {
        $app = $apps[$p.appHandle]
        if ($null -ne $app) {
          $hwnd = [IntPtr][int64]$app.hwnd
          foreach ($ch in ([string]$p.text).ToCharArray()) {
            [void][OrsusWin32]::PostMessageW($hwnd, 0x0102, [IntPtr][int]$ch, [IntPtr]::Zero)
          }
        }
        Send-Reply @{ id = $req.id; result = @{ dispatched = $true; verified = $false } }
      }
      'pressKey' {
        $app = $apps[$p.appHandle]
        if ($null -ne $app) {
          $hwnd = [IntPtr][int64]$app.hwnd
          $vk = switch (([string]$p.key).ToLowerInvariant()) {
            'enter' { 0x0d } 'return' { 0x0d } 'tab' { 0x09 } 'escape' { 0x1b } 'backspace' { 0x08 }
            'space' { 0x20 } 'left' { 0x25 } 'up' { 0x26 } 'right' { 0x27 } 'down' { 0x28 }
            'delete' { 0x2e } 'home' { 0x24 } 'end' { 0x23 } 'pageup' { 0x21 } 'pagedown' { 0x22 }
            default {
              if ($_ -notmatch '^[a-z0-9]$') { throw 'Unsupported key' }
              [int][char]$_.ToUpperInvariant()
            }
          }
          [void][OrsusWin32]::PostMessageW($hwnd, 0x0100, [IntPtr]$vk, [IntPtr]::Zero)
          [void][OrsusWin32]::PostMessageW($hwnd, 0x0101, [IntPtr]$vk, [IntPtr]::Zero)
        }
        Send-Reply @{ id = $req.id; result = @{ dispatched = $true; verified = $false } }
      }
      'show' {
        $app = $apps[$p.appHandle]
        $hwnd = if ($null -ne $p.windowId) { [IntPtr][int64]$p.windowId } elseif ($null -ne $app) { [IntPtr][int64]$app.hwnd } else { [IntPtr]::Zero }
        if ($hwnd -ne [IntPtr]::Zero) { [void][OrsusWin32]::ShowWindowAsync($hwnd, 4) }
        Send-Reply @{ id = $req.id; result = @{ dispatched = $true; verified = $false; windowId = $hwnd.ToInt64(); foregroundChanged = $false } }
      }
      'activate' {
        $app = $apps[$p.appHandle]
        if ($null -ne $app) { [void][OrsusWin32]::SetForegroundWindow([IntPtr][int64]$app.hwnd) }
        Send-Reply @{ id = $req.id; result = @{ dispatched = $true; verified = $false } }
      }
      default {
        Send-Reply @{ id = $req.id; error = @{ code = 'UNSUPPORTED_METHOD'; message = "$method unavailable for this Windows desktop or target" } }
      }
    }
  } catch {
    Send-Reply @{ id = $req.id; error = @{ code = 'NATIVE_ERROR'; message = $_.Exception.Message } }
  }
}
`

/**
 * Pack window-client `(x, y)` coordinates into a Win32 `lParam` integer (`(y << 16) | (x & 0xffff)`).
 * @param x - client-relative X coordinate.
 * @param y - client-relative Y coordinate.
 * @returns packed 32-bit `lParam` value.
 */
export function packWin32Point(x: number, y: number): number {
  const clampedX = Math.max(0, Math.round(x)) & 0xffff
  const clampedY = Math.max(0, Math.round(y)) & 0xffff
  return ((clampedY << 16) | clampedX) >>> 0
}

/**
 * Build the non-intrusive PowerShell argv launching the persistent Windows UIA JSONL helper.
 * @param options - optional executable override.
 * @returns command argv array for `subprocess.spawn`.
 */
export function buildWindowsHelperArgv(options: Pick<WindowsDriverOptions, 'shellExecutable'> = {}): readonly string[] {
  const executable = options.shellExecutable?.trim() || 'powershell.exe'
  return [executable, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', WINDOWS_UIA_HELPER_SCRIPT]
}

/**
 * Translate a CUA pointer/keyboard operation into targeted per-HWND `PostMessageW` packets
 * (guaranteeing zero global `SendInput` or physical mouse cursor movement).
 * @param operation - validated CUA operation.
 * @returns ordered Win32 `PostMessageW` packets.
 */
export function buildWindowsPostMessageSequence(operation: CuaOperation): WindowsPostMessagePacket[] {
  switch (operation.method) {
    case 'click': {
      if (!('windowId' in operation.params)) return []
      const hwnd = operation.params.windowId
      const lParam = packWin32Point(operation.params.x, operation.params.y)
      const button = operation.params.mouseButton ?? 'left'
      const clicks = operation.params.clickCount ?? 1
      const down = button === 'right'
        ? WIN32_MESSAGES.WM_RBUTTONDOWN
        : button === 'middle' ? WIN32_MESSAGES.WM_MBUTTONDOWN : WIN32_MESSAGES.WM_LBUTTONDOWN
      const up = button === 'right'
        ? WIN32_MESSAGES.WM_RBUTTONUP
        : button === 'middle' ? WIN32_MESSAGES.WM_MBUTTONUP : WIN32_MESSAGES.WM_LBUTTONUP
      const wParamDown = button === 'right' ? 2 : button === 'middle' ? 16 : 1
      const packets: WindowsPostMessagePacket[] = [
        { hwnd, msg: WIN32_MESSAGES.WM_MOUSEMOVE, wParam: 0, lParam },
      ]
      for (let i = 0; i < clicks; i += 1) {
        packets.push({ hwnd, msg: down, wParam: wParamDown, lParam })
        packets.push({ hwnd, msg: up, wParam: 0, lParam })
      }
      return packets
    }
    case 'scroll': {
      if (!('windowId' in operation.params)) return []
      const hwnd = operation.params.windowId
      const x = 'x' in operation.params && typeof operation.params.x === 'number' ? operation.params.x : 0
      const y = 'y' in operation.params && typeof operation.params.y === 'number' ? operation.params.y : 0
      const lParam = packWin32Point(x, y)
      const packets: WindowsPostMessagePacket[] = []
      const deltaLinesY = operation.params.deltaLinesY ?? 0
      const deltaLinesX = operation.params.deltaLinesX ?? 0
      if (deltaLinesY !== 0) {
        const wheelDelta = (deltaLinesY * 120) << 16
        packets.push({ hwnd, msg: WIN32_MESSAGES.WM_MOUSEWHEEL, wParam: wheelDelta, lParam })
      }
      if (deltaLinesX !== 0) {
        const wheelDelta = (deltaLinesX * 120) << 16
        packets.push({ hwnd, msg: WIN32_MESSAGES.WM_MOUSEHWHEEL, wParam: wheelDelta, lParam })
      }
      return packets
    }
    case 'drag': {
      if (!('windowId' in operation.params)) return []
      const hwnd = operation.params.windowId
      const start = packWin32Point(operation.params.fromX, operation.params.fromY)
      const end = packWin32Point(operation.params.toX, operation.params.toY)
      return [
        { hwnd, msg: WIN32_MESSAGES.WM_MOUSEMOVE, wParam: 0, lParam: start },
        { hwnd, msg: WIN32_MESSAGES.WM_LBUTTONDOWN, wParam: 1, lParam: start },
        { hwnd, msg: WIN32_MESSAGES.WM_MOUSEMOVE, wParam: 1, lParam: end },
        { hwnd, msg: WIN32_MESSAGES.WM_LBUTTONUP, wParam: 0, lParam: end },
      ]
    }
    default:
      return []
  }
}

/**
 * Classify and serialize a CUA operation into its non-intrusive Windows UIA / PrintWindow / PostMessageW payload.
 * @param operation - validated CUA operation.
 * @returns structured Windows driver payload.
 */
export function buildWindowsOperationPayload(operation: CuaOperation): WindowsOperationPayload {
  const params = operation.params as Record<string, JsonValue>
  switch (operation.method) {
    case 'screenshot':
      return { mechanism: 'print-window', method: operation.method, params }
    case 'click':
      if ('elementIndex' in operation.params) {
        return { mechanism: 'uia-pattern', pattern: 'InvokePattern', method: operation.method, params }
      }
      return {
        mechanism: 'post-message',
        messages: buildWindowsPostMessageSequence(operation),
        method: operation.method,
        params,
      }
    case 'setValue':
      return { mechanism: 'uia-pattern', pattern: 'ValuePattern', method: operation.method, params }
    case 'performSecondaryAction': {
      const action = operation.params.action.toLowerCase()
      const pattern = action.includes('toggle') ? 'TogglePattern' : 'InvokePattern'
      return { mechanism: 'uia-pattern', pattern, method: operation.method, params }
    }
    case 'scroll':
      return {
        mechanism: 'post-message',
        pattern: 'ScrollPattern',
        messages: buildWindowsPostMessageSequence(operation),
        method: operation.method,
        params,
      }
    case 'drag':
      return {
        mechanism: 'post-message',
        messages: buildWindowsPostMessageSequence(operation),
        method: operation.method,
        params,
      }
    case 'show':
    case 'activate':
      return { mechanism: 'window-control', method: operation.method, params }
    default:
      return { mechanism: 'uia-query', method: operation.method, params }
  }
}

/**
 * Create a {@link NativeChannelFactory} backed by a persistent PowerShell UIA + Win32 JSONL helper process.
 * @param options - executable override options.
 * @returns channel factory accepted by `NativeClient` and `installCua`.
 */
export function createWindowsNativeChannelFactory(
  options: Pick<WindowsDriverOptions, 'shellExecutable'> = {},
): NativeChannelFactory {
  return (owner: { subprocess: Pick<SubprocessRuntime, 'spawn'> }, config: NativeClientConfig): NativeChannel => {
    const argv = [...buildWindowsHelperArgv(options)]
    return spawnHelperChannel(owner.subprocess, {
      argv,
      cwd: config.cwd,
      graceMs: config.graceMs,
    })
  }
}

/**
 * Construct a Windows Host {@link CuaBackend} serving `scope: 'host'` via UIA, `PrintWindow`, and `PostMessageW`.
 * @param options - optional PowerShell path or test channel factory.
 * @returns Host-scoped `CuaBackend`.
 */
export function createWindowsCuaBackend(options: WindowsDriverOptions = {}): CuaBackend {
  const argv = buildWindowsHelperArgv(options)
  return {
    helperPath: argv[0] ?? 'powershell.exe',
    createChannel: options.createChannel ?? createWindowsNativeChannelFactory(options),
    guidance: WINDOWS_DRIVER_GUIDANCE,
    description: 'Inspect Windows applications via UI Automation, capture windows with PrintWindow, annotate overlay marks without acting, and dispatch background PostMessageW input. Declare intent ("send", "submit", "delete", "publish", "pay", or "none") whenever an input commits an action.',
    scope: 'host',
    fullDisplay: false,
  }
}

/**
 * Register the Windows non-intrusive Host CUA driver on `win32` with `scope: 'host'`.
 * @param ctx - Host Cordis context with `computerUse`, `tools`, `systemPrompt`, `subprocess`, and `agents`.
 * @param config - validated CUA configuration.
 * @param options - optional platform or channel overrides for testing.
 * @returns `true` when registered on `win32`, `false` when skipped on another OS.
 */
export function registerWindowsCuaDriver(
  ctx: Context,
  config: CuaConfig,
  options: WindowsDriverOptions = {},
): boolean {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32') return false
  installCua(ctx, config, createWindowsCuaBackend(options))
  return true
}
