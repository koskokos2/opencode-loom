export type OpenApp = { id: string; label: string; openWith?: string; reveal?: true; terminal?: true }

export const openAppsFor = (os: "macos" | "windows" | "linux"): OpenApp[] => {
  if (os === "macos") {
    return [
      { id: "cursor", label: "Cursor", openWith: "Cursor" },
      { id: "vscode", label: "VS Code", openWith: "Visual Studio Code" },
      { id: "webstorm", label: "WebStorm", openWith: "WebStorm" },
      { id: "zed", label: "Zed", openWith: "Zed" },
      { id: "sublime-text", label: "Sublime Text", openWith: "Sublime Text" },
      { id: "textmate", label: "TextMate", openWith: "TextMate" },
      { id: "antigravity", label: "Antigravity", openWith: "Antigravity" },
      { id: "xcode", label: "Xcode", openWith: "Xcode" },
      { id: "android-studio", label: "Android Studio", openWith: "Android Studio" },
      { id: "terminal", label: "Terminal", openWith: "Terminal", terminal: true },
      { id: "iterm2", label: "iTerm", openWith: "iTerm", terminal: true },
      { id: "ghostty", label: "Ghostty", openWith: "Ghostty", terminal: true },
      { id: "warp", label: "Warp", openWith: "Warp", terminal: true },
      { id: "finder", label: "Finder", reveal: true },
    ]
  }
  if (os === "windows") {
    return [
      { id: "cursor", label: "Cursor", openWith: "cursor" },
      { id: "vscode", label: "VS Code", openWith: "code" },
      { id: "webstorm", label: "WebStorm", openWith: "webstorm64.exe" },
      { id: "zed", label: "Zed", openWith: "zed" },
      { id: "sublime-text", label: "Sublime Text", openWith: "Sublime Text" },
      { id: "windows-terminal", label: "Windows Terminal", openWith: "wt", terminal: true },
      { id: "powershell", label: "PowerShell", openWith: "powershell", terminal: true },
      { id: "finder", label: "File Explorer", reveal: true },
    ]
  }
  return [
    { id: "cursor", label: "Cursor", openWith: "cursor" },
    { id: "vscode", label: "VS Code", openWith: "code" },
    { id: "webstorm", label: "WebStorm", openWith: "webstorm" },
    { id: "zed", label: "Zed", openWith: "zed" },
    { id: "sublime-text", label: "Sublime Text", openWith: "Sublime Text" },
    { id: "finder", label: "File Manager", reveal: true },
  ]
}
