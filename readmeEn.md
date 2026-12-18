<div align="center">

# dsh-short-drama

[简体中文](readme.md) · **English**

**Write a script in DeepSeek Harness and turn it into a series of short episodes with one video model.**

</div>

## Let DeepSeek Harness install the plugin

**1. Open a new chat in DeepSeek Harness Desktop and paste the entire message below.** Choose a language model with access to the terminal and plugin manager.

```text
Please install and enable dsh-short-drama in my current DeepSeek Harness profile.
Repository https://github.com/ldgopy/dsh-short-drama

Use plugin_manager with list_bundles first, following nextOffset until you
find dsh-short-drama or reach the last page. If installed, enable it with
set_bundle if necessary and skip the install steps.
For a fresh install, check for Node.js 24+ and npm. Clone the repository or
extract its ZIP into a new, permanent folder under my home directory.
In the folder containing package.json, run npm ci --include=dev --include=optional
and then npm run setup.
Use the default lightweight mode only.
If both commands succeed, use plugin_manager with install_bundle and set
target to the absolute path of the plugin folder.
Check application and the installed, enabled and error fields in list_bundles.
If active, call dramaStatus with {}. Report the folder, version, diagnostic
results and any restart or recovery steps.
Do not read or request API keys. Do not submit any video generation jobs.
```

**2. Review the installation prompts.** The first setup needs internet access for dependencies, fonts, and about 326 MiB of lightweight resources. If Harness requests a restart, quit it completely and reopen it. Keep the plugin folder and its `node_modules` directory in place.

**3. Verify in a new chat.** Find **Short Drama** (`dsh-short-drama`) in the plugin list, confirm it is enabled, and send this message in a new chat.

> Check whether dramaPlan, dramaProduce and dramaStatus are available in this chat. Call dramaStatus once with {} and report version, localReady, h3Configured and issues. Do not generate video.

