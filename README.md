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

## Gemini Live voice chat

The Electron app's **Live Chat** control streams mono 16 kHz PCM microphone audio to Gemini Live and plays mono 24 kHz PCM responses. It uses the selected Gemini voice and the same registered Jarvis tools as text chat. Microphone capture and audio playback use the browser audio engine with echo cancellation and noise suppression enabled; Live speech detection is tuned to be less sensitive to background audio so music is less likely to interrupt a reply. Allow microphone access when prompted. If a live connection drops after a user utterance is transcribed, the app falls back to the existing text chat and Gemini TTS reply path.

For regular text chat, **Capture screen** opens the screen picker and **Take camera photo** requests camera permission; the selected still is sent to Gemini only when you send your message. Live Chat waits for account memory/history restoration before connecting, receives the saved Brain facts and previous conversation as context, and saves its transcripts to both the local Brain JSON and Firestore. During Live Chat, separate screen and camera access toggles let Gemini request a short burst of three fresh frames, one second apart, when useful, including to verify a desktop task. Those frames are attached directly to the Live function response so Gemini can inspect and describe them in the same turn. Camera captures are for relevant visual context, not continuous monitoring. Live Chat screen access, continuous screen sharing, and mobile screen mirroring automatically use the primary display without showing the screen picker; camera access still uses the operating-system permission prompt on first capture. The app shows each request and the last frame in the burst. Permissions reset when Live Chat ends, and turning a toggle off revokes access immediately. The **Capture screen** action retains the screen picker.

Live Chat prefers Gemini 3.8 Live and falls back to older supported Live API models if the configured API key cannot use it. Text chat prefers Gemini 3.8 Flash; audio transcription prefers Gemini 3.5 Transcribe, and text-to-speech prefers Gemini 3.8 Flash TTS, each with older-model fallbacks. Deep Research is available to text chat for explicit research requests or questions that need multi-step, multi-source synthesis; quick facts and current lookups continue to use the regular search tools. Deep Research can take several minutes and sends the research query to Gemini's Interactions API.

## File and USB operations

The assistant can create and edit text files, organize files and folders under the signed-in user's home directory, move items to the Windows Recycle Bin, and list or restore Recycle Bin items. USB disks are detected separately; the assistant can list them and copy or move files between the home directory and a detected USB volume. Cross-volume moves use a staged copy and remove the source only after the copy succeeds. Existing destination files are not overwritten.

When a text-chat or Live Chat task changes files or controls desktop apps, Jarvice minimizes all currently open windows once, records each tool result in the chat activity list, and restores its own window only after the whole task turn ends. Folder windows can be closed by exact path, and opened file windows by path or visible title. WhatsApp automation waits for its window to load and closes WhatsApp after attempting to send the requested message.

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
