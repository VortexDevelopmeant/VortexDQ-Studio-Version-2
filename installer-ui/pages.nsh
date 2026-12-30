; The windows of the installer: everything on one dark page with the VortexDQ look, instead of the
; steps of a standard Windows installer. Silent installs (/S) never show any of this.
;
; The pictures are drawn by scripts/installer-art.py. The buttons are pictures that can be clicked.
; The real buttons of the window sit outside of it, so Enter and Escape keep working.
!include nsDialogs.nsh
!include WinMessages.nsh
!include FileFunc.nsh

!define VDQ_W 740
!define VDQ_H 460
!define VDQ_BACK 0x141415
!define VDQ_TEXT 0xEDEDED
!define VDQ_SOFT 0xA3A3AB
!define VDQ_GREEN 0x31F3A2
!define VDQ_ART "${PROJECT_DIR}\installer-ui"

Var vdqPage
Var vdqArt
Var vdqArtImage
Var vdqButton
Var vdqButtonImage
Var vdqClose
Var vdqCloseImage
Var vdqFolder
Var vdqTitleFont
Var vdqTextFont
Var vdqSmallFont

!define MUI_CUSTOMFUNCTION_GUIINIT vdqWindow
AutoCloseWindow true

!macro vdqMoveAway ID
  GetDlgItem $0 $HWNDPARENT ${ID}
  System::Call 'user32::SetWindowPos(p r0, p 0, i -3000, i -3000, i 0, i 0, i 0x15)'
!macroend

!macro vdqHide ID
  GetDlgItem $0 $HWNDPARENT ${ID}
  ShowWindow $0 ${SW_HIDE}
!macroend

Function vdqWindow
  InitPluginsDir
  File "/oname=$PLUGINSDIR\side.bmp" "${VDQ_ART}\side.bmp"
  File "/oname=$PLUGINSDIR\install.bmp" "${VDQ_ART}\install.bmp"
  File "/oname=$PLUGINSDIR\open.bmp" "${VDQ_ART}\open.bmp"
  File "/oname=$PLUGINSDIR\close.bmp" "${VDQ_ART}\close.bmp"
  CreateFont $vdqTitleFont "Segoe UI Semibold" 20 600
  CreateFont $vdqTextFont "Segoe UI" 10 400
  CreateFont $vdqSmallFont "Segoe UI" 9 400

  ; A dark title bar, on Windows 10 2004 and newer
  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 20, *i 1, i 4)'
  SendMessage $HWNDPARENT ${WM_SETTEXT} 0 "STR:${PRODUCT_NAME}"
  SetCtlColors $HWNDPARENT ${VDQ_TEXT} ${VDQ_BACK}

  ; The window around a page of our size, in the middle of the screen
  System::Call '*(i 0, i 0, i ${VDQ_W}, i ${VDQ_H}) p .r1'
  System::Call 'user32::GetWindowLongW(p $HWNDPARENT, i -16) i .r2'
  System::Call 'user32::GetWindowLongW(p $HWNDPARENT, i -20) i .r3'
  System::Call 'user32::AdjustWindowRectEx(p r1, i r2, i 0, i r3)'
  System::Call '*$1(i .r4, i .r5, i .r6, i .r7)'
  System::Free $1
  IntOp $6 $6 - $4
  IntOp $7 $7 - $5
  System::Call 'user32::GetSystemMetrics(i 0) i .r4'
  System::Call 'user32::GetSystemMetrics(i 1) i .r5'
  IntOp $4 $4 - $6
  IntOp $4 $4 / 2
  IntOp $5 $5 - $7
  IntOp $5 $5 / 2
  System::Call 'user32::SetWindowPos(p $HWNDPARENT, p 0, i r4, i r5, i r6, i r7, i 0x14)'

  ; The page fills the window. Lines, header and icon of the standard look are not needed.
  GetDlgItem $0 $HWNDPARENT 1018
  System::Call 'user32::SetWindowPos(p r0, p 0, i 0, i 0, i ${VDQ_W}, i ${VDQ_H}, i 0x14)'
  !insertmacro vdqHide 1028
  !insertmacro vdqHide 1256
  !insertmacro vdqHide 1034
  !insertmacro vdqHide 1035
  !insertmacro vdqHide 1036
  !insertmacro vdqHide 1037
  !insertmacro vdqHide 1038
  !insertmacro vdqHide 1039
  !insertmacro vdqHide 1045
  !insertmacro vdqHide 1046
  Call vdqButtonsAway
FunctionEnd

Function vdqButtonsAway
  !insertmacro vdqMoveAway 1
  !insertmacro vdqMoveAway 2
  !insertmacro vdqMoveAway 3
