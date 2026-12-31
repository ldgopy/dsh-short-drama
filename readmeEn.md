<div align="center">

# dsh-short-drama

[简体中文](readme.md) · **English**

**Plan shots in DeepSeek Harness and film a short drama series with MiniMax H3.**

[![Two shots from The Postmark play side by side with the episode title card between them.](https://raw.githubusercontent.com/ldgopy/dsh-short-drama/main/docs/demo/postmark.webp)](https://cdn.jsdelivr.net/gh/ldgopy/dsh-short-drama@0c1400f52514cfdb88325e0a64b87bb6220b09b5/docs/demo/postmark.mp4)

**Letters from the Alley · Episode 1 · The Postmark** · [Watch with sound (15 s)](https://cdn.jsdelivr.net/gh/ldgopy/dsh-short-drama@0c1400f52514cfdb88325e0a64b87bb6220b09b5/docs/demo/postmark.mp4) · [Download MP4](https://raw.githubusercontent.com/ldgopy/dsh-short-drama/main/docs/demo/postmark.mp4) · [Install](#quick-start) · [Try two shots](#try-two-shots)

</div>

The plugin exported this AI-generated episode. The preview plays both shots together so you can compare Lin Qiu’s hair clip, sweater and window light. Open the MP4 to hear the two lines in sequence in Mandarin.

> **Version check**　[Rehearsal, preflight and selective reshoots](#rehearsal-and-selective-reshoots) require 0.5.0 or later. The GitHub branch can be ahead of npm. Check the installed version with `dramaStatus({})`.

## Quick start

Open **Plugins** in DeepSeek Harness Desktop, enter the following npm package name and confirm installation.

```text
dsh-short-drama@latest
```

You can also ask a Harness assistant with access to the plugin manager.

> Use plugin_manager to install and enable the npm package dsh-short-drama@latest in this profile. If installed, check that it is enabled. Once active, run dramaStatus with empty arguments and report the version and runtime status. Do not submit any video jobs.

If prompted, quit and reopen Harness. Ask the assistant to run `dramaStatus({})` in a new conversation. A version number and `runtimeReady: true` confirm that Harness loaded the plugin and the local processing dependencies are available.

- The first production job automatically prepares about 326 MiB of lightweight models and fonts. Until then, `localReady` can be `false`. To prepare them ahead of time, ask the assistant to run `dramaSetup({})`, wait for completion and repeat the check.
- `h3Configured` reports whether a matching model is configured. [Connect your video service](#connect-your-video-service) before [trying two shots](#try-two-shots).
- Installation, diagnostics and resource preparation use no video credits. Harness manages the package and its dependencies.

[Command line installation](#command-line-installation) · [Control costs](#control-costs) · [Casting](#casting) · [Make a series](#make-a-series) · [Quality modes](#quality-modes) · [FAQ](#faq)

## From script to episode

> Rain taps against the window. Lin Qiu puts down the envelope. “I wrote this letter.”
>
> She looks at the postmark. “But I hadn’t been born yet.”

The second shot needs to pick up her movement and keep her face and voice recognizable. **dsh-short-drama** extracts portraits and voice samples from selected takes and supplies them to the video model for later shots. For continuous action, it also looks for a clean frame near the end of the previous shot.

You decide the story, budget, and episodes in chat. The language model in Harness drafts a shot list. The video service generates footage with sound. The plugin checks dialogue and visuals, edits the footage, adds subtitles, mixes audio, and exports each episode locally. **You do not need separate image generation or text-to-speech services.**

| Ask in chat | What happens | Video requests |
| --- | --- | --- |
| “Save the first two episodes and give me the maximum number of takes.” | `dramaPlan` validates the script and returns a plan ID, duration estimates, and request limits. | None |
| “Read the script and flag long lines.” | `dramaRehearse` creates a local storyboard. | None |
| “Show the budget for episode 1.” | `dramaPreflight` lists the model, outgoing files and generation limits. | None |
| “I approve this sheet. Produce episode 1 only.” | `dramaProduce` runs in the background and reuses existing footage where possible. | New shots and retakes as needed |
| “Show me the finished video and the lines I should listen to.” | `dramaStatus` returns progress, output paths, and review notes. | None |
| “The disk is nearly full. How much can I reclaim?” | `dramaCleanup` reports directory usage and reclaimable bytes, and deletes only after confirmation. | None |

> [!IMPORTANT]
> Bring a tool-capable language model and a **MiniMax H3-compatible video service**. The plugin includes neither a video model nor service credentials or credits. Local speech recognition, pronunciation checks, and OCR are designed for **Chinese dialogue and captions**. The examples below keep the spoken lines in Mandarin.

## Rehearsal and selective reshoots

**Rehearse locally.** Give `dramaRehearse` either a saved `planId` or a standalone `script`. A standalone read needs no H3 configuration and ignores actor import paths. Open `page` and click 全剧播放. The board uses optional `stills` for each shot, saved references, or a blocking sketch and text. Stills are for rehearsal only. Choose `calm`, `suspense` or `off` for the temporary score. The browser uses local Chinese voices when available and timed captions otherwise. `overrun` estimates dialogue length. The player reports actual speech time separately. Keep these pages private because they contain script text and local file links.

**Review each batch.** Ask for `dramaPreflight` before production, casting, recovery or a reshoot. Open `sheetLink` to review each shot in playback order, including dialogue, cast, props, duration and any retained footage. Check the provider, model, ordered image and voice references and actual prompts. `maxVideoRequests` and `maxVideoSeconds` cover new generations authorized in this batch, including possible retakes. Billing depends on the service. Pending casting limits the batch to that stage. The response lists up to 20 detailed rows. The sheet includes all rows.

**If an old link fails**, ask for another preflight and use the returned Markdown link unchanged. Adding `file://` prevents Harness from recognizing the local file. The sheet embeds up to 12 MiB of footage and references. Open `sheet` in a system browser for larger files. The rehearsal link `pageLink` also supports reading every shot with scripting disabled. Open `page` in a browser for playback. Keep both files private.

After you approve the budget and reference reuse, the assistant passes `produceArgs` unchanged to `dramaProduce`. The default `referencePolicy: "auto"` covers the selected episodes through export. The same provider can receive portraits, outfits, voices, props and continuity frames extracted during production. Choose `referencePolicy: "review"` during preflight to review changed references before submission.

Without `confirmation` the tool only previews. Approval covers specific episodes, shots, attempts and model settings. An unbudgeted cache miss pauses production. Changes and interrupted runs require fresh preflight. Auditions, imports and paid replacement of lost jobs still need separate approval.

**Review while shooting.** Open an episode from `reviewLinks` at startup or get its `reviewLink` from `dramaStatus`. Quality checks flag priority shots and reasons, and safely repairable issues are fixed automatically. While production runs the page only updates status and embeds no video, so open it in a system browser to watch source clips. After export it is regenerated as the full embeddable version with up to 21 MiB of video. For larger clips use a system browser or the individual `shotReviews[].videoLink` links.

**Review the cut.** Open `cutLink` for the full-size V1 cut with titles, captions and mixed audio. Check `priorityShots` against the original clips and listen before deciding which shots to reshoot. In a browser, click a shot time to seek in the cut. `plannedEdits` are pending and `appliedEdits` are in the exported version.

**Edit in conversation.** Ask “Trim half a second from the start of shot 2 and a quarter second from the end. Keep the other shots and show me V2.” The assistant uses `revision` with the current plan ID. `trimStart` and `trimEnd` refer to seconds in the current cut, rounded to 24 fps. Local trims require no new generation and cannot be combined with reshoot parameters for the same shot. Compare versions with `previousCutLink` and continue from the desired version.

**Fix one shot.** Ask “Correct the price in shot 3 to 9.90. Keep every other shot. Show the dialogue changes, continuity risks and maximum extra requests before shooting.” For a completed episode, supply the original plan ID to `dramaPreflight` with this field.

```json
{
  "revision": {
    "episode": 1,
    "shots": [{ "shot": 3, "lines": [{ "who": "店员", "text": "只要九块九。" }] }]
  }
}
```

Shot numbers start at 1 in playback order. `lines` replaces all dialogue in that shot. You can also change `visual` or `seconds`, or specify only the number for a fresh take. A new reshoot includes an allowance for one automatic retake, so this example adds **at most two requests**. Set `retakes: 0` to generate only once. `continuity` flags chained shots. `review` flags shared cast and objects across episodes for human review. Only `cascade: true` expands the reshoot to the continuity chain.

Preview creates a local child plan for the episode. Its export reuses the other selected takes and edit ranges, preserving the original video. Repeat the request to reuse the same revision or use the completed child ID to make a further version. Compare `episodes[].takes` in `dramaStatus` to verify shot and job IDs.

## Command line installation

Requires DeepSeek Harness `>=0.3.0-rc.2 <0.4.0` and Node.js 24+. Desktop includes a runtime. Optional FFmpeg packages cover Windows x64, macOS arm64 and Linux x64.

**Desktop** users should launch the app once, then quit completely, including the tray process. Install the same npm package with the [CLI bundled with Desktop](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/desktop/README.md). On Windows, open PowerShell in `resources/runtime/cli/bin` inside the installation.

```powershell
.\dsh.cmd plugin --profile desktop add dsh-short-drama@latest
```

On macOS or Linux, run this from the bundled `runtime/cli/bin` directory.

```sh
./dsh plugin --profile desktop add dsh-short-drama@latest
```

**Web** users can run this in their DeepSeek Harness project. Web and Desktop manage plugins in separate profiles.

```sh
pnpm dsh plugin --profile web add dsh-short-drama@latest
```

Reopen Harness and check that Short Drama is enabled in Plugins. If an earlier version was linked to a local directory, remove that entry in Plugins before installing by package name. Plans, models and exported videos remain in the user data directory.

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

> Use dramaPlan to save 《邮戳》, the first episode of the vertical mystery series 《旧巷来信》. Plan only. Use two shots of six seconds each and disable retakes. Keep the dialogue in Mandarin exactly as written.
>
> Shot 1. A warm lamp glows by a rain-streaked window overlooking an old alley. Lin Qiu wears a dark green sweater and a silver clip in her black hair. In a solo close-up, she sets down an envelope, looks up and quietly says “这封信是我写的。”
>
> Shot 2. Continue the action with the same character, voice and lighting. She looks down at the postmark, pauses and says “可那天我还没出生。” Hold on her face.
>
> Return the plan ID, expected duration, and maximum number of video requests.

Look for `planId`, `quality: "light"`, and `submitted: false`. The two shots plus a two-second title card give an estimate of **14 seconds** before editing. With retakes disabled, the plan allows **up to two video requests**. Actual duration depends on the footage and edits.

**2. Check the sheet before production.**

> Run dramaPreflight on episode 1 and show the model, references and request limit. Wait for my approval.

After reviewing the sheet and reference policy, confirm the whole batch.

> Produce episode 1 using that plan ID. When it finishes, give me the MP4 link and separate automatic fixes from items I should review.

**3. Review the result.**

> Use dramaStatus to show new requests and reused takes. List the dialogue that needs review in playback order, with timestamps in the finished video.

## Control costs

Up to two independent first takes can run at once. Shots that need earlier references wait for them. Playback order stays the same. Set `H3_CONCURRENCY` from 1 to 4 before starting Harness, using 1 for services that accept only one job. Speed depends on provider capacity. Submitted jobs can complete after cancellation and are reused on resume. With `referencePolicy=review` concurrency is fixed at 1 and `H3_CONCURRENCY` is ignored, because every new reference pauses for another preflight.

New plans allow up to one automatic retake per shot. The first approved budget covers this allowance. The plugin requests another take only if local repairs cannot resolve a quality issue. Existing plans retain their saved limits. Local trims require no video requests. **Check `maxVideoRequests` before starting production.**

| Request | Retakes per shot | Maximum requests for 10 shots |
| --- | ---: | ---: |
| “Disable automatic retakes.” | 0 | 10 |
| “Use the defaults and show me the rough cut.” | 1 | 20 |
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
    H --> I[Update shot previews and review priorities]
    I --> J[Repair and assemble the rough cut after all shots are ready]
    J --> K[Revise selected shots and export another version]
```

- **Reuse footage.** Resuming the same plan keeps completed shots. Edits to the title, retake budget, or other episodes can still reuse footage when the service, model, episode, shot position, take number, and generation parameters match. Changes to dialogue, duration, images, or voices may require a new take and affect later shots.
- **Repair locally.** The editor can trim isolated unwanted speech and its accompanying footage at either end. Short mutes must stay clear of dialogue and total at most 0.65 seconds and 10% of the retained shot. Frozen edges and isolated flashes can be trimmed outside speech. The editor levels solo narration before mixing the episode. An audio scan checks the rendered shots for long silences and excludes the title card.
- **Retake and compare.** Checks cover missing or quiet audio, long silence, missing lines, likely mixed voices, bursts of visual changes and abrupt returns to a reference background. Retakes change the seed, clarify audio and visual directions and reduce interference from automatic background references. The review page shows `attempts` and the selected take. Check `unresolvedShots` if all candidates still have issues. Speech recognition and frame sampling can miss overlapping voices, pronunciation errors and mismatches with the intended scene.
- **Flag uncertain readings.** Light mode checks Mandarin pronunciation across an entire line. Close readings can be flagged for listening without a retake. High quality keeps the stricter checks. Changed numbers or negatives, missing lines, mixed speech, pronunciation errors, long frame gaps, and strong signs of face or voice drift may trigger a retake.
- **Avoid duplicate captions.** When several frames establish a subtitle position, OCR checks that area again for missed text. Captions matching the script and timing stay in place. New captions can move to avoid other text. Uncertain frames remain in the review report.

For a documentary or single narrator, put only the spoken text in `lines`, describe the voice in `cast[].voice`, and keep visual directions concise. The plugin separates narration and visual instructions in the prompt. It prefers punctuation when splitting captions and adjusts line breaks and font size for long titles.

## Dialogue, voice-over and room sound

Version 0.6.0 adds per-shot audio routing, recording previews and local mixing. Check the recording and the reference list at preflight. The chosen H3 service receives on-camera dialogue audio and applicable voice and image references after approval. Voice-over tracks and local music, room sound and effects stay on the computer.

- Put an off-screen narrator in `cast` and `lines`, leaving them out of `people`. Independent narration is mixed locally. When the original contains detected speech the editor removes that soundtrack. Captions follow the narration and the rendered Mandarin mix is transcribed again.
- Use one line per speaker, optional `emotion` and a `pause` in seconds. For two people, list `people` from left to right, describe listener reactions and optionally provide a `composition` photo. Three or more visible speakers can be split into turns before budget approval. Continuous action, explicit two-shots, timed recordings and strict timing keep their blocking.
- Set `audioMode` to `auto`, `drive`, `native` or `narration`. Give `dialogueAudio` as a complete, isolated local WAV or MP3 with pauses, within the shot duration. On-camera speech goes to H3 together with the transcript. The editor keeps the returned synchronized performance and avoids layering the input on top. Strong emotions default to native performance when no acting recording or custom synthesizer is available.
- Windows can use installed Mandarin voices. Preview the delivery before shooting. Set `cast[].speechVoice` to an installed voice name. Automatic mode reports unavailable or indistinguishable voices at preflight. Synthesized lines can be sped up by up to 15% while preserving pitch unless strict timing is required. A trusted local executable specified by the host in `DRAMA_TTS` can supply voices. It reads a UTF-8 JSON array on stdin containing `role`, `gender`, `index`, `direction`, `text`, `output` and optional `voice` and `emotion`, writes one WAV per output path and prints the chosen voice names in order, one per line. Review this executable's data handling before enabling it.
- Specify optional episode `music` and `ambience` as `{file, volume}`. Shot `effects` also take an `at` in seconds relative to the source. Use local absolute paths and levels from 0 to 1. Music ducks under the main track. Replacing independent narration or effects alone can reuse the picture with zero new H3 requests.

By default, the plugin samples mouth motion. To enable frame-by-frame tracking, call `dramaSetup({"lips":true})` with a compatible Python installation and network access. This provisions an isolated MediaPipe environment. Check `lipsReady` with `dramaStatus({})`. The review page reports face coverage, speaker motion, waveform offsets and available timing data. Facial motion and audio dynamics are review cues. Waveform offsets measure changes to the recording and cannot establish phoneme-level lip sync. With `strictTiming=true`, offsets above 0.18 seconds or insufficient matching trigger retakes within the approved budget.

## Casting

Ask Harness to plan in playback order. For example, open on two people arguing, give each a separate close-up, then cut back to both. With no retakes and independent close-ups, the default plan can shoot in the order `[2,3,1,4]` and export shots 1 through 4 in order.

| `dramaPlan.casting` | Behavior | Additional auditions |
| --- | --- | --- |
| `auto` (default) | Film suitable solo shots from the same episode early | None |
| `studio` | Audition visible characters missing portraits in the selected episodes and wait for approval | One six-second clip per missing actor |
| `reuse` | Require a named actor, local source or inherited portrait for each visible character | None |

Mark a preferred independent solo close-up with `portrait: true`. Use `false` for a hidden face or a shot that must stay in sequence. The planner corrects `true` to `false` for empty shots, group shots and continuations, then records the correction in `notes`. Scheduling respects `followPrevious`, outfit changes and references to props that have yet to be established. The planned `shootOrder` can change based on available references. A resumed episode keeps its actual shooting order. Auto mode reports a missing opportunity in `notes` and stays within the episode budget.

**Audition and approve**

Preflight each operation and approve its sheet before execution.

1. Request `studio` in the plan. Review `casting.studio` and the top-level `maxVideoRequests`, which includes initial auditions and episode retakes. Each episode's limit covers its own footage only.
2. Pass the plan ID and e.g. `episodes: [1]` to `dramaPreflight`. Use `stage: "casting"` to work on auditions and imports only. Open the local `casting.gallery` page returned by `dramaStatus` to compare portraits, available side views, clothing, audition clips and voice samples. Each actor has a preview ID in `casting.items`. Pending previews never advance automatically.
3. To pay for one new audition, send `redoCasting: {previewId, look}` with the pending studio preview ID and optional revised appearance. This replaces only that preview and invalidates its old ID. Each explicit retry can add one six-second request outside the initial budget. Check each actor's `videoRequests` for queued and reused takes.
4. After review, send the same plan ID, episode selection and `approveCasting` array of accepted preview IDs. Use `stage: "casting"` for approval only. Otherwise production starts once all required previews are approved. A failed portrait extraction cannot be approved. Auditions stay out of the episode timeline.

**Local media and the actor library**

Set `cast[].source` to an absolute local path to a single-person JPG, PNG, WebP or MP4 you have permission to use. Planning saves a local copy. Production checks the face locally and waits for approval. Only selected images from an imported video are used as references. The original clip and its audio stay local. The configured H3 service receives approved references when a shot uses them.

Call `dramaStatus({library:true})` to list available local actors, including those in earlier plans. Add a plan ID to limit results to its service. Use an `actorId` in a new cast entry to reuse a face and voice under a different name on the same provider, service address and model. Pick either `source` or `actorId` for a given actor. References are copied at planning time. Voice-only actors can be reused for off-screen narration. Supply an authorized set or prop image in `objects[].image`. Use `continueFrom` for named assets and `dramaStatus.objects` to inspect the saved images.

**Wardrobe**

Keep permanent traits in `cast[].look`. Give the character a list such as `outfits: [{"name":"Work","look":"green coat"},{"name":"Winter","look":"red parka"}]`. The first outfit is the default. Each outfit may have an optional local `image`, which requires approval. Change outfits per shot with `outfits: [{"who":"Zhou","name":"Winter"}]`.

Portrait selection weighs sharpness, facial angle, size, exposure and identity consistency across frames. The primary portrait stays fixed. Additional angles and outfit frames must match the same face. Both quality modes can send multiple angles, reserving space for primary faces, props and continuity frames within the nine-image limit. Review key shots for face and clothing errors.

## Make a series

| Goal | Example request |
| --- | --- |
| Produce in stages | “Save a three-episode plan. Produce the first episode and wait for my approval before the others.” |
| Continue a plan | “Use the existing plan ID to make episodes 2 and 3. Export them separately.” |
| Add an episode | “Create a new plan for episode 4 with the last plan ID as continueFrom. Reuse Lin Qiu’s appearance and voice.” |
| Recover from interruption | “Check the original plan, then resume with the same plan ID and episode numbers.” |
| Request high quality | “Plan and produce a new episode in high-quality mode. Pay attention to voices, clothing, and continuity.” |

**Build references into the story.** Give each recurring character a clear solo close-up and at least 1.2 seconds of isolated speech. Show recurring props in a close-up without people. For continuous action in one scene, set `followPrevious: true` on the next shot. Omit it at scene changes.

A plan supports up to 30 episodes, each with up to 100 shots lasting 4–15 seconds. Each shot accepts up to 9 image references and 3 voices. Cross-plan continuity uses references already extracted for characters and objects with matching names. Keep the names, provider, service address, and model ID consistent.

## Quality modes

**Lightweight mode is the default** for new plans, including those using `continueFrom`. Request `high` explicitly when creating a plan. Resuming the same plan or producing it in batches preserves its saved mode.

| Check | Lightweight `light` | High quality `high` |
| --- | --- | --- |
| Chinese speech and timing | SenseVoice INT8 with character timestamps | Qwen3-ASR-0.6B + Qwen3-ForcedAligner-0.6B |
| On-screen text | PP-OCRv6 Tiny | PP-OCRv6 Small |
| Faces | YuNet + SFace | YuNet + SFace with additional local checks against front and side views |
| Speech detection and voice matching | Silero VAD + CAM++ | Silero VAD + CAM++ |
| Scenes, props, and continuity | MobileNetV2 | Quantized DINOv2 Small with clothing checks |
| Editing, frame timing, and decoding | FFmpeg | FFmpeg |

Both modes use the same video service. The local checks may select different takes and references for later shots. High quality uses more memory and processing time. Accents, Chinese characters with multiple readings, profile views, and overlapping dialogue can still cause errors.

<details>
<summary>Install high-quality resources</summary>

Install 64-bit Python, preferably 3.12. The default executable is `python` on Windows and `python3` elsewhere. Set `DRAMA_PYTHON` to choose a different interpreter. Send this request in Harness.

> Run dramaSetup with `{"quality":"high"}`, wait for completion and report the result. Do not generate video.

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

The default data folder is `.dshShortDrama` under your home directory. Finished episodes go in `output/`. The job database, source footage, and references live in `data/`. To use a different drive, set `DRAMA_HOME` to an absolute path before launching Harness.

The language model processes the chat and script. The selected video service receives prompts, reference images, and voice samples. Speech recognition, visual checks, and editing run locally. Use footage and voices you have permission to process. Review scripts, file paths, and personal information in logs and reports before sharing them.

### Reclaiming disk space

Repeated revisions keep creating new preflight sheets, review pages, and export job directories. `dramaCleanup` **only reports** file counts, usage, and reclaimable bytes by default and deletes nothing. Review `files`, `bytes`, and `reclaimable` per group, then pass the report's `confirmation` back unchanged to delete. Any change to the list invalidates an older confirmation code.

Footage, assets, and job directories registered in the job database, asset library, or picture cache are always preserved. Preview pages and speech/frame caches are reclaimed by `olderThanDays` (7 by default) and recomputed on demand. A background log above 8 MiB is truncated to its tail. The tool refuses to run while jobs are producing or downloading. `data/worker.log` also rotates to `worker.log.1` above 8 MiB.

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

- **Resources.** Call `dramaSetup` again for the same quality mode. The installer verifies downloads with SHA-256 and resumes incomplete files. For a mirror, set `DRAMA_MODEL_BASE` to an HTTPS URL supporting HTTP Range and preserve the relative paths in the [resource list](src/resources.ts).
- **Node.js.** At runtime the plugin uses Desktop's Node environment by default. If you set `DRAMA_NODE`, check that it points to a valid Node.js 24+ executable or remove it and restart Desktop.
- **FFmpeg.** Keep npm optional dependencies enabled. Alternatively, install FFmpeg with libass and libx264 plus FFprobe. Add both to PATH or set `DRAMA_FFMPEG` and `DRAMA_FFPROBE` individually.

</details>

<details>
<summary>Will stopping or resuming a job charge me twice?</summary>

Stopping a background job prevents later shots from being submitted. Requests already received by the service may still complete and incur charges. Check the original plan before resuming. If submission status is unknown, verify the remote job ID with the provider and supply the matching `jobId` and `remoteId` through `dramaPreflight.attach`. The plugin does not automatically resubmit an uncertain request.

If polling repeatedly returns HTTP 404, check the address, account, and provider's job history. A normal resume polls the existing job. Only after confirming the job was lost and explicitly accepting another charge should you pass the episode's `replaceLost` object from `dramaStatus` unchanged to `dramaPreflight` and review the new sheet. The plugin checks both IDs and polls again. If the original job has recovered, it continues that job. **An authorized replacement can exceed the original request limit.** For new plans, `videoRequests.queued` includes replacements and `videoRequests.replacements` counts them separately.

</details>

<details>
<summary>How do I update or uninstall the plugin?</summary>

Open Short Drama in **Plugins → Installed** to check for updates or uninstall it. To remove it from the command line, quit Desktop and run `dsh plugin --profile desktop remove dsh-short-drama` using its bundled CLI. This leaves your data and exported episodes in place.

</details>

## Development and resources

The [tool entry point](src/index.ts) registers the [tool contracts](src/contract.ts) and launches a [child process](src/bridge.ts) for [diagnostics](src/diagnostics.ts), [plans](src/plans.ts), [status](src/status.ts) or [production](src/production.ts). The [storage module](src/storage.ts) owns SQLite tables and transactions. Production connects the [job queue](src/jobs.ts), [local checks](src/review.ts), [take selection and editing](src/edit.ts), and [final rendering](src/render.ts).

```sh
npm run typecheck
npm test
npm run pack:release
npm run test:desktop -- "full path to the Desktop executable"
npm run test:desktop -- "full path to the Desktop executable" --render
```

`npm test` checks package contents and tool behavior. `npm run pack:release` writes a checked npm archive to `dist/`. Desktop tests install the packaged plugin in a temporary profile and check activation, restart, session tools and blocked downloads. Add `--published` to install `@latest` from npm. Use `--render` to copy previously prepared resources or `--download` to test first-use downloads in an empty directory. Both render tests use a local mock H3 service to verify export, decoding and footage reuse without spending video credits.

The package includes CPU runtime files from Microsoft's `onnxruntime-node@1.25.1`. See its [MIT license](third-party/onnxruntime/LICENSE) and [third-party notices](third-party/onnxruntime/ThirdPartyNotices.txt).

Third-party models and fonts download during the first production job or explicit resource preparation. See the [resource list](src/resources.ts) for sources and checksums and the [lockfile](package-lock.json) for dependency versions. Review each project's terms before using or redistributing its assets.

- **Speech and text**  [SenseVoice](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09) · [Silero VAD](https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models) · [CAM++](https://huggingface.co/csukuangfj/speaker-embedding-models) · [Qwen3-ASR and ForcedAligner](https://github.com/QwenLM/Qwen3-ASR) · [pinyin-pro](https://github.com/zh-lx/pinyin-pro)
- **Vision**  [OpenCV Zoo](https://github.com/opencv/opencv_zoo) · [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) · [MobileNetV2](https://huggingface.co/onnxmodelzoo/mobilenetv2-12) · [DINOv2 Small](https://huggingface.co/onnx-community/dinov2-small)
- **Fonts and editing**  [Noto CJK](https://github.com/notofonts/noto-cjk) · [Jellyfin FFmpeg](https://github.com/jellyfin/jellyfin-ffmpeg)

## License

This project is licensed under the [Apache License 2.0](license.txt) (`Apache-2.0`). Third-party dependencies, model weights, and fonts retain their own licenses.
