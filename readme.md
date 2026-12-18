<div align="center">

# dsh-short-drama

**简体中文** · [English](readmeEn.md)

**在 DeepSeek Harness 里写好剧本，用一个视频模型拍成连续短剧。**

</div>

## 让 DeepSeek Harness 自动安装

**1. 打开 DeepSeek Harness Desktop，新建对话，复制下面整段发送。** 选择能使用终端和插件管理工具的语言模型。

```text
请帮我在当前 DeepSeek Harness 配置中安装并启用 dsh-short-drama。
仓库 https://github.com/ldgopy/dsh-short-drama

先用 plugin_manager 的 list_bundles 查找 dsh-short-drama，若有 nextOffset 继续翻页。
若已安装就检查启用状态，按需用 set_bundle 启用，不重复安装。
首次安装请检查 Node.js 24+ 和 npm，把仓库克隆或下载解压到用户目录下可长期保留的新文件夹。
进入含 package.json 的插件目录，依次执行 npm ci --include=dev --include=optional 和 npm run setup，只安装默认轻量版。
两条命令都成功后，用 plugin_manager 的 install_bundle 安装，target 填插件目录的绝对路径。
检查 application 和 list_bundles 中的 installed、enabled、error。若已生效，调用 dramaStatus，参数为 {}。
请报告安装目录、版本和自检结果。如需重启或有步骤失败，请说明下一步。
只安装插件，不读取或索要 API 密钥，不提交视频生成任务。
```

**2. 按提示确认安装。** 首次需要联网下载依赖、字体和约 326 MiB 的轻量资源。若 Harness 提示需要重启，完全退出后重新打开。请保留插件目录和其中的 `node_modules`。

**3. 在新对话里验证。** 在插件列表找到“短剧制作”（`dsh-short-drama`）并确认已启用。新建对话，发送下面这段话。

> 请检查当前会话能否使用 dramaPlan、dramaProduce 和 dramaStatus。实际调用一次 dramaStatus，参数为 {}，返回版本、localReady、h3Configured 和 issues。不要调用生成工具。