FunctionEnd

; Text on a page of nsDialogs, leaves the control on the stack
!macro vdqLabel X Y W H FONT COLOR TEXT
  ${NSD_CreateLabel} ${X} ${Y} ${W} ${H} "${TEXT}"
  Pop $0
  SendMessage $0 ${WM_SETFONT} ${FONT} 0
  SetCtlColors $0 ${COLOR} ${VDQ_BACK}
!macroend

!macro vdqLink X Y W TEXT CLICK
  ${NSD_CreateLink} ${X} ${Y} ${W} 20 "${TEXT}"
  Pop $0
  SendMessage $0 ${WM_SETFONT} $vdqSmallFont 0
  SetCtlColors $0 ${VDQ_GREEN} ${VDQ_BACK}
  ${NSD_OnClick} $0 ${CLICK}
!macroend

Function vdqStartPage
  nsDialogs::Create 1018
  Pop $vdqPage
  SetCtlColors $vdqPage ${VDQ_TEXT} ${VDQ_BACK}
  ${NSD_CreateBitmap} 0 0 300 ${VDQ_H} ""
  Pop $vdqArt
  ${NSD_SetImage} $vdqArt "$PLUGINSDIR\side.bmp" $vdqArtImage
FunctionEnd

Function vdqFreePictures
  ${NSD_FreeImage} $vdqArtImage
  ${NSD_FreeImage} $vdqButtonImage
FunctionEnd

; ---------- the first page ----------

Function vdqWelcome
  Call vdqStartPage
  !insertmacro vdqLabel 340 84 370 40 $vdqTitleFont ${VDQ_TEXT} "VortexDQ Studio"
  !insertmacro vdqLabel 340 130 370 44 $vdqTextFont ${VDQ_SOFT} "Stream with friends, cut your best moments, and send them anywhere. Free."

  ${NSD_CreateBitmap} 340 204 220 48 ""
  Pop $vdqButton
  ${NSD_SetImage} $vdqButton "$PLUGINSDIR\install.bmp" $vdqButtonImage
  ${NSD_OnClick} $vdqButton vdqNext

  !insertmacro vdqLabel 340 284 370 18 $vdqSmallFont ${VDQ_SOFT} "Installs in"
  ${NSD_CreateLabel} 340 304 370 20 "$INSTDIR"
  Pop $vdqFolder
  ; Long folders end in dots
  ${NSD_AddStyle} $vdqFolder 0x8000
  SendMessage $vdqFolder ${WM_SETFONT} $vdqSmallFont 0
  SetCtlColors $vdqFolder ${VDQ_TEXT} ${VDQ_BACK}
  !insertmacro vdqLink 340 326 120 "Change folder" vdqChooseFolder

  !insertmacro vdqLabel 340 404 190 18 $vdqSmallFont ${VDQ_SOFT} "By installing you agree to the"
  !insertmacro vdqLink 340 422 46 "terms" vdqTerms
  !insertmacro vdqLabel 386 422 28 18 $vdqSmallFont ${VDQ_SOFT} "and"
  !insertmacro vdqLink 414 422 120 "open source license" vdqLicense
  !insertmacro vdqLabel 610 422 110 18 $vdqSmallFont ${VDQ_SOFT} "Version ${VERSION}"

  Call vdqButtonsAway
  nsDialogs::Show
  Call vdqFreePictures
FunctionEnd

Function vdqNext
  Pop $0
  SendMessage $HWNDPARENT 0x408 1 0
FunctionEnd

; Makes the folder in $1 one of our own, because removing Studio removes the whole folder. Only the
; exact name counts: "VortexDQ Studio Recordings" is somebody's folder and not ours.
Function vdqOwnFolder
  StrCpy $2 $1 1 -1
  ${If} $2 == "\"
    StrCpy $1 $1 -1
  ${EndIf}
  ${GetFileName} $1 $2
  ${If} $2 != "${APP_FILENAME}"
    StrCpy $1 "$1\${APP_FILENAME}"
  ${EndIf}
FunctionEnd

Function vdqChooseFolder
  Pop $0
  nsDialogs::SelectFolderDialog "Where should VortexDQ Studio go?" "$INSTDIR"
  Pop $1
  ${If} $1 != "error"
  ${AndIf} $1 != ""
    Call vdqOwnFolder
    StrCpy $INSTDIR $1
    ${NSD_SetText} $vdqFolder $INSTDIR
  ${EndIf}
FunctionEnd

; The installer has administrator rights, a browser must not get those from it
Function vdqTerms
  Pop $0
  ${StdUtils.ExecShellAsUser} $0 "https://vortexdq.com/terms#products" "open" ""
FunctionEnd

