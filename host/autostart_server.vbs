' FIREFLY CloudPlay server hidden launcher
' Started by the "FIREFLY-CloudPlay-Server" scheduled task at logon (elevated).
' Runs: node.exe server.js  with no visible console window, stdout/stderr -> logs\server.log
Option Explicit
Dim sh, fso, hostDir, nodeExe, logDir, logFile, rc, cmd

Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

hostDir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = hostDir

' One-shot elevated helper: if run_elevated.cmd exists next to this script, run it hidden instead of the server
If fso.FileExists(hostDir & "\run_elevated.cmd") Then
  sh.Run "cmd.exe /c " & Chr(34) & hostDir & "\run_elevated.cmd" & Chr(34), 0, True
  WScript.Quit 0
End If

nodeExe = "C:\Program Files\nodejs\node.exe"
If Not fso.FileExists(nodeExe) Then nodeExe = "node.exe"

' Already running? (port 8765 listening) -> do nothing
rc = sh.Run("cmd.exe /c netstat -ano | findstr "":8765"" | findstr /I ""LISTENING"" >nul", 0, True)
If rc = 0 Then WScript.Quit 0

logDir = hostDir & "\logs"
If Not fso.FolderExists(logDir) Then fso.CreateFolder(logDir)
logFile = logDir & "\server.log"

' Simple log rotation (keep one old log, max 5 MB)
If fso.FileExists(logFile) Then
  If fso.GetFile(logFile).Size > 5242880 Then
    If fso.FileExists(logFile & ".old") Then fso.DeleteFile (logFile & ".old"), True
    fso.MoveFile logFile, (logFile & ".old")
  End If
End If

cmd = "cmd.exe /c " & Chr(34) & Chr(34) & nodeExe & Chr(34) & " server.js >> " & Chr(34) & logFile & Chr(34) & " 2>&1" & Chr(34)
sh.Run cmd, 0, False