A version in the reply confirms that the tool ran. `localReady: true` means FFmpeg, FFprobe, native speech and vision dependencies, lightweight models and the font passed the checks. If it is false, follow `issues` and check again. `h3Configured` indicates whether the settings contain a matching model. The check makes no request to the provider and cannot confirm connectivity or credits. A false value is expected before you [connect your H3 service](#connect-your-video-service). Once configured, [try two shots](#try-two-shots).

> [!TIP]
> **Installation and tool discovery use no video generation credits.** If your chat lacks terminal access or `plugin_manager`, follow the [manual installation steps](#manual-installation).

[Manual installation](#manual-installation) · [Control costs](#control-costs) · [Make a series](#make-a-series) · [Quality modes](#quality-modes) · [FAQ](#faq)

## From script to episode

> Zhou Lan picks up a key at the lost and found. “This is the key I lost.”
>
> She turns over the claim card and pauses. “But the date on it is tomorrow.”

The second shot needs to pick up her movement and keep her face and voice recognizable. **dsh-short-drama** extracts portraits and voice samples from selected takes and supplies them to the video model for later shots. For continuous action, it also looks for a clean frame near the end of the previous shot.

You decide the story, budget, and episodes in chat. The language model in Harness drafts a shot list. The video service generates footage with sound. The plugin checks dialogue and visuals, edits the footage, adds subtitles, mixes audio, and exports each episode locally. **You do not need separate image generation or text-to-speech services.**

| Ask in chat | What happens | Video requests |
| --- | --- | --- |
| “Save the first two episodes and give me the maximum number of takes.” | `dramaPlan` validates the script and returns a plan ID, duration estimates, and request limits. | None |
| “Produce episode 1 only.” | `dramaProduce` runs in the background and reuses existing footage where possible. | New shots and retakes as needed |
| “Show me the finished video and the lines I should listen to.” | `dramaStatus` returns progress, output paths, and review notes. | None |

> [!IMPORTANT]
> Bring a tool-capable language model and a **MiniMax H3-compatible video service**. The plugin includes neither a video model nor service credentials or credits. Local speech recognition, pronunciation checks, and OCR are designed for **Chinese dialogue and captions**. The examples below keep the spoken lines in Mandarin.

## Manual installation

### 1. Check prerequisites

| Component | Requirement |
| --- | --- |
| DeepSeek Harness | `>=0.3.0-rc.2 <0.4.0`. The commands below use the `desktop` profile. |
| Node.js and npm | Node.js 24 or later with npm |
| Video service | Local or cloud H3 endpoint supporting sound, image references, and voice references |
| Local processing | CPU by default, about 326 MiB of lightweight resources. Python is required only for high quality. |

The Desktop 0.3.0-rc.3 host was tested on Windows x64. Optional FFmpeg packages are also available for macOS arm64 and Linux x64. Desktop integration on those platforms remains unverified. For a CPU-only Linux install, run `export ONNXRUNTIME_NODE_INSTALL=skip` first to skip the extra CUDA download.

### 2. Build and link the plugin

Clone this repository or choose **Code → Download ZIP** on GitHub and extract it. Save the source in a permanent location. Open a terminal in the directory containing `package.json` and run these commands in order.

```sh
npm ci --include=dev --include=optional
npm run setup
```

Setup compiles the plugin, checks FFmpeg, FFprobe and native dependencies, then downloads and verifies the lightweight models and Chinese font. If a download stops, run `npm run setup` again to resume. To check tool activation before downloading models, use `npm run build` for the second step and run `npm run setup` before production.

**Open Desktop once to initialize its profile. Quit it completely, including the tray process.** Use the [CLI bundled with Desktop](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/desktop/README.md) to manage its profile. On Windows, open PowerShell in the plugin folder and enter the full path to `resources/runtime/cli/bin/dsh.cmd` inside the installation when prompted.

```powershell
$cli = Read-Host "Enter the full path to Desktop's dsh.cmd"
& $cli plugin --profile desktop add "$PWD" --offline
& $cli plugin --profile desktop list
```

If the bundled `dsh` is on PATH, use the following commands directly. On macOS or Linux, you can also substitute the full path to Desktop's `runtime/cli/bin/dsh`.

```sh
dsh plugin --profile desktop add "$PWD" --offline
dsh plugin --profile desktop list
```

The list should show `dsh-short-drama` linked to your local folder. **Keep the folder, `lib` and `node_modules` in place.** Reopen Desktop and run the check in step 3 above. Use `--offline` only for the local add command. The GitHub repository excludes build output, so point the plugin manager at your compiled local folder.

## Connect your video service

After a manual install, start Harness again. Open **Settings → Models → Custom Model API**. If you already have an H3 provider, check these fields.

| Setting | Value |
| --- | --- |
| Provider ID | The identifier you assigned to your video provider in Harness |
| API base URL | Your H3 service base URL ending in `/v1`. The plugin reads this from Harness and has no preset host or port. |
| Model ID | `MiniMaxAI/MiniMax-H3` or `MiniMax-H3`, exactly as advertised by the service |
| API key | If required, enter it in Harness settings. Keep it out of chat and source files. |

Use the OpenAI Chat Completions configuration for model discovery or enter the model ID manually. **Keep the chat on a tool-capable language model.** The plugin calls the video API separately.

Local service is the default. If multiple providers match, specify the provider and model IDs in chat. For a public endpoint, use HTTPS and explicitly request the cloud video service when planning.

## Try two shots

Send the following messages in order. The first step saves a plan without submitting footage.

**1. Plan the shots and check the budget.**

> Use dramaPlan to save one vertical mystery episode called 《明日失物》. Plan only. Use two shots of six seconds each and disable retakes. Keep the dialogue in Mandarin exactly as written.
>
> Shot 1. A lost and found on a rainy night. Zhou Lan wears a dark green coat, alone in a frontal close-up. She picks up a key and quietly says “这把钥匙是我丢的。”
>
> Shot 2. Continue the action with the same clothes, voice, and lighting. She flips the claim card over, pauses for two seconds, and says “可上面写的，是明天。” Hold on her face.
>
> Return the plan ID, expected duration, and maximum number of video requests.

Look for `planId`, `quality: "light"`, and `submitted: false`. The two shots plus a two-second title card give an estimate of **14 seconds** before editing. With retakes disabled, the plan allows **up to two video requests**. Actual duration depends on the footage and edits.

**2. Start production when the budget looks right.**

> Produce episode 1 using that plan ID. When it finishes, give me the MP4 link and separate automatic fixes from items I should review.

**3. Review the result.**

> Use dramaStatus to show new requests and reused takes. List the dialogue that needs review in playback order, with timestamps in the finished video.

## Control costs

The retake limit is saved with the plan. The default is one retake per shot. **Check `maxVideoRequests` before starting production.**

| Request | Retakes per shot | Maximum requests for 10 shots |
| --- | ---: | ---: |
| “Disable retakes. Use local editing only after each shot.” | 0 | 10 |
| “Use the defaults.” | 1 | 20 |
| “Allow up to two retakes per shot.” | 2 | 30 |

These limits assume no reuse. After production, `videoRequests.queued` counts newly queued generation requests, while `videoRequests.reused` counts reused tasks or clips. Providers may charge by duration or other factors. Check the provider's bill for actual costs.

```mermaid
flowchart TD
    A[Current shot] --> B{Matching footage or job?}
    B -->|Yes| C[Reuse footage or wait for the job]
    B -->|No| D[Submit a video request]
    C --> E[Check dialogue, visuals and frame timing locally]
    D --> E
    E --> F{Retake needed and within budget?}
    F -->|Yes| G[Prepare the next take]
    G --> B
    F -->|No| H[Select a take and extract references]
```

- **Reuse footage.** Resuming the same plan keeps completed shots. Edits to the title, retake budget, or other episodes can still reuse footage when the service, model, episode, shot position, take number, and generation parameters match. Changes to dialogue, duration, images, or voices may require a new take and affect later shots.
- **Repair locally.** The editor can mute isolated extra speech and trim frozen edges or brief flash frames without dialogue. If a stray introduction runs into the first scripted line, it checks the opening words, character timestamps, and an audible pause before separating them. Muting also silences ambient sound.
- **Flag uncertain readings.** Minor homophone differences can keep the scripted subtitles and receive a listening note. Changed numbers or negatives, missing lines, mixed speech, pronunciation errors, long frame gaps, and strong signs of face or voice drift may trigger a retake.
- **Avoid duplicate captions.** When several frames establish a subtitle position, OCR checks that area again for missed text. Captions matching the script and timing stay in place. New captions can move to avoid other text. Uncertain frames remain in the review report.

For a documentary or single narrator, put only the spoken text in `lines`, describe the voice in `cast[].voice`, and keep visual directions concise. The plugin separates narration and visual instructions in the prompt. It prefers punctuation when splitting captions and adjusts line breaks and font size for long titles.

## Make a series

| Goal | Example request |
| --- | --- |
| Produce in stages | “Save a three-episode plan. Produce the first episode and wait for my approval before the others.” |
| Continue a plan | “Use the existing plan ID to make episodes 2 and 3. Export them separately.” |
| Add an episode | “Create a new plan for episode 4 with the last plan ID as continueFrom. Reuse Zhou Lan’s appearance and voice.” |
| Recover from interruption | “Check the original plan, then resume with the same plan ID and episode numbers.” |
| Request high quality | “Plan and produce a new episode in high-quality mode. Pay attention to voices, clothing, and continuity.” |

**Build references into the story.** Introduce a recurring character with a clear solo close-up and at least 1.2 seconds of isolated speech. Show recurring props in a close-up without people. For continuous action in one scene, set `followPrevious: true` on the next shot. Omit it at scene changes.

A plan supports up to 30 episodes, each with up to 100 shots lasting 4–15 seconds. Each shot accepts up to 9 image references and 3 voices. Cross-plan continuity uses references already extracted for characters and objects with matching names. Keep the names, provider, service address, and model ID consistent.

## Quality modes

**Lightweight mode is the default** for new plans, including those using `continueFrom`. Request `high` explicitly when creating a plan. Resuming the same plan or producing it in batches preserves its saved mode.

| Check | Lightweight `light` | High quality `high` |
| --- | --- | --- |
| Chinese speech and timing | SenseVoice INT8 with character timestamps | Qwen3-ASR-0.6B + Qwen3-ForcedAligner-0.6B |
| On-screen text | PP-OCRv6 Tiny | PP-OCRv6 Small |
| Faces | YuNet + SFace | YuNet + SFace with front, left, and right references |
| Speech detection and voice matching | Silero VAD + CAM++ | Silero VAD + CAM++ |
| Scenes, props, and continuity | MobileNetV2 | Quantized DINOv2 Small with clothing checks |
| Editing, frame timing, and decoding | FFmpeg | FFmpeg |

Both modes use the same video service. The local checks may select different takes and references for later shots. High quality uses more memory and processing time. Accents, Chinese characters with multiple readings, profile views, and overlapping dialogue can still cause errors.

<details>
<summary>Install high-quality resources</summary>

Install 64-bit Python, preferably 3.12. The default executable is `python` on Windows and `python3` elsewhere. Set `DRAMA_PYTHON` to choose a different interpreter. Run the following in the plugin directory.

```sh
npm run setup -- --high
```

This also installs the lightweight resources. Allow about 3.84 GiB for both sets of resources, plus space for the virtual environment, PyTorch, and caches. The first setup uses pip and requires internet access. The environment lives in `qwenEnv` under the user data directory. If required resources are missing, production stops before submitting video jobs.

</details>

## Output and review

Each episode exports as **720 × 1280 · 9:16 · 24 fps · H.264 + AAC** with a title card, subtitles, and loudness adjustment. The plugin decodes the finished file to check frame count, duration, and audio/video length differences.

| File | Contents |
| --- | --- |
| `final.mp4` | Finished vertical episode |
| `captions.ass` | Title and added dialogue subtitles. Preserved captions already in the footage are omitted. |
| `plan.json` | Shot sources and editing timeline for this export |
| `export.json` | Decoding, loudness, frame timing, and review results |

If the status reads “已导出，待复核” (exported, review needed), start with `review`. Use `listenAt` to jump to **timestamps in the finished video**. The field `heard` contains the transcription and `caption` contains the matching script text. The `voiceChecks` field uses **source clip timestamps** and similarity scores. Those scores are not accuracy percentages. Consecutive visual warnings of the same kind in a segment are grouped into time ranges. Check faces, voices, lip sync, and action continuity before publishing.

### Data and privacy

The default data folder is `.dshShortDrama` under your home directory. Finished episodes go in `output/`. The job database, source footage, and references live in `data/`. To use a different drive, set `DRAMA_HOME` to the same absolute path during setup and when launching Harness.

The language model processes the chat and script. The selected video service receives prompts, reference images, and voice samples. Speech recognition, visual checks, and editing run locally. Use footage and voices you have permission to process. Review scripts, file paths, and personal information in logs and reports before sharing them.

## FAQ

<details>
<summary>Why can I chat but not generate video?</summary>

Check that the model list includes `MiniMaxAI/MiniMax-H3` or `MiniMax-H3`. The plugin treats localhost, loopback addresses, private IPs, and shared carrier addresses as local. Other hostnames are treated as cloud services. Use the private IP for an internal hostname if needed. Cloud providers require HTTPS and an explicit `cloud` request at planning time.

The video service must support the following endpoints, `t2va`, `ref2va`, image and audio data URIs, and video output with sound. See the [H3 adapter](src/h3.ts) for the request format.

```http
POST /v1/videos
GET /v1/videos/{id}
GET /v1/videos/{id}/content
```

</details>

<details>
<summary>How do I resume a download or fix missing Node.js or FFmpeg?</summary>

- **Resources.** Run the same setup command again. The installer verifies downloads with SHA-256 and resumes incomplete files. For a mirror, set `DRAMA_MODEL_BASE` to an HTTPS URL supporting HTTP Range and preserve the relative paths in the [resource list](src/resources.ts).
- **Node.js.** Building requires Node.js 24+. At runtime the plugin uses Desktop's Node environment by default. If you set `DRAMA_NODE`, check that it points to a valid Node.js 24+ executable or remove it and restart Desktop.
- **FFmpeg.** Keep npm optional dependencies enabled. Alternatively, install FFmpeg with libass and libx264 plus FFprobe. Add both to PATH or set `DRAMA_FFMPEG` and `DRAMA_FFPROBE` individually.

</details>

<details>
<summary>Will stopping or resuming a job charge me twice?</summary>

Stopping a background job prevents later shots from being submitted. Requests already received by the service may still complete and incur charges. Check the original plan before resuming. If submission status is unknown, verify the remote job ID with the provider and supply the matching `jobId` and `remoteId` through `dramaProduce.attach`. The plugin does not automatically resubmit an uncertain request.

If polling repeatedly returns HTTP 404, check the address, account, and provider's job history. A normal resume polls the existing job. Only after confirming the job was lost and explicitly accepting another charge should you pass the episode's `replaceLost` object from `dramaStatus` unchanged to `dramaProduce`. The plugin checks both IDs and polls again. If the original job has recovered, it continues that job. **An authorized replacement can exceed the original request limit.** For new plans, `videoRequests.queued` includes replacements and `videoRequests.replacements` counts them separately.

</details>

<details>
<summary>How do I update or uninstall the plugin?</summary>

Quit Harness, update the source in its original folder, run `npm ci` and the appropriate setup command, then restart. If you moved the folder, add the plugin again from its new location.

Quit Desktop and use its bundled CLI to remove the plugin. On Windows you can run `& $cli plugin --profile desktop remove dsh-short-drama` in the previous PowerShell window. User data and exported episodes remain on disk.

```sh
dsh plugin --profile desktop remove dsh-short-drama
```

</details>

## Development and resources

The [tool entry point](src/index.ts) registers the [tool contracts](src/contract.ts) and launches a [child process](src/bridge.ts) for [diagnostics](src/diagnostics.ts), [plans](src/plans.ts), [status](src/status.ts) or [production](src/production.ts). The [storage module](src/storage.ts) owns SQLite tables and transactions. Production connects the [job queue](src/jobs.ts), [local checks](src/review.ts), [take selection and editing](src/edit.ts), and [final rendering](src/render.ts).

```sh
npm run typecheck
npm test
npm run test:desktop -- "full path to the Desktop executable"
npm run test:desktop -- "full path to the Desktop executable" --render
```

`npm test` runs without Desktop or downloaded models. The last two commands use an installed copy of Desktop (`DeepSeek Harness.exe` on Windows). They launch the bundled host in a temporary profile, test installation through the plugin manager, restart the host, run tools in a session and check that missing resources block production. Run `npm run setup` before using `--render`. It copies the lightweight resources, serves a test clip from a local mock H3 server and checks export, decoding and reuse. These tests leave your regular profile untouched and use no video credits.

Third-party models and fonts download during setup. See the [resource list](src/resources.ts) for sources and checksums and the [lockfile](package-lock.json) for dependency versions. Review each project's terms before using or redistributing its assets.

- **Speech and text**  [SenseVoice](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09) · [Silero VAD](https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models) · [CAM++](https://huggingface.co/csukuangfj/speaker-embedding-models) · [Qwen3-ASR and ForcedAligner](https://github.com/QwenLM/Qwen3-ASR) · [pinyin-pro](https://github.com/zh-lx/pinyin-pro)
- **Vision**  [OpenCV Zoo](https://github.com/opencv/opencv_zoo) · [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) · [MobileNetV2](https://huggingface.co/onnxmodelzoo/mobilenetv2-12) · [DINOv2 Small](https://huggingface.co/onnx-community/dinov2-small)
- **Fonts and editing**  [Noto CJK](https://github.com/notofonts/noto-cjk) · [Jellyfin FFmpeg](https://github.com/jellyfin/jellyfin-ffmpeg)

## License

This project is licensed under the [Apache License 2.0](license.txt) (`Apache-2.0`). Third-party dependencies, model weights, and fonts retain their own licenses.
