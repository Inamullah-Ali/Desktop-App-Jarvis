# React + TypeScript + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

## Google sign-in in Electron

Google sign-in opens the operating system's default browser and returns to the app through a short-lived localhost callback. To configure it:

1. In the Google Cloud project linked to Firebase, create an OAuth client ID with application type **Desktop app**.
2. Add the client ID to the project-root `.env` file:

  ```env
  VITE_GOOGLE_DESKTOP_CLIENT_ID=your-desktop-client-id.apps.googleusercontent.com
  ```

3. Keep Google enabled in Firebase Authentication and restart the Vite/Electron app after editing `.env`.

If the Google token endpoint explicitly reports that `client_secret` is missing, add the generated Desktop client secret to the same local `.env` file as `GOOGLE_DESKTOP_CLIENT_SECRET=...`. Electron's main process reads it; it is not exposed to the renderer. Do not commit it. Desktop OAuth clients are public clients, so do not treat this value as confidential in a distributed app.

If the Google consent screen is in testing mode, add the account you're signing in with as a test user.

## Account-scoped desktop data

Desktop settings (including API keys, assistant details, and voice profiles), memory, and download history are stored separately under Electron's per-user application data directory at `accounts/<Firebase UID>/`. The complete account chat history and remembered facts are saved locally in that account's `Brain/long_term.json`. Facts sync to Firestore's `brains/<Firebase UID>` document, while each chat message syncs to the `messages` collection; missed local messages are uploaded when the account signs in again. This lets a new PC restore cloud data after sign-in, and the Memory Panel can export/import the Brain JSON backup for recovery or moving it to a different account. Copy the local JSON file or export a backup to preserve it independently of the account. Data saved by older versions in the project `config/` directory or the unscoped `Brain/long_term.json` file is left untouched and is not imported automatically.

## Gemini API configurations

Open **Settings → Gemini API Configurations** to add multiple user-authorized AI Studio keys with optional account and project labels. Adding a key does not activate it; use **Test** to make a small generation request and **Set active** to select the configuration used by Gemini text/Live and ECC. Activating a configuration stops any current Live session so the next session uses the selected key. ECC reads the active key again between model requests. An in-flight API request may still finish using the key it started with.

Gemini and OpenAI API keys are encrypted at rest using Electron `safeStorage` backed by the operating system. The renderer never retrieves saved keys, and settings show only labels and sanitized connection/test status. Existing plaintext keys are migrated to encrypted storage when a signed-in account is loaded and secure storage is available. If secure storage is unavailable, the app refuses to read or save API keys rather than silently storing them in plaintext. Quota, service availability, timeout, invalid-key, and permission/billing test failures are shown without the credential. Jarvis does not automatically rotate accounts or keys to work around provider limits, and AI Studio labels are user-supplied descriptions rather than verified account metadata. The test indicates whether a small request currently succeeds; it does not report remaining quota.

## Gemini Live voice chat

The Electron app's **Live Chat** control streams mono 16 kHz PCM microphone audio to Gemini Live and plays mono 24 kHz PCM responses. It uses the selected Gemini voice and the same registered Jarvis tools as text chat. Microphone capture and audio playback use the browser audio engine with echo cancellation and noise suppression enabled; Live speech detection is tuned to be less sensitive to background audio so music is less likely to interrupt a reply. Allow microphone access when prompted. If a live connection drops after a user utterance is transcribed, the app falls back to the existing text chat and Gemini TTS reply path.

For regular text chat, **Capture screen** opens the screen picker and **Take camera photo** requests camera permission; the selected still is sent to Gemini only when you send your message. Live Chat waits for account memory/history restoration before connecting, receives the saved Brain facts and previous conversation as context, and saves its transcripts to both the local Brain JSON and Firestore. During Live Chat, separate screen and camera access toggles let Gemini request a short burst of three fresh frames, one second apart, when useful, including to verify a desktop task. Those frames are attached directly to the Live function response so Gemini can inspect and describe them in the same turn. Camera captures are for relevant visual context, not continuous monitoring. Live Chat screen access, continuous screen sharing, and mobile screen mirroring automatically use the primary display without showing the screen picker; camera access still uses the operating-system permission prompt on first capture. The app shows each request and the last frame in the burst. Permissions reset when Live Chat ends, and turning a toggle off revokes access immediately. The **Capture screen** action retains the screen picker.

