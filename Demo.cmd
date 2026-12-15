@echo off
setlocal
cd /d "%~dp0"
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 22 or newer, then open Demo.cmd again.
  pause
  exit /b 1
)
if not defined PORT set "PORT=3000"
node -e "const url='http://127.0.0.1:'+Number(process.env.PORT); fetch(url+'/api/session',{signal:AbortSignal.timeout(1200),redirect:'error'}).then(r=>r.json()).then(s=>{if(s.localDemo!==true)process.exit(1);require('child_process').execFile('explorer.exe',[url],{windowsHide:true},()=>{})}).catch(()=>process.exit(1))"
if not errorlevel 1 exit /b 0
if not exist "node_modules\@modelcontextprotocol\sdk\package.json" (
  echo Installing Ringside dependencies...
  call npm.cmd install --no-fund
  if errorlevel 1 goto failed
)
node scripts/demo.js --open
if not errorlevel 1 exit /b 0
:failed
echo Could not start Ringside. See the message above and the README.
pause
exit /b 1
