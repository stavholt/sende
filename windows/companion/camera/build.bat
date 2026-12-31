@echo off
rem Builds Sende Camera (64-bit and 32-bit), and the mouse, keyboard and touchpad helpers.
rem Needs Visual Studio 2022 Build Tools with C++.
setlocal
cd /d "%~dp0"
set VC=%ProgramFiles(x86)%\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvarsall.bat
if not exist "%VC%" for /f "usebackq delims=" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -property installationPath`) do set VC=%%i\VC\Auxiliary\Build\vcvarsall.bat
set FLAGS=/nologo /O2 /MT /EHsc /W1 /std:c++17 /DWIN32 /DNDEBUG /D_CRT_SECURE_NO_WARNINGS /Isoftcam /Isoftcam\baseclasses
call :camera x64 64 || exit /b 1
call :camera x86 32 || exit /b 1
call :helpers || exit /b 1
exit /b 0

:camera
setlocal
call "%VC%" %1 >nul || exit /b 1
if not exist out\%2 mkdir out\%2
cl %FLAGS% /LD /Fo:out\%2\ /Fe:out\%2\sendecamera.dll softcam\softcam\*.cpp softcam\softcamcore\*.cpp softcam\baseclasses\*.cpp /link /DEF:softcam\softcam\softcam.def /IMPLIB:out\%2\sendecamera.lib strmiids.lib winmm.lib user32.lib gdi32.lib advapi32.lib ole32.lib oleaut32.lib uuid.lib || exit /b 1
if %2==32 exit /b 0
cl %FLAGS% /I. /Fo:out\%2\ /Fe:out\%2\feeder.exe /DUNICODE /D_UNICODE feeder.cpp /link ws2_32.lib mfplat.lib mfuuid.lib mf.lib strmiids.lib ole32.lib advapi32.lib uuid.lib out\%2\sendecamera.lib || exit /b 1
exit /b 0

:helpers
setlocal
call "%VC%" x64 >nul || exit /b 1
cl %FLAGS% /Fo:out\64\ /Fe:out\64\touchpad.exe touchpad.cpp /link user32.lib || exit /b 1
cl %FLAGS% /Fo:out\64\ /Fe:out\64\pcinput.exe pcinput.cpp /link user32.lib gdi32.lib advapi32.lib ole32.lib || exit /b 1
exit /b 0