Live Chat prefers Gemini 3.8 Live and falls back to older supported Live API models if the configured API key cannot use it. Text chat prefers Gemini 3.8 Flash; audio transcription prefers Gemini 3.5 Transcribe, and text-to-speech prefers Gemini 3.8 Flash TTS, each with older-model fallbacks. Deep Research is available to text chat for explicit research requests or questions that need multi-step, multi-source synthesis; quick facts and current lookups continue to use the regular search tools. Deep Research can take several minutes and sends the research query to Gemini's Interactions API.

## Semantic desktop UI automation

Complex desktop UI interactions use Tarsier's MCP server and Windows UI Automation instead of screenshot-based coordinate guesses. Install Python and Tarsier with `py -m pip install -r requirements-tarsier.txt`; Jarvice starts the MCP server on demand using `python -m tarsier.mcp.server`. If the Python executable that has Tarsier installed is not available as `python`, set `TARSIER_PYTHON` to its full executable path before launching Jarvice.

Use `get_ui_tree` to fetch a fresh YAML accessibility tree, then `click_element` or `type_into_element` with the exact role and name shown there. The UI tree is never cached. Screenshot-based `inspect_screen` coordinate lookup is reserved for windows where Tarsier explicitly returns an empty tree. Opening apps and simple operating-system tasks continue to use their direct tools.

## Software installation

The `install_software` tool installs exact package IDs through winget or Microsoft Store (Store requests can also resolve by package name), or downloads an HTTPS installer from the vendor into the operating-system temporary folder and runs it. Download progress appears in the chat download bar; installer files are removed after successful silent installation or when an interactive installer exits. If silent installer switches are unsupported, the normal setup window is launched for the user to finish. URL downloads accept only common Windows installer formats and are limited to 1 GB. `electron-dl` is not used because this project targets Electron 30; the app streams HTTPS downloads in the main process without adding a dependency.

## ECC software development employee

ECC coding and project package-install requests now run as background agent tasks: Gemini immediately acknowledges that work has started, while the desktop agent activity panel receives live status updates. Use `cancel_agent_task` when the user asks to stop work or replaces a running request; cancellation aborts the model request and terminates the project command process tree. Cancellation does not roll back file changes made before the stop. When ECC finishes or is cancelled, a completion event is sent to the renderer and an active Gemini Live session can check the saved ECC report/status and notify the user. Use `get_ecc_task_status` to check progress or retrieve the actual completion report; task startup is not task completion.

Gemini Live remains Jarvis's conversational Boss. For coding requests, it delegates to the ECC Software Development Employee through an in-process bridge that uses Jarvis's existing Gemini SDK and active Gemini API configuration; Gemini CLI is neither started nor required. The bridge loads the checked-in ECC planning, TDD, verification, task-relevant skill/rule, and reviewer documents and applies them in distinct planning (read-only), implementation, and review (read-only) phases. The completion report records the loaded documents, changed files, check outcomes, reviewed files, and any remaining findings.

ECC's repository documents Gemini support as an experimental/minimal instruction adapter, and its Gemini-specific file targets Gemini CLI. There is no verified programmatic ECC agent runtime for Jarvis's direct Gemini API integration, so Jarvis does not claim to launch ECC's native agents. Instead, it applies the actual ECC Markdown workflows through its own constrained Gemini API worker and reports that distinction in each task result.

