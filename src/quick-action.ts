import { execFile } from "node:child_process"
import { mkdir, rm, stat, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

// The macOS Quick Action behind Services › Review PR in Loom. It copies the GitHub PR link it was given, brings
// OpenCode forward and presses the Review pull request shortcut, so keep the keystroke in step with that command.

const NAME = "Review PR in Loom"

const bundle = () => join(homedir(), "Library", "Services", `${NAME}.workflow`)

export type QuickActionStatus = { supported: boolean; installed: boolean }

export async function quickActionStatus(): Promise<QuickActionStatus> {
  if (process.platform !== "darwin") return { supported: false, installed: false }
  const installed = await stat(join(bundle(), "Contents", "document.wflow")).then(
    () => true,
    () => false,
  )
  return { supported: true, installed }
}

/** The clipboard's text on macOS, where the Quick Action leaves the link; empty elsewhere or on failure. */
export function readClipboard(): Promise<string> {
  if (process.platform !== "darwin") return Promise.resolve("")
  return new Promise((resolve) =>
    execFile("/usr/bin/pbpaste", { timeout: 5_000, maxBuffer: 1024 * 1024 }, (error, stdout) =>
      resolve(error ? "" : stdout),
    ),
  )
}

export async function installQuickAction(): Promise<{ ok: boolean; output: string }> {
  if (process.platform !== "darwin") return { ok: false, output: "Quick Actions are only available on macOS." }
  const contents = join(bundle(), "Contents")
  try {
    await rm(bundle(), { recursive: true, force: true })
    await mkdir(contents, { recursive: true })
    await writeFile(join(contents, "Info.plist"), INFO_PLIST)
    await writeFile(join(contents, "document.wflow"), DOCUMENT)
  } catch (cause) {
    return { ok: false, output: cause instanceof Error ? cause.message : String(cause) }
  }
  // macOS caches the Services menu; rebuilding it shows the new item without logging out.
  await new Promise<void>((resolve) => execFile("/System/Library/CoreServices/pbs", ["-update"], () => resolve()))
  return { ok: true, output: "" }
}

const INFO_PLIST = String.raw`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>NSServices</key>
	<array>
		<dict>
			<key>NSBackgroundColorName</key>
			<string>background</string>
			<key>NSIconName</key>
			<string>NSActionTemplate</string>
			<key>NSMenuItem</key>
			<dict>
				<key>default</key>
				<string>Review PR in Loom</string>
			</dict>
			<key>NSMessage</key>
			<string>runWorkflowAsService</string>
			<key>NSSendTypes</key>
			<array>
				<string>NSStringPboardType</string>
			</array>
		</dict>
	</array>
</dict>
</plist>
`

const DOCUMENT = String.raw`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>AMApplicationBuild</key>
	<string>534</string>
	<key>AMApplicationVersion</key>
	<string>2.10</string>
	<key>AMDocumentVersion</key>
	<string>2</string>
	<key>actions</key>
	<array>
		<dict>
			<key>action</key>
			<dict>
				<key>AMAccepts</key>
				<dict>
					<key>Container</key>
					<string>List</string>
					<key>Optional</key>
					<true/>
					<key>Types</key>
					<array>
						<string>com.apple.cocoa.string</string>
					</array>
				</dict>
				<key>AMActionVersion</key>
				<string>2.0.3</string>
				<key>AMApplication</key>
				<array>
					<string>Automator</string>
				</array>
				<key>AMParameterProperties</key>
				<dict>
					<key>COMMAND_STRING</key>
					<dict/>
					<key>CheckedForUserDefaultShell</key>
					<dict/>
					<key>inputMethod</key>
					<dict/>
					<key>shell</key>
					<dict/>
					<key>source</key>
					<dict/>
				</dict>
				<key>AMProvides</key>
				<dict>
					<key>Container</key>
					<string>List</string>
					<key>Types</key>
					<array>
						<string>com.apple.cocoa.string</string>
					</array>
				</dict>
				<key>ActionBundlePath</key>
				<string>/System/Library/Automator/Run Shell Script.action</string>
				<key>ActionName</key>
				<string>Run Shell Script</string>
				<key>ActionParameters</key>
				<dict>
					<key>COMMAND_STRING</key>
					<string># Copy a pull request link and open Review PR (⌘⌥⇧E) in Desktop.
text=$(printf '%s\n' "$@")
url=$(printf '%s\n' "$text" | grep -Eo 'https?://(www\.)?github\.com/[A-Za-z0-9_-]+/[A-Za-z0-9_.-]+/pull/[1-9][0-9]*' | head -n 1 | sed -E 's|^https?://(www\.)?|https://|')
# Chat apps can pass a link's display text, such as owner/repo#123.
if [ -z "$url" ]; then
  url=$(printf '%s\n' "$text" | grep -Eo '[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+#[0-9]+' | head -n 1 | sed -E 's|^(.+)#([0-9]+)$|https://github.com/\1/pull/\2|')
fi
# Automator shows what's printed to stderr when the action fails.
if [ -z "$url" ]; then
  print -u2 "No GitHub pull request link in the selection."
  exit 1
fi
printf '%s' "$url" | pbcopy || exit 1
osascript &lt;&lt;'EOF'
tell application "System Events" to set alreadyActive to (exists (first application process whose frontmost is true and bundle identifier is "ai.opencode.desktop"))
if not alreadyActive then tell application id "ai.opencode.desktop" to activate
tell application "System Events"
  repeat 50 times
    try
      if exists (first application process whose frontmost is true and bundle identifier is "ai.opencode.desktop") then exit repeat
    end try
    delay 0.1
  end repeat
  delay 0.3
  if not (exists (first application process whose frontmost is true and bundle identifier is "ai.opencode.desktop")) then error "PR link copied. Bring OpenCode to the front and press ⌘⌥⇧E."
  try
    keystroke "e" using {command down, option down, shift down}
  on error reason number code
    if code is 1002 or code is -1719 then error "PR link copied. Press ⌘⌥⇧E in OpenCode or allow the Quick Action in System Settings → Privacy &amp; Security → Accessibility."
    error reason number code
  end try
end tell
EOF</string>
					<key>CheckedForUserDefaultShell</key>
					<true/>
					<key>inputMethod</key>
					<integer>1</integer>
					<key>shell</key>
					<string>/bin/zsh</string>
					<key>source</key>
					<string></string>
				</dict>
				<key>BundleIdentifier</key>
				<string>com.apple.RunShellScript</string>
				<key>CFBundleVersion</key>
				<string>2.0.3</string>
				<key>CanShowSelectedItemsWhenRun</key>
				<false/>
				<key>CanShowWhenRun</key>
				<true/>
				<key>Category</key>
				<array>
					<string>AMCategoryUtilities</string>
				</array>
				<key>Class Name</key>
				<string>RunShellScriptAction</string>
				<key>InputUUID</key>
				<string>7D3B7541-4FE5-4B2B-AD08-4EF6DA969689</string>
				<key>Keywords</key>
				<array>
					<string>Shell</string>
					<string>Script</string>
					<string>Command</string>
					<string>Run</string>
					<string>Unix</string>
				</array>
				<key>OutputUUID</key>
				<string>A5A2B17F-6F9F-4FF6-B251-C8AE48BF51C0</string>
				<key>UUID</key>
				<string>C59057C4-D9C0-4512-B4F4-5E5B71ED5D21</string>
				<key>UnlocalizedApplications</key>
				<array>
					<string>Automator</string>
				</array>
				<key>arguments</key>
				<dict>
					<key>0</key>
					<dict>
						<key>default value</key>
						<integer>0</integer>
						<key>name</key>
						<string>inputMethod</string>
						<key>required</key>
						<string>0</string>
						<key>type</key>
						<string>0</string>
						<key>uuid</key>
						<string>0</string>
					</dict>
					<key>1</key>
					<dict>
						<key>default value</key>
						<false/>
						<key>name</key>
						<string>CheckedForUserDefaultShell</string>
						<key>required</key>
						<string>0</string>
						<key>type</key>
						<string>0</string>
						<key>uuid</key>
						<string>1</string>
					</dict>
					<key>2</key>
					<dict>
						<key>default value</key>
						<string></string>
						<key>name</key>
						<string>source</string>
						<key>required</key>
						<string>0</string>
						<key>type</key>
						<string>0</string>
						<key>uuid</key>
						<string>2</string>
					</dict>
					<key>3</key>
					<dict>
						<key>default value</key>
						<string></string>
						<key>name</key>
						<string>COMMAND_STRING</string>
						<key>required</key>
						<string>0</string>
						<key>type</key>
						<string>0</string>
						<key>uuid</key>
						<string>3</string>
					</dict>
					<key>4</key>
					<dict>
						<key>default value</key>
						<string>/bin/sh</string>
						<key>name</key>
						<string>shell</string>
						<key>required</key>
						<string>0</string>
						<key>type</key>
						<string>0</string>
						<key>uuid</key>
						<string>4</string>
					</dict>
				</dict>
				<key>conversionLabel</key>
				<integer>0</integer>
				<key>isViewVisible</key>
				<integer>1</integer>
				<key>location</key>
				<string>309.000000:305.000000</string>
				<key>nibPath</key>
				<string>/System/Library/Automator/Run Shell Script.action/Contents/Resources/Base.lproj/main.nib</string>
			</dict>
			<key>isViewVisible</key>
			<integer>1</integer>
		</dict>
	</array>
	<key>connectors</key>
	<dict/>
	<key>workflowMetaData</key>
	<dict>
		<key>applicationBundleIDsByPath</key>
		<dict/>
		<key>applicationPaths</key>
		<array/>
		<key>inputTypeIdentifier</key>
		<string>com.apple.Automator.text</string>
		<key>outputTypeIdentifier</key>
		<string>com.apple.Automator.nothing</string>
		<key>presentationMode</key>
		<integer>11</integer>
		<key>processesInput</key>
		<false/>
		<key>serviceInputTypeIdentifier</key>
		<string>com.apple.Automator.text</string>
		<key>serviceOutputTypeIdentifier</key>
		<string>com.apple.Automator.nothing</string>
		<key>serviceProcessesInput</key>
		<false/>
		<key>systemImageName</key>
		<string>NSActionTemplate</string>
		<key>useAutomaticInputType</key>
		<false/>
		<key>workflowTypeIdentifier</key>
		<string>com.apple.Automator.servicesMenu</string>
	</dict>
</dict>
</plist>
`
