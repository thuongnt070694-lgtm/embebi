Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
appDir = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = appDir

electronExe = appDir & "\node_modules\electron\dist\electron.exe"
mainJs = appDir & "\dist-electron\electron\main.js"
hostHtml = appDir & "\dist-host\index.html"
galleryHtml = appDir & "\dist-gallery\index.html"

If Not fso.FileExists(electronExe) Or Not fso.FileExists(mainJs) Or Not fso.FileExists(hostHtml) Or Not fso.FileExists(galleryHtml) Then
  shell.Run "cmd /c """ & appDir & "\Start-EMBEBI.bat""", 1, False
Else
  shell.Run """" & electronExe & """ .", 0, False
End If