Function vdqLicense
  Pop $0
  ${StdUtils.ExecShellAsUser} $0 "https://www.gnu.org/licenses/gpl-3.0.html" "open" ""
FunctionEnd

; ---------- installing ----------

; This page belongs to the installer itself, so its parts are moved and colored
!macro vdqStatic STYLE TEXT X Y W H RESULT
  System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "${TEXT}", i ${STYLE}, i ${X}, i ${Y}, i ${W}, i ${H}, p $vdqPage, p 0, p 0, p 0) p .s'
  Pop ${RESULT}
!macroend

Function vdqInstalling
  FindWindow $vdqPage "#32770" "" $HWNDPARENT
  System::Call 'user32::SetWindowPos(p $vdqPage, p 0, i 0, i 0, i ${VDQ_W}, i ${VDQ_H}, i 0x14)'
  SetCtlColors $vdqPage ${VDQ_TEXT} ${VDQ_BACK}

  !insertmacro vdqStatic 0x5000000E "" 0 0 300 ${VDQ_H} $vdqArt
  System::Call 'user32::LoadImageW(p 0, w "$PLUGINSDIR\side.bmp", i 0, i 0, i 0, i 0x10) p .s'
  Pop $vdqArtImage
  SendMessage $vdqArt 0x172 0 $vdqArtImage ; STM_SETIMAGE

  !insertmacro vdqStatic 0x50000000 "Installing" 340 150 370 40 $0
  SendMessage $0 ${WM_SETFONT} $vdqTitleFont 0
  SetCtlColors $0 ${VDQ_TEXT} ${VDQ_BACK}

  ; Windows draws a green bar of its own unless it is told not to
  GetDlgItem $0 $vdqPage 1004
  System::Call 'uxtheme::SetWindowTheme(p r0, w " ", w " ")'
  System::Call 'user32::GetWindowLongW(p r0, i -20) i .r1'
  IntOp $1 $1 & 0xFFFDFDFF
  System::Call 'user32::SetWindowLongW(p r0, i -20, i r1)'
  System::Call 'user32::GetWindowLongW(p r0, i -16) i .r1'
  IntOp $1 $1 & 0xFF7FFFFF
  IntOp $1 $1 | 1
  System::Call 'user32::SetWindowLongW(p r0, i -16, i r1)'
  SendMessage $0 0x409 0 0xA2F331  ; the bar, as blue green red
  SendMessage $0 0x2001 0 0x2B2828 ; behind it
  System::Call 'user32::SetWindowPos(p r0, p 0, i 340, i 208, i 360, i 8, i 0x34)'

  GetDlgItem $0 $vdqPage 1006
  ShowWindow $0 ${SW_HIDE}
  GetDlgItem $0 $vdqPage 1016
  ShowWindow $0 ${SW_HIDE}
  GetDlgItem $0 $vdqPage 1027
  ShowWindow $0 ${SW_HIDE}

  !insertmacro vdqStatic 0x50000000 "This takes a minute or two. You can keep using your computer." 340 232 370 40 $0
  SendMessage $0 ${WM_SETFONT} $vdqTextFont 0
  SetCtlColors $0 ${VDQ_SOFT} ${VDQ_BACK}
  Call vdqButtonsAway
FunctionEnd

; ---------- done ----------

Function vdqStartStudio
  ${If} ${isUpdated}
    StrCpy $1 "--updated"
  ${Else}
    StrCpy $1 ""
  ${EndIf}
  ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
FunctionEnd

Function vdqOpen
  Pop $0
  Call vdqStartStudio
  SendMessage $HWNDPARENT 0x408 1 0
FunctionEnd

Function vdqFinish
  Call vdqStartPage
  !insertmacro vdqLabel 340 126 370 40 $vdqTitleFont ${VDQ_TEXT} "Ready to go"
  !insertmacro vdqLabel 340 172 370 44 $vdqTextFont ${VDQ_SOFT} "VortexDQ Studio is installed. You find it on your desktop and in the Start menu."

  ${NSD_CreateBitmap} 340 236 220 48 ""
  Pop $vdqButton
  ${NSD_SetImage} $vdqButton "$PLUGINSDIR\open.bmp" $vdqButtonImage
  ${NSD_OnClick} $vdqButton vdqOpen
  ${NSD_CreateBitmap} 572 236 120 48 ""
  Pop $vdqClose
  ${NSD_SetImage} $vdqClose "$PLUGINSDIR\close.bmp" $vdqCloseImage
  ${NSD_OnClick} $vdqClose vdqNext

  Call vdqButtonsAway
  nsDialogs::Show
  Call vdqFreePictures
  ${NSD_FreeImage} $vdqCloseImage
FunctionEnd