能返回版本说明工具已执行。`localReady: true` 表示 FFmpeg、FFprobe、语音和视觉依赖、轻量模型及字体通过检查。若为 `false`，按 `issues` 修复后再自检。`h3Configured` 只表示在设置里找到了匹配的模型，不测试服务连通性或额度。未配置时返回 `false` 属于正常情况，按[连接视频服务](#连接视频服务)配置后再[试拍两镜](#试拍两镜)。

> [!TIP]
> **安装和检查工具不会消耗视频生成额度。** 如果当前对话无法使用终端或 `plugin_manager`，请使用[手动安装](#手动安装)。

[手动安装](#手动安装) · [控制费用](#控制费用) · [连续制作](#连续制作) · [质检模式](#质检模式) · [常见问题](#常见问题)

## 从剧本到成片

> 周岚从失物招领处拿起一把钥匙。“这把钥匙是我丢的。”
>
> 她翻过登记卡，停了两秒。“可上面写的，是明天。”

第二镜要接住第一镜的动作，还要让观众认出同一张脸、听见同一个声音。**dsh-short-drama** 会从已经选中的镜头里提取参考图和音色样本，拍下一镜时交给视频模型。需要接续动作时，它还会选取上一镜末段的干净画面。

你在对话里定剧情、看预算、选集数。Harness 中的语言模型负责拆分镜头，视频服务生成有声素材，插件在本机完成对白比对、字幕、剪辑、混音和导出。**无需另外接入生图或配音服务。**

| 你在对话里说 | 插件做什么 | 会提交视频生成吗 |
| --- | --- | --- |
| “先把两集分镜保存好，告诉我最多拍几次。” | `dramaPlan` 检查剧本，返回计划号、时长和调用上限 | 不会 |
| “只拍第一集。” | `dramaProduce` 在后台逐镜制作，优先复用已有素材 | 按需生成或补拍 |
| “给我成片和需要复听的时间点。” | `dramaStatus` 查询进度、成片路径和复核清单 | 不会 |

> [!IMPORTANT]
> 当前适配 **MiniMax H3 兼容服务**。请自备能调用工具的语言模型和一个可访问的视频服务。安装包不含视频模型、账号或生成额度。首次使用建议先保存分镜，确认调用上限后再开拍。

<a id="快速安装"></a>

## 手动安装

### 1. 准备环境

| 环境 | 要求 |
| --- | --- |
| DeepSeek Harness | 兼容范围 `>=0.3.0-rc.2 <0.4.0`，下文以 `desktop` 配置为例 |
| Node.js 和 npm | Node.js 24 或更高版本 |
| 视频服务 | 支持有声生成和图像、音频参考的 H3 服务，本地或云端均可 |
| 本地质检 | 默认使用 CPU，轻量资源约 326 MiB。仅高质量模式需要另装 Python |

已在 Windows x64 的 Desktop 0.3.0-rc.3 宿主验证。macOS arm64 和 Linux x64 也提供 FFmpeg 可选依赖，尚未验证这两个平台的 Desktop。Linux 只使用 CPU 时，可在安装前执行 `export ONNXRUNTIME_NODE_INSTALL=skip`，跳过额外的 CUDA 下载。

### 2. 安装插件

从 GitHub 选择 **Code → Download ZIP** 并解压，或克隆本仓库。把源码放到准备长期保留的目录，在含有 `package.json` 的目录里打开终端，执行以下命令。

```sh
npm ci --include=dev --include=optional
npm run setup
```

安装程序会编译插件、检查 FFmpeg、FFprobe 和本机原生依赖，下载并校验轻量模型与中文字体。首次安装需要联网。下载中断时，重跑 `npm run setup` 即可续传。只想先验证工具加载时，第二步可改用 `npm run build`，制作前再补跑 `npm run setup`。

**先打开一次 Desktop 初始化配置，再完全退出，包括托盘进程。** 管理 `desktop` 配置要使用 [Desktop 自带的命令行](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/desktop/README.zh.md)。Windows 在插件目录打开 PowerShell，按提示输入安装目录中 `resources/runtime/cli/bin/dsh.cmd` 的完整路径。

```powershell
$cli = Read-Host "请输入 Desktop 自带 dsh.cmd 的完整路径"
& $cli plugin --profile desktop add "$PWD" --offline
& $cli plugin --profile desktop list
```

如果 Desktop 自带的 `dsh` 已在 PATH 中，可直接执行以下命令。macOS 和 Linux 也可用安装目录下 `runtime/cli/bin/dsh` 的完整路径替换命令名。

```sh
dsh plugin --profile desktop add "$PWD" --offline
dsh plugin --profile desktop list
```

列表应包含指向插件目录的 `dsh-short-drama` 链接。**请保留源码目录、`lib` 和 `node_modules`**，重新打开 Desktop，按上方第 3 步自检。`--offline` 只用于添加本地插件。直接把 GitHub 地址交给插件管理器会缺少构建产物，请使用已编译的本地目录。

## 连接视频服务

插件启用后，打开 **设置 → 模型 → 自定义模型 API**。手动安装后请先重新启动 Harness。已有 H3 提供商时可直接核对以下几项。

| 设置项 | 填写说明 |
| --- | --- |
| 提供商 ID | 使用你在 Harness 中为视频服务设置的标识 |
| API 地址 | 填写你自己的 H3 服务基址，以 `/v1` 结尾。插件从 Harness 读取地址，未预设服务器或端口 |
| 模型 ID | `MiniMaxAI/MiniMax-H3` 或 `MiniMax-H3`，与服务返回值一致 |
| API 密钥 | 按服务要求在 Harness 设置中填写，请勿粘贴到对话或源码中 |

使用 OpenAI Chat Completions 配置发现模型，也可以手动添加模型 ID。**对话窗口继续选择能调用工具的语言模型**，插件会单独调用视频接口。

默认使用本地服务。存在多个候选时，在对话中指定提供商和模型 ID。使用公网服务时请配置 HTTPS 地址，并在规划时明确说“使用云端视频服务”。

## 试拍两镜

新建一个对话，依次发送下面三条消息。第一条可以用来检查插件是否已经加载。

**第一步，保存计划，暂不开拍。**

> 用 dramaPlan 保存一集竖屏悬疑短剧《明日失物》，只规划，不生成视频。全片两镜，每镜 6 秒，关闭自动补拍。
>
> 第一镜，雨夜的失物招领处。周岚穿深绿色外套，单人正面近景。她拿起钥匙，轻声说“这把钥匙是我丢的。”
>
> 第二镜，接上一镜的动作，保持衣服、声线和灯光。她翻过登记卡，停两秒，说“可上面写的，是明天。”镜头停在她的脸上。
>
> 返回计划号、预计时长和视频生成次数上限。

按上述要求保存分镜后，结果应包含 `planId`、`quality: "light"` 和 `submitted: false`。两镜共 12 秒，另加 2 秒片头，剪辑前预计 **14 秒**。关闭补拍后最多发起 **2 次**视频生成，实际时长取决于原片和剪辑。

**第二步，确认预算后开拍。**

> 用刚才的计划号制作第 1 集。完成后给我 MP4 链接，列出自动修过的地方和仍需复核的地方。

**第三步，检查结果。**

> 用 dramaStatus 查一下刚才的计划。告诉我新增了几次生成、复用了几次素材。把需要复听的台词按成片时间排序。

## 控制费用

每个镜头的补拍上限在保存计划时确定，默认每镜最多补拍一次。**先看 `maxVideoRequests`，再决定是否开拍。**

| 对话里怎么说 | 每镜最多补拍 | 10 镜一集最多生成 |
| --- | ---: | ---: |
| “关闭自动补拍，只做本地剪修。” | 0 次 | 10 次 |
| “按默认设置制作。” | 1 次 | 20 次 |
| “每镜最多补拍两次。” | 2 次 | 30 次 |

这是未考虑复用的上限。制作后可以查看 `videoRequests.queued` 和 `videoRequests.reused`，分别表示新增生成任务数和复用已有任务或原片的次数。视频服务可能按时长等方式计费，实际费用以服务账单为准。

```mermaid
flowchart TD
    A[当前镜头] --> B{有匹配的原片或任务吗}
    B -->|有| C[复用原片或等待已有任务]
    B -->|无| D[提交视频生成]
    C --> E[本地检查对白、画面与帧时间]
    D --> E
    E --> F{仍需补拍且有剩余额度吗}
    F -->|是| G[准备下一次拍摄参数]
    G --> B
    F -->|否| H[选片并提取下一镜参考]
```

- **优先复用。** 继续同一个计划时，已完成的镜头会保留。改片名、补拍上限或其他集的剧情时，只要服务、模型、集号、镜号、拍摄轮次及实际生成参数仍匹配，就可以复用原片。修改台词、时长、参考图或音色可能让该镜及依赖它的后续镜头重新生成。
- **能剪修的先剪修。** 独立多读段可静音，无对白的首尾冻结和短闪帧可剪除。如果多读和正式台词被识别成一段，插件会核对剧本开头、逐字时间和原声停顿。只有边界清晰、符合剧本外语音判定时才静音，静音也会移除该段环境声。
- **有疑问的标出时间。** 少量同音替字会保留复听提示，字幕沿用剧本原文。数字、否定词、漏句、混读、明显读音差异、长时间丢帧及可靠的角色或音色异常仍可能触发补拍。
- **减少重复字幕。** 识别出稳定的内嵌字幕位置后，插件会复读漏字的画面。与台词和时间匹配的原字幕会保留。遇到其他文字时，后期字幕会尝试换位置，仍有疑问的画面会列入复核清单。

制作科普或单人画外音视频时，把实际要朗读的话写进 `lines`，音色写进角色的 `voice`，画面风格尽量简短。插件会把单人画外音和画面说明分段提交。字幕优先在原稿标点处换屏，长片名会自动换行和调整字号。

## 连续制作

| 想做的事 | 可以这样说 |
| --- | --- |
| 按集制作 | “把定稿保存为三集计划，先拍第 1 集，后两集等我确认。” |
| 继续原计划 | “用原计划号继续制作第 2、3 集，每集单独导出。” |
| 给完结的计划加一集 | “用上一份计划号作为 continueFrom，新建第 4 集计划，沿用周岚的形象和音色。” |
| 处理意外中断 | “先查原计划进度，再用同一计划号和集号恢复制作。” |
| 用高质量模式 | “用高质量模式规划并制作新一集，重点检查音色、服装和接戏。” |

**让参考素材自然地出现在剧情里。** 新角色第一次露脸时，安排一段清楚、无遮挡的单人近景，至少说 1.2 秒独立对白。反复出现的道具可以用无人特写交代。同一场景的连续动作，在后一镜标记 `followPrevious: true`。换场时省略这个标记。

一份计划最多 30 集，每集最多 100 镜，每镜 4 至 15 秒，最多引用 9 张图片和 3 个音色。跨计划续拍依赖旧计划已提取的同名角色和道具，请保持名称、提供商、服务地址和模型 ID 一致。

## 质检模式

**默认使用轻量模式。** 新建计划和通过 `continueFrom` 创建的续拍计划都遵循这一规则。只有明确要求高质量模式时才使用 `high`。分批制作或恢复同一个计划号时，沿用该计划保存的模式。

| 检查内容 | 轻量 `light` | 高质量 `high` |
| --- | --- | --- |
| 中文识别与时间对齐 | SenseVoice INT8 字符时间戳 | Qwen3-ASR-0.6B + Qwen3-ForcedAligner-0.6B |
| 画面文字 | PP-OCRv6 Tiny | PP-OCRv6 Small |
| 人脸 | YuNet + SFace | 增加正面和左右角度参考 |
| 人声分段与音色 | Silero VAD + CAM++ | Silero VAD + CAM++ |
| 场景、道具与接戏 | MobileNetV2 | DINOv2 Small 量化版，另检查服装区域 |
| 剪辑、跳帧与解码 | FFmpeg | FFmpeg |

两档使用同一个视频服务，区别在本地质检。切换档位可能改变后续镜头选用的参考素材。高质量模式需要更多内存和处理时间，仍有可能误判口音、多音字、侧脸或多人对白。

<details>
<summary>安装高质量模式</summary>

先安装 64 位 Python，建议 3.12。Windows 默认使用 `python`，其他系统默认使用 `python3`。也可以用 `DRAMA_PYTHON` 指定解释器。进入插件目录执行以下命令。

```sh
npm run setup -- --high
```

该命令会一并准备轻量资源。两档资源合计约 3.84 GiB，另需为 Python 虚拟环境、PyTorch 和缓存预留空间。首次安装会通过 pip 联网，环境保存在用户数据目录下的 `qwenEnv`。缺少增强资源时，插件会在提交视频任务前提示安装。

</details>

## 成片与复核

导出规格为 **720 × 1280 · 9:16 · 24 fps · H.264 + AAC**。每集含片头、字幕和响度调整，导出后会完整解码，检查帧数、时长和音画长度差。

| 文件 | 用途 |
| --- | --- |
| `final.mp4` | 带字幕的竖屏成片 |
| `captions.ass` | 后期叠加的片头和对白字幕，已保留的原片内嵌字幕不重复写入 |
| `plan.json` | 该次导出的镜头来源与剪辑时间线 |
| `export.json` | 解码、响度、帧时间及音画复核报告 |

看到“已导出，待复核”时，先看 `review`，再按 `listenAt` 跳到**成片时间**复听。`heard` 是识别文本，`caption` 是对应的剧本台词。`voiceChecks` 列出**原片时间**和音色相似度，分数不能直接当成正确率。同一剪辑段中连续出现的同类画面问题会合并为时间区间。人物、声线、口型和动作衔接仍需要发布前人工确认。

### 数据与隐私

默认数据目录为用户主目录下的 `.dshShortDrama`。成片在 `output/`，任务库、原片和参考素材在 `data/`。如需换盘，请在运行安装命令和启动 Harness 时将 `DRAMA_HOME` 设为同一个绝对路径。

语言模型处理对话和剧本，选定的视频服务会收到生成提示、参考图及音色片段。语音识别、画面检查和剪辑在本机运行。请使用有权处理的素材，分享日志或报告前先检查其中的剧本、路径和个人信息。

## 常见问题

<details>
<summary>找不到视频模型，或者能聊天却无法生成视频</summary>

模型列表中需要有 `MiniMaxAI/MiniMax-H3` 或 `MiniMax-H3`。插件把 localhost、回环地址、私有 IP 和运营商共享地址归入本地服务，其他主机名按云端处理。内网域名可改填内网 IP。云端需要 HTTPS，并在规划时明确指定 `cloud`。

视频服务还需支持以下三个接口，以及 `t2va`、`ref2va`、图像与音频 data URI 和有声视频输出。具体请求见 [H3 适配器](src/h3.ts)。

```http
POST /v1/videos
GET /v1/videos/{id}
GET /v1/videos/{id}/content
```

</details>

<details>
<summary>下载中断，或启动时找不到 Node 和 FFmpeg</summary>

- **资源下载**　重跑对应模式的安装命令。安装程序会按 SHA-256 校验已下载文件并续传。使用镜像时，将 `DRAMA_MODEL_BASE` 指向支持 HTTP Range 的 HTTPS 地址，按[资源清单](src/resources.ts)保留相对路径。
- **Node.js**　安装编译时需要 Node.js 24+。运行时默认沿用 Desktop 宿主的 Node 环境。若之前设置过 `DRAMA_NODE`，请检查其是否指向有效的 Node.js 24+ 可执行文件，或移除该变量并重启 Desktop。
- **FFmpeg**　请保留 npm 可选依赖。也可以安装支持 libass 和 libx264 的 FFmpeg 及 FFprobe，加入 PATH 或分别设置 `DRAMA_FFMPEG`、`DRAMA_FFPROBE`。

</details>

<details>
<summary>任务停止或提交结果不明，会不会重复扣费？</summary>

停止后台任务会阻止后续镜头提交，已经发给服务的任务仍可能完成并计费。先查原计划，再恢复制作。若提示“提交结果未知”，请在服务端核实远端任务号，使用 `dramaProduce.attach` 补录当前镜头的 `jobId` 和 `remoteId`。插件不会自动重发状态不明的生成请求。

如果查询已提交的任务反复返回 HTTP 404，先检查服务地址、账号和服务端任务记录。普通恢复只会继续查询原任务。核实任务确已丢失并明确同意重新付费后，才可将 `dramaStatus` 对应集返回的 `replaceLost` 原样传给 `dramaProduce`。插件会再次核对两个任务号和远端状态。如果原任务恢复，就沿用原任务。**授权重发可能超出起初的生成上限**，新版计划的 `videoRequests.queued` 包含重发次数，其中 `replacements` 单列重发数。

</details>

<details>
<summary>怎样更新或卸载插件？</summary>

退出 Harness，在原目录更新源码，执行 `npm ci` 和对应模式的安装命令，再重启。若移动过源码目录，请在新位置重新添加插件。

退出 Desktop 后用自带命令行卸载。Windows 可在之前的 PowerShell 窗口执行 `& $cli plugin --profile desktop remove dsh-short-drama`。卸载后用户数据和成片仍会保留。

```sh
dsh plugin --profile desktop remove dsh-short-drama
```

</details>

## 开发与资源

[工具入口](src/index.ts)按[分镜契约](src/contract.ts)注册工具，通过[子进程](src/bridge.ts)执行[自检](src/diagnostics.ts)、[保存计划](src/plans.ts)、[查询状态](src/status.ts)或[制作](src/production.ts)。[存储层](src/storage.ts)管理 SQLite 表和事务。制作依次经过[任务队列](src/jobs.ts)、[音画质检](src/review.ts)、[选片剪修](src/edit.ts)和[成片导出](src/render.ts)。

```sh
npm run typecheck
npm test
npm run test:desktop -- "Desktop 可执行文件的完整路径"
npm run test:desktop -- "Desktop 可执行文件的完整路径" --render
```

`npm test` 无需安装 Desktop 或下载模型。后两条命令需要已安装的 Desktop，Windows 传入 `DeepSeek Harness.exe`。测试在临时配置中启动安装包内的宿主，验证插件管理器安装、重启加载、会话工具调用和缺少资源时的拦截。加 `--render` 前先运行 `npm run setup`，测试会复制轻量资源，用本机模拟 H3 提供测试视频，检查导出、解码和重复制作。测试不会修改日常配置或消耗视频额度。

第三方模型和字体在安装时下载。具体版本、来源与校验值见[资源清单](src/resources.ts)，依赖版本见[锁文件](package-lock.json)。使用或分发前请查阅对应项目的说明与许可。

- **语音与文字**　[SenseVoice](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09) · [Silero VAD](https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models) · [CAM++](https://huggingface.co/csukuangfj/speaker-embedding-models) · [Qwen3-ASR 与 ForcedAligner](https://github.com/QwenLM/Qwen3-ASR) · [pinyin-pro](https://github.com/zh-lx/pinyin-pro)
- **画面**　[OpenCV Zoo](https://github.com/opencv/opencv_zoo) · [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) · [MobileNetV2](https://huggingface.co/onnxmodelzoo/mobilenetv2-12) · [DINOv2 Small](https://huggingface.co/onnx-community/dinov2-small)
- **字体与剪辑**　[Noto CJK](https://github.com/notofonts/noto-cjk) · [Jellyfin FFmpeg](https://github.com/jellyfin/jellyfin-ffmpeg)

## 开源协议

本项目采用 [Apache License 2.0](license.txt)（`Apache-2.0`）。第三方依赖、模型权重和字体分别适用其各自的许可。
