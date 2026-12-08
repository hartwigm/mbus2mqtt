# Als Administrator ausfuehren: legt COM3 -> 192.168.109.46:3001 beim Dienststart automatisch an
param([string]$Com = 'COM3')
$ErrorActionPreference = 'Stop'
$ini = 'C:\Program Files (x86)\HW group\HW VSP3s\HW_VSP3s.ini'
Get-Process HW_VSP3s_client -ErrorAction SilentlyContinue | Stop-Process -Force
Stop-Service HW_VSP3s_Service
Copy-Item $ini "$ini.bak" -Force
(Get-Content $ini) `
  -replace '^NAME=.*', 'NAME=M47' `
  -replace '^COM=.*', "COM=$Com" `
  -replace '^IP=.*', 'IP=192.168.109.46:3001' `
  -replace '^CreateAutomatically=.*', 'CreateAutomatically=1' | Set-Content $ini -Encoding ascii
Start-Service HW_VSP3s_Service
Start-Sleep 4
Get-Content 'C:\Program Files (x86)\HW group\HW VSP3s\HW_VSP3s_srv.log' -Tail 6
"COM-Ports: " + ([System.IO.Ports.SerialPort]::GetPortNames() -join ', ')
Read-Host 'Fertig - Enter zum Schliessen'
