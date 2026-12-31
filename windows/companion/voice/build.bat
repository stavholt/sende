@echo off
rem Builds the voice helper. Needs Visual Studio 2022 Build Tools with C++.
setlocal
cd /d "%~dp0"
set VC=%ProgramFiles(x86)%\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvarsall.bat
if not exist "%VC%" for /f "usebackq delims=" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -property installationPath`) do set VC=%%i\VC\Auxiliary\Build\vcvarsall.bat
call "%VC%" x64 >nul || exit /b 1
if not exist out mkdir out
cl /nologo /O2 /MT /EHsc /W3 /std:c++17 /DNDEBUG /D_CRT_SECURE_NO_WARNINGS /I. /Fo:out\ /Fe:out\voice.exe voice.cpp
exit /b %errorlevel%