Gemini uses the exact project path from the conversation when available. If the user names a folder, Jarvis resolves one exact match in Desktop, Documents, Downloads, or the home folder without opening another picker; it remembers the last authorized folder separately per signed-in account for the current app session. If no folder can be identified, it reports that clearly rather than repeatedly opening a picker or pretending the path is known. ECC can read and create/update files only inside the authorized folder; credential files, dependency/build/VCS directories, symbolic links, and deletion are blocked. Existing file edits require the exact SHA-256 from the read step. ECC automatically runs supported dependency, scaffold, development, test, and build commands from supported package managers/toolchains (npm/npx, pnpm/yarn, Python, Java/Maven/Gradle, Go, Rust, .NET, Flutter, and others), without a native per-command approval dialog. Commands run from the authorized folder; shell chaining, global installs, and explicit paths outside it are rejected. Package scripts are not OS-sandboxed and may run with the user's account permissions, so automatic execution should be used only with projects and dependencies the user trusts. Commands that remove or overwrite project data must be explicitly requested by the user. For a new React web app in an empty authorized folder, ECC uses the Vite React TypeScript scaffold and runs `npm install` automatically; it should not manually recreate the generated setup files. Expo React Native scaffolding is also supported only in an empty authorized folder. The implementation phase allows up to 24 tool rounds; planning and review are separately bounded read-only phases, and one targeted correction/re-review can follow concrete findings. Live Chat can query the latest task status, report, and checks for the signed-in user during the current app session. Live Chat shows an ECC activity panel with current actions, the file being written, and a redacted, bounded code preview. Clicking the panel opens the original request and the running activity/code-preview timeline. Gemini is instructed to announce the handoff and proactively report the result in the user's language. If Gemini Live cannot deliver a completed report, a Gemini text fallback receives that report and summarizes it without rerunning code tools. Ordinary desktop tasks continue to use Jarvis's existing tools without starting ECC.

ECC's `AGENTS.md`, agent instructions, skill documents, and rule documents are included in packaged builds. Keep the existing checkout at `employees/ECC/`; no additional ECC clone, Gemini CLI installation, or separate API credential is required.

To verify locally, start Jarvis with `npm run dev`, configure the Gemini API key, and start **Live Chat**. Ask Jarvis to add a small page to a uniquely named folder such as `Testing Coding`; it should resolve the folder without asking you to select it again, and the ECC live panel should show task progress and code previews. If multiple matching folders exist, specify the full path. Supported test/build commands run automatically without confirmation; review the reported command outcomes afterward. Gemini should speak the ECC report, including actual check outcomes. Asking for an ordinary task such as the time should continue to use Jarvis's normal tools without starting ECC.

## File and USB operations

The assistant can create and edit text files, organize files and folders under the signed-in user's home directory, move items to the Windows Recycle Bin, and list or restore Recycle Bin items. USB disks are detected separately; the assistant can list them and copy or move files between the home directory and a detected USB volume. Cross-volume moves use a staged copy and remove the source only after the copy succeeds. Existing destination files are not overwritten.

When copying data to a detected USB drive, Jarvice checks that it is writable first. If repair is needed, Windows may show a UAC prompt: disk-level read-only status is checked/cleared, and NTFS permissions are granted only to the signed-in user. FAT32/exFAT permissions are not changed. Copy normally runs without elevation, revalidates the USB device, refuses to overwrite an existing destination, and can be undone; Windows access-denied errors can trigger an elevated retry. Hardware write protection or device policy can still prevent writing.

Before writing to a detected removable drive, Jarvice checks the machine-wide `Deny_Write` and `Deny_All` removable-storage policies. If a blocking value is found, it uses Windows elevation before removing it; Windows UAC settings determine whether a prompt appears, and centrally managed Group Policy may restore the value later. Drive-root moves use elevation, and other move/copy operations retry with elevation only after a normal write is denied.

Elevated operations are launched with hidden PowerShell `Start-Process -Verb RunAs` and waited on until they finish. Windows determines whether a UAC prompt is shown according to its settings. On launch failure, Chat reports the error and offers a **Restart as Administrator** button.

