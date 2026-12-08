# Triggers Windows built-in Voice Typing (Win + H) directly into the focused input field.
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class WinVoice {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  public static void Trigger() {
    const byte VK_LWIN = 0x5B;
    const byte VK_H = 0x48;
    const uint KEYEVENTF_KEYUP = 0x0002;
    keybd_event(VK_LWIN, 0, 0, UIntPtr.Zero);
    keybd_event(VK_H, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(40);
    keybd_event(VK_H, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
    keybd_event(VK_LWIN, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
  }
}
"@ -Language CSharp | Out-Null
[WinVoice]::Trigger()