The Chat header's **Show AI Terminal** toggle reveals an interactive PowerShell session backed by `node-pty` and xterm. Click inside it to type commands; the validated AI drive-root move tool writes into that same session. Use **Clear** to clear the display. The Windows package includes node-pty's native prebuilds unpacked from ASAR; `npm run rebuild:electron` rebuilds node-pty from source and requires the Visual Studio C++ Spectre-mitigated libraries. Windows builds request administrator execution. For development, run `npm run dev:admin` to start the Vite/Electron development process elevated.

Windows startup is opt-in in Settings under **Start with Windows (Admin Mode)**. Enabling it registers the `JarvisAutoStart` Task Scheduler task for the current Windows account only, with the highest run level; it does not create an all-users task or enable itself during installation. At logon the app starts hidden with a system-tray menu to show or quit it. Auto-start can be disabled again from the same setting. This requires the installed Windows app and administrator rights.

When a text-chat or Live Chat task changes files or controls desktop apps, Jarvice minimizes all currently open windows once, records each tool result in the chat activity list, and restores its own window only after the whole task turn ends. Folder windows can be closed by exact path, and opened file windows by path or visible title. A folder explicitly requested in VS Code is opened with the VS Code executable and exact folder path; ordinary folder-open requests continue to use File Explorer. Desktop actions run before Jarvice gives one concise spoken confirmation, avoiding speculative and repeated progress replies. WhatsApp automation waits for its window to load and closes WhatsApp after attempting to send the requested message.

Playing or opening a local media file keeps Jarvice minimized while media is open. Users can also ask Jarvice to minimize itself; that state persists until they ask it to maximize/restore.

Emptying the Recycle Bin and formatting a USB volume require a separate exact confirmation phrase generated by the app. Formatting is limited to detected USB devices and supports exFAT, NTFS, or FAT32. Formatting permanently erases the selected volume; do not confirm unless the displayed drive letter, volume label, and capacity are correct. These operations currently require Windows and may require administrator permission.

## Office documents and browser controls

The assistant can create PDF, Word (`.docx`), and Excel (`.xlsx`) documents in the supported home folders. PDF and Word content is plain text; Excel content can be JSON rows (for example `[["Name","Amount"],["Tea",20]]`) or CSV/TSV. Existing files are not overwritten by document creation. Creating a file with a `.pdf`, `.docx`, or `.xlsx` extension also routes through the matching document generator rather than writing plain text with an office extension.

On Windows, screen capture opens a native screen-choice dialog from the trusted desktop window. Only the screen the user selects can be captured; cancelling the dialog denies capture. Camera access uses the normal operating-system permission prompt. Gemini-initiated captures are limited to three frames per tool request and only available while the corresponding Live Chat toggle is on.

`browser_control` manages tabs in the Jarvis-managed Chrome profile: list tabs, open or navigate to an HTTP(S) URL, go back/forward, reload, close a tab, or read page text. It does not click page buttons or make purchases. Search and YouTube tools remain separate. Chrome starts with a dedicated Jarvis profile and a loopback-only debugging connection; this does not control an already-running everyday Chrome profile.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react/README.md) uses [Babel](https://babeljs.io/) for Fast Refresh
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react-swc) uses [SWC](https://swc.rs/) for Fast Refresh

## Expanding the ESLint configuration

If you are developing a production application, we recommend updating the configuration to enable type aware lint rules:

- Configure the top-level `parserOptions` property like this:

```js
export default {
  // other rules...
  parserOptions: {
    ecmaVersion: 'latest',
    sourceType: 'module',
    project: ['./tsconfig.json', './tsconfig.node.json'],
    tsconfigRootDir: __dirname,
  },
}
```

- Replace `plugin:@typescript-eslint/recommended` to `plugin:@typescript-eslint/recommended-type-checked` or `plugin:@typescript-eslint/strict-type-checked`
- Optionally add `plugin:@typescript-eslint/stylistic-type-checked`
- Install [eslint-plugin-react](https://github.com/jsx-eslint/eslint-plugin-react) and add `plugin:react/recommended` & `plugin:react/jsx-runtime` to the `extends` list
