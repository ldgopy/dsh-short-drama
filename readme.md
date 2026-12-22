<div align="center">

# dsh-short-drama

**简体中文** · [English](readmeEn.md)

**在 DeepSeek Harness 里规划分镜，用 MiniMax H3 拍成连续短剧。**

[![《旧巷来信》第一集《邮戳》成片预览。左右两镜同步播放，中间是片头。](https://raw.githubusercontent.com/ldgopy/dsh-short-drama/main/docs/demo/postmark.webp)](https://cdn.jsdelivr.net/gh/ldgopy/dsh-short-drama@0c1400f52514cfdb88325e0a64b87bb6220b09b5/docs/demo/postmark.mp4)

**《旧巷来信》第一集 · 邮戳**　[播放有声成片（15 秒）](https://cdn.jsdelivr.net/gh/ldgopy/dsh-short-drama@0c1400f52514cfdb88325e0a64b87bb6220b09b5/docs/demo/postmark.mp4) · [下载 MP4](https://raw.githubusercontent.com/ldgopy/dsh-short-drama/main/docs/demo/postmark.mp4) · [安装插件](#快速安装) · [试拍两镜](#试拍两镜)

</div>

这段 AI 短剧由插件导出。预览把两镜并排播放，方便对比林秋的发卡、衣着和窗边的光线。打开有声成片可以听到两句对白如何接在一起。

> **版本提示**　[剧本试演、拍前检查与局部返工](#试演和局部返工)需要 0.5.0 及以上版本。GitHub 主线和 npm 最新版可能不同。安装后先用 `dramaStatus({})` 核对版本。

## 快速安装

打开 DeepSeek Harness Desktop 的**插件**页面，在安装框输入包名并确认安装。

```text
dsh-short-drama@latest
```

也可以把下面这句话发给能使用插件管理器的 Harness 助手。

> 请用 plugin_manager 在当前配置中安装并启用 npm 包 dsh-short-drama@latest。已安装时请检查是否启用。生效后用空参数调用 dramaStatus，报告版本和运行环境，不提交视频任务。

如果提示重启，请完全退出后重新打开。在新对话中让助手调用 `dramaStatus({})`。能返回版本号，且 `runtimeReady` 为 `true`，说明插件已加载，FFmpeg 和本地处理依赖可用。

- 首次制作会自动准备约 326 MiB 的轻量模型和字体。准备前 `localReady` 为 `false` 属正常现象。也可以说「请调用 dramaSetup 提前准备轻量资源」，等任务完成后再次自检。
- `h3Configured` 只表示设置中有匹配的模型。请按[连接视频服务](#连接视频服务)配置 H3 后再[试拍两镜](#试拍两镜)。
- 安装、自检和准备资源都不消耗视频额度。插件运行在 Harness 管理的目录内，无需另装编译工具。

[命令行安装](#命令行安装) · [控制费用](#控制费用) · [定妆与演员库](#定妆与演员库) · [连续制作](#连续制作) · [质检模式](#质检模式) · [常见问题](#常见问题)

## 从剧本到成片

> 林秋坐在雨夜的窗边，放下信封。“这封信是我写的。”
>
> 她低头看了看邮戳。“可那天我还没出生。”

第二镜要接住第一镜的动作，还要让观众认出同一张脸、听见同一个声音。**dsh-short-drama** 会从已经选中的镜头里提取参考图和音色样本，拍下一镜时交给视频模型。需要接续动作时，它还会选取上一镜末段的干净画面。

你在对话里定剧情、看预算、选集数。Harness 中的语言模型负责拆分镜头，视频服务生成有声素材，插件在本机完成对白比对、字幕、剪辑、混音和导出。**无需另外接入生图或配音服务。**

| 你在对话里说 | 插件做什么 | 会提交视频生成吗 |
| --- | --- | --- |
| “先把两集分镜保存好，告诉我最多拍几次。” | `dramaPlan` 检查剧本，返回计划号、时长和调用上限 | 不会 |
| “先试读全剧，标出超时镜头。” | `dramaRehearse` 返回本机分镜页 | 不会 |
| “只检查第一集，哪些镜头要花额度？” | `dramaPreflight` 列出模型、上传素材和次数上限 | 不会 |
| “我确认这份清单，只拍第一集。” | `dramaProduce` 在后台逐镜制作，优先复用已有素材 | 按需生成或补拍 |
| “给我成片和需要复听的时间点。” | `dramaStatus` 查询进度、成片路径和复核清单 | 不会 |

> [!IMPORTANT]
> 当前适配 **MiniMax H3 兼容服务**。请自备能调用工具的语言模型和一个可访问的视频服务。安装包不含视频模型、账号或生成额度。首次使用建议先保存分镜，确认调用上限后再开拍。

## 试演和局部返工

**先听一遍，再开拍。** 在 Harness 中可以直接说。

> 用 dramaRehearse 试演这份剧本，配悬疑音乐，给我可以打开的页面和超时镜头。暂时不要拍。

传已保存的 `planId` 或独立 `script`，二选一。独立试演无需配置 H3，也不会从剧本路径导入演员。打开 `page`，点击「全剧播放」。页面按剧本顺序播放，优先使用 `stills` 中指定的分镜图，其次是已生效的角色、服装和场景图片。没有图片时用站位示意或文字卡。分镜图只用于试演。`music` 支持 `calm`、`suspense` 和 `off`，不会写入成片。

试读只用浏览器提供的本机中文语音。缺少本机语音时按估时显示字幕。`overrun` 按字数和停顿估算，页面在朗读结束后另列实读时间。Harness 侧栏禁用脚本时，`pageLink` 仍可逐镜阅读。要播放试演，请用系统浏览器打开 `page`。

**核对本轮清单。** 让助手调用 `dramaPreflight` 并原样展示 `sheetLink`。打开清单可按播放顺序查看画面、人物、道具、台词、时长和已选原片，还可核对提供商、模型、按发送顺序排列的图片和音色，以及各次请求的提示词。`maxVideoRequests` 和 `maxVideoSeconds` 是本轮新增生成的上限，包含可用的自动补拍额度。定妆尚未确认时只列本阶段。对话最多展开 20 行，清单保留全部分镜。费用按服务商价格另算。

**如果旧链接打不开**，请让助手重新预检并使用返回的本地文件链接，避免给路径加 `file://`。也可用系统浏览器打开 `sheet` 的绝对路径。清单最多内嵌 12 MiB 的原片和参考素材，超出部分在浏览器里从本机加载。试演页和清单含剧本及本机素材信息，请留在本机查看。

**一次确认连续拍完。** 助手说明预算和参考素材的用途，征得同意后将 `produceArgs` 原样传给 `dramaProduce`。正片默认 `referencePolicy: "auto"`，允许将本计划选片中提取的人像、服装、音色、道具和接戏帧自动发送给同一视频服务，拍完所选各集并导出。想逐次核对变化的参考时，预检传 `referencePolicy: "review"`。

缺少 `confirmation` 只会预检。授权限定到所选集、镜号、轮次、模型与预算。缓存失效需要新增未授权的请求时会暂停。改稿、换集或中断后恢复须重新预检。独立试镜、导入素材和丢失任务付费重发仍需单独确认。

**边拍边看。** 开拍后打开 `reviewLinks` 中对应集的逐镜页，或通过 `dramaStatus` 取回该集的 `reviewLink`。原片下载后即可播放。质检标出重点镜头和原因，自动处理可安全剪修的部分。侧栏重新打开可看最新进度，系统浏览器会在未播放时自动刷新。页面最多内嵌 21 MiB 视频，较大的文件可用系统浏览器查看，或在对话中索取 `shotReviews[].videoLink`。

**看粗剪，再用对话修改。** `cutLink` 打开带片头、字幕和混音的全尺寸 V1 合集。逐镜页并排展示原片与质检意见，`priorityShots` 标出可能需重拍的镜号。`appliedEdits` 是已写入粗剪的修改，`plannedEdits` 是待合成的修改。在系统浏览器里点击单镜时间或展开复听位置，可以定位到粗剪。识别文字只作参考，请先核对原声。

> 在刚才的 V1 上，把第 2 镜开头剪掉半秒，结尾剪掉四分之一秒，其他镜头照旧，给我看 V2。

助手用当前版本的 `planId` 和 `revision` 提交修改。`trimStart`、`trimEnd` 按当前入剪时长计秒，精度为 1/24 秒，仅在本地剪辑并重新合成。不能把裁剪和重拍参数放在同一镜头。新版有独立的预览和 `previousCutLink`，可从任意已完成版本继续修改。画面、台词或出镜人物变更需要重拍，先预检新增请求。

**只重拍第三镜。** 假设第一集已经完整导出。

> 第三镜的价格应该是九块九。只重拍第三镜，其余镜头保持不变。给我看新旧对白、接戏影响和最多新增几次生成，等我确认。

助手将以下内容和原 `planId` 一起传给 `dramaPreflight`。

```json
{
  "revision": {
    "episode": 1,
    "shots": [{ "shot": 3, "lines": [{ "who": "店员", "text": "只要九块九。" }] }]
  }
}
```

`shot` 从 1 开始，按成片播放顺序定位。`lines` 替换整镜对白，需保留该镜其他台词。也可以改 `visual`、`seconds`，或只给镜号按原稿重拍。新建返工默认 `retakes: 1`，上例含一次按需补拍，最多新增 **2 次**。要求只生成一次时设为 0。`continuity` 提示后续接戏链，`review` 列出共用角色或场景道具的其他镜头和集数。这些提示基于分镜关系，仍需人工检查。只有明确指定 `cascade: true` 才一起重拍接戏链。

预检在本机派生该集的子计划，保留其他镜头的任务和剪辑区间。确认后用子计划重新合成，原成片保留。重复相同申请会复用相同版本。需要再拍一版时，从上一个已导出的子计划继续。可用 `dramaStatus` 中的 `episodes[].takes` 核对镜号和任务号。

## 命令行安装

支持 DeepSeek Harness `>=0.3.0-rc.2 <0.4.0` 和 Node.js 24+。Desktop 自带运行环境。Windows x64、macOS arm64 和 Linux x64 提供 FFmpeg 可选依赖。

**Desktop** 首次启动后完全退出应用，包括托盘进程。用 [Desktop 自带的命令行](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/desktop/README.zh.md)安装同一个 npm 包。Windows 在安装目录的 `resources/runtime/cli/bin` 下打开 PowerShell。

```powershell
.\dsh.cmd plugin --profile desktop add dsh-short-drama@latest
```

macOS 或 Linux 使用安装目录中 `runtime/cli/bin` 下的命令。

```sh
./dsh plugin --profile desktop add dsh-short-drama@latest
```

**Web** 在 DeepSeek Harness 项目根目录执行以下命令。Web 和 Desktop 使用独立的插件配置。

```sh
pnpm dsh plugin --profile web add dsh-short-drama@latest
```

重新打开对应的 Harness，在插件列表中确认「短剧制作」已启用。若已安装旧版本地链接，先从插件页移除旧项，再按包名安装。原有计划、模型和成片都保存在用户数据目录中。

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

新建一个对话，按下面的步骤操作。第一条可以用来检查插件是否已经加载。

**第一步，保存计划，暂不开拍。**

> 用 dramaPlan 保存竖屏悬疑短剧《旧巷来信》第一集《邮戳》，只规划，不生成视频。全片两镜，每镜 6 秒，关闭自动补拍。
>
> 第一镜，雨夜，老巷的窗边亮着一盏暖色台灯。林秋穿深绿针织衫，黑发上别着银色发卡。单人近景，她放下信封，抬眼轻声说“这封信是我写的。”
>
> 第二镜，接上一镜的动作，保持人物、声线和灯光。她低头看信封上的邮戳，停顿后说“可那天我还没出生。”镜头停在她的脸上。
>
> 返回计划号、预计时长和视频生成次数上限。

按上述要求保存分镜后，结果应包含 `planId`、`quality: "light"` 和 `submitted: false`。两镜共 12 秒，另加 2 秒片头，剪辑前预计 **14 秒**。关闭补拍后最多发起 **2 次**视频生成，实际时长取决于原片和剪辑。

**第二步，预检并确认。**

> 用 dramaPreflight 列出本轮第一集的模型、镜头、参考素材和预算，等我确认。

核对清单和上限后，可以一次确认整集。

> 用刚才的计划号制作第 1 集。完成后给我 MP4 链接，列出自动修过的地方和仍需复核的地方。

**第三步，检查结果。**

> 用 dramaStatus 查一下刚才的计划。告诉我新增了几次生成、复用了几次素材。把需要复听的台词按成片时间排序。

## 控制费用

独立镜头默认最多同时提交 2 个，依赖上镜末帧、人像、音色或道具的镜头会等待素材就绪。播放顺序不变。可在启动 Harness 前设置环境变量 `H3_CONCURRENCY`（1 至 4），服务只支持单任务时设为 1。实际速度取决于服务端并行能力。中断时已提交的任务可能继续完成，恢复会沿用任务号。

新计划默认每镜最多补拍一次。首次确认的清单已包含补拍预算，质检发现无法安全剪修的问题时会自动调用同一模型，重新质检并选片。旧计划保留原上限，纯本地裁剪不发起视频请求。**先看 `maxVideoRequests`，再决定是否开拍。**

| 对话里怎么说 | 每镜最多补拍 | 10 镜一集最多生成 |
| --- | ---: | ---: |
| “只拍一次，不自动补拍。” | 0 次 | 10 次 |
| “按默认设置，给我粗剪。” | 1 次 | 20 次 |
| “每镜最多补拍两次。” | 2 次 | 30 次 |

这是未考虑复用的上限。制作后可以查看 `videoRequests.queued` 和 `videoRequests.reused`，分别表示新增生成任务数和复用已有任务或原片的次数。视频服务可能按时长等方式计费，实际费用以服务账单为准。

```mermaid
flowchart TD
    A[当前镜头] --> B{有匹配的原片或任务吗}
    B -->|有| C[复用原片或等待已有任务]
    B -->|无| D[提交视频生成]
    C --> E[本地检查对白、画面与帧时间]
    D --> E
    E --> F{允许自动补拍且仍需重拍吗}
    F -->|是| G[准备下一次拍摄参数]
    G --> B
    F -->|否| H[选片并提取下一镜参考]
    H --> I[更新逐镜预览和重点复核清单]
    I --> J[全镜就绪后本地剪修并合成粗剪]
    J --> K[按对话修改指定镜头并合成新版]
```

- **优先复用。** 继续同一个计划时，已完成的镜头会保留。改片名、补拍上限或其他集的剧情时，只要服务、模型、集号、镜号、拍摄轮次及实际生成参数仍匹配，就可以复用原片。修改台词、时长、参考图或音色可能让该镜及依赖它的后续镜头重新生成。
- **能剪修的先剪修。** 首尾多读与台词之间有足够间隔时，可以连同画面一起剪掉。只对与原声分离的短段静音，累计最多 0.65 秒且不超过保留时长的 10%。保留台词的同时可修剪首尾冻结和孤立闪帧。单人旁白会先按镜校准音量，再对整集混音。导出后以实际音轨复查长静音，片头的计划静音除外。
- **按需补拍。** 检查音轨、响度、连续静音、台词覆盖、疑似人声重叠、画面连续突变和场景参考图突然重现。补拍会换种子、加强音画要求，并减少自动截取的背景图干扰。保留用户指定的参考。逐镜页的 `attempts` 记录补拍原因和选片结果。预算用完后仍有问题的镜头会列在 `unresolvedShots`，请先看粗剪核对。模型转写和抽帧可能漏掉叠声、错音或画面语义偏差。
- **有疑问的标出时间。** 轻量模式还会对照整句中文的读音，连续同音字或少量近音差异可保留复听提示，避免仅因识别文字不符而补拍。高质量模式沿用严格判断。数字、否定词、漏句、混读、明显读音差异、长时间丢帧及可靠的角色或音色异常仍可能触发补拍。
- **减少重复字幕。** 识别出稳定的内嵌字幕位置后，插件会复读漏字的画面。与台词和时间匹配的原字幕会保留。遇到其他文字时，后期字幕会尝试换位置，仍有疑问的画面会列入复核清单。

制作科普或单人画外音视频时，把实际要朗读的话写进 `lines`，音色写进角色的 `voice`，画面风格尽量简短。插件会把单人画外音和画面说明分段提交。字幕优先在原稿标点处换屏，长片名会自动换行和调整字号。

## 定妆与演员库

**默认用正片定妆。** 可以这样告诉 Harness。

> 按播放顺序保存四镜，第一镜两人对峙，第二、三镜分别是两人的独立正面近景，第四镜两人和解。用自动定妆，关闭补拍，先给我拍摄顺序和预算。

| `dramaPlan.casting` | 拍摄方式 | 独立定妆预算 |
| --- | --- | --- |
| `auto`（默认） | 本集按需先拍单人戏，提取参考，最后按剧本顺序剪辑 | 0 |
| `studio` | 为所选集缺少人像的出镜角色逐人拍试镜，确认后用于正片 | 每人 1 次、6 秒 |
| `reuse` | 每名出镜角色都要有演员号、导入素材或续拍人像 | 0 |

在上例中，若两场近景都可独立拍摄，`shootOrder` 为 `[2,3,1,4]`，最终仍按 1 至 4 镜播放。可在独立单人近景标 `portrait: true` 优先选用，背影、遮脸或不宜提前的镜头填 `false`。空镜、多人或接上镜的分镜误标为 `true` 时，插件自动改为 `false` 并在 `notes` 提示，保留原分镜。不同服装或依赖未建立道具的镜头不会提前。计划中的顺序为预计值，实际顺序随已有素材调整，恢复时沿用已保存的顺序。没有可用近景时，自动模式会提示风险，仍按正片预算拍摄。

**试镜和确认。** 以下每轮操作都先预检，等你同意清单后再执行。 要求助手用 `studio` 规划，先查看 `casting.studio` 和整份计划的 `maxVideoRequests`。总上限包含首次试镜和正片补拍，各集的上限只含正片。试镜片段不进入成片。

1. 说“只试镜第一集，给我预览”。助手先用 `dramaPreflight` 传 `episodes: [1]` 和 `stage: "casting"`。待确认时重复普通制作不会自动通过。
2. 打开 `dramaStatus` 返回的 `casting.gallery` 本地预览页，对照主图、角度、服装、试镜视频和可用的音色。每人在 `casting.items` 中都有自己的 `previewId`。无可用人像的试镜不能确认。
3. 说“保留女主，只额外付费重拍男主一次，改成短发”。助手传 `redoCasting: {previewId, look}`，仅对未确认的独立试镜有效。每次单独重拍最多增加 1 次 6 秒视频请求，旧编号随即失效。实际新增及复用次数见每人的 `videoRequests`。
4. 说“确认这两位，开拍第一集”。助手传相同计划号和集号，把确认的编号放入 `approveCasting` 数组。只确认时同时传 `stage: "casting"`。尚有角色待确认时暂停。只做试镜的请求不会提交正片。

**导入和复用。** 在 `cast[].source` 传本人有权使用的本地单人 JPG、PNG、WebP 或 MP4 绝对路径。保存计划时复制素材，制作时在本机检查人脸、从视频选帧，导入视频不提取音色。确认后，选中的参考图会发送给计划指定的视频服务。导入原视频保存在本机。请在分享状态报告前检查其中的素材路径。

用 `dramaStatus({library:true})` 查询本机演员库，可加 `planId` 限定服务。演员号来自已生效的角色记录，历史计划也可查询。将所选 `actorId` 填到新剧的 `cast[]` 即可改名复用，保持提供商、地址和视频模型一致。新计划保留保存时的参考快照。一个角色只能选 `source` 或 `actorId` 其中之一。只有音色样本的演员号可用于画外音。场景或道具可以通过 `objects[].image` 指定授权图片，保存计划时会固定图片内容。续拍用 `continueFrom` 继承同名资产，`dramaStatus.objects` 可查看实际图片。

**换装。** `cast[].look` 写固定身份特征。用 `outfits` 分开声明服装，第一套为默认值。每套可另附 `image` 本地服装图，导入也需要确认。在换装那一镜填写 `outfits: [{"who":"周岚","name":"冬装"}]`。

```json
{
  "name": "周岚",
  "look": "黑色齐肩短发，左眼下方有一颗痣",
  "voice": "中低音，语速慢",
  "outfits": [
    {"name": "工作装", "look": "墨绿色风衣，米白衬衫"},
    {"name": "冬装", "look": "红色羊毛大衣，浅灰围巾"}
  ]
}
```

插件按清晰度、角度、曝光、人脸大小与跨帧相似度挑选主图并锁定。通过身份比对后可以补充角度和当前服装。两档都能向 H3 发送多角度参考图，优先保留各人主图、道具和接戏帧。每镜最多 9 张。模型可能认错人或混淆衣服，请复核关键镜头。

## 连续制作

| 想做的事 | 可以这样说 |
| --- | --- |
| 按集制作 | “把定稿保存为三集计划，先拍第 1 集，后两集等我确认。” |
| 继续原计划 | “用原计划号继续制作第 2、3 集，每集单独导出。” |
| 给完结的计划加一集 | “用上一份计划号作为 continueFrom，新建第 4 集计划，沿用林秋的形象和音色。” |
| 处理意外中断 | “先查原计划进度，再用同一计划号和集号恢复制作。” |
| 用高质量模式 | “用高质量模式规划并制作新一集，重点检查音色、服装和接戏。” |

**让参考素材自然地出现在剧情里。** 为新角色在本集安排一段清楚、无遮挡的单人近景，至少说 1.2 秒独立对白。反复出现的道具可以用无人特写交代。同一场景的连续动作，在后一镜标记 `followPrevious: true`。换场时省略这个标记。

一份计划最多 30 集，每集最多 100 镜，每镜 4 至 15 秒，最多引用 9 张图片和 3 个音色。跨计划续拍依赖旧计划已提取的同名角色和道具，请保持名称、提供商、服务地址和模型 ID 一致。

## 质检模式

**默认使用轻量模式。** 新建计划和通过 `continueFrom` 创建的续拍计划都遵循这一规则。只有明确要求高质量模式时才使用 `high`。分批制作或恢复同一个计划号时，沿用该计划保存的模式。

| 检查内容 | 轻量 `light` | 高质量 `high` |
| --- | --- | --- |
| 中文识别与时间对齐 | SenseVoice INT8 字符时间戳 | Qwen3-ASR-0.6B + Qwen3-ForcedAligner-0.6B |
| 画面文字 | PP-OCRv6 Tiny | PP-OCRv6 Small |
| 人脸 | YuNet + SFace | 本地比对增加正面和左右角度参考 |
| 人声分段与音色 | Silero VAD + CAM++ | Silero VAD + CAM++ |
| 场景、道具与接戏 | MobileNetV2 | DINOv2 Small 量化版，另检查服装区域 |
| 剪辑、跳帧与解码 | FFmpeg | FFmpeg |

两档使用同一个视频服务，区别在本地质检。切换档位可能改变后续镜头选用的参考素材。高质量模式需要更多内存和处理时间，仍有可能误判口音、多音字、侧脸或多人对白。

<details>
<summary>安装高质量模式</summary>

先安装 64 位 Python，建议 3.12。Windows 默认使用 `python`，其他系统默认使用 `python3`。也可以用 `DRAMA_PYTHON` 指定解释器。在 Harness 对话中发送下面这句话。

> 请调用 dramaSetup，参数为 `{"quality":"high"}`，等待任务完成并报告结果。不要生成视频。

准备过程包含轻量资源。两档资源合计约 3.84 GiB，另需为 Python 虚拟环境、PyTorch 和缓存预留空间。首次安装会通过 pip 联网，环境保存在用户数据目录下的 `qwenEnv`。缺少增强资源时，插件会在提交视频任务前提示安装。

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

默认数据目录为用户主目录下的 `.dshShortDrama`。成片在 `output/`，任务库、原片和参考素材在 `data/`。如需换盘，请在启动 Harness 前将 `DRAMA_HOME` 设为目标目录的绝对路径。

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

- **资源下载**　重新调用 `dramaSetup`，指定对应的模式。安装程序会按 SHA-256 校验已下载文件并续传。使用镜像时，将 `DRAMA_MODEL_BASE` 指向支持 HTTP Range 的 HTTPS 地址，按[资源清单](src/resources.ts)保留相对路径。
- **Node.js**　运行时默认沿用 Desktop 宿主的 Node 环境。若之前设置过 `DRAMA_NODE`，请检查其是否指向有效的 Node.js 24+ 可执行文件，或移除该变量并重启 Desktop。
- **FFmpeg**　请保留 npm 可选依赖。也可以安装支持 libass 和 libx264 的 FFmpeg 及 FFprobe，加入 PATH 或分别设置 `DRAMA_FFMPEG`、`DRAMA_FFPROBE`。

</details>

<details>
<summary>任务停止或提交结果不明，会不会重复扣费？</summary>

停止后台任务会阻止后续镜头提交，已经发给服务的任务仍可能完成并计费。先查原计划，再恢复制作。若提示“提交结果未知”，请在服务端核实远端任务号，使用 `dramaPreflight.attach` 补录当前镜头的 `jobId` 和 `remoteId`。插件不会自动重发状态不明的生成请求。

如果查询已提交的任务反复返回 HTTP 404，先检查服务地址、账号和服务端任务记录。普通恢复只会继续查询原任务。核实任务确已丢失并明确同意重新付费后，才可将 `dramaStatus` 对应集返回的 `replaceLost` 原样传给 `dramaPreflight`，审核新清单后再执行。插件会再次核对两个任务号和远端状态。如果原任务恢复，就沿用原任务。**授权重发可能超出起初的生成上限**，新版计划的 `videoRequests.queued` 包含重发次数，其中 `replacements` 单列重发数。

</details>

<details>
<summary>怎样更新或卸载插件？</summary>

在「插件 → 已安装」里打开「短剧制作」检查更新或卸载。用命令行卸载时，完全退出 Desktop，再用自带的命令行执行 `dsh plugin --profile desktop remove dsh-short-drama`。卸载不会删除用户数据和成片。

</details>

## 开发与资源

[工具入口](src/index.ts)按[分镜契约](src/contract.ts)注册工具，通过[子进程](src/bridge.ts)执行[自检](src/diagnostics.ts)、[保存计划](src/plans.ts)、[查询状态](src/status.ts)或[制作](src/production.ts)。[试演](src/rehearsal.ts)生成本机页面。[预检](src/preflight.ts)和拍摄共用[请求构造](src/shoot.ts)，[返工](src/revision.ts)在本机派生新版本。[存储层](src/storage.ts)管理 SQLite 表和事务。制作依次经过[任务队列](src/jobs.ts)、[音画质检](src/review.ts)、[选片剪修](src/edit.ts)和[成片导出](src/render.ts)。

```sh
npm run typecheck
npm test
npm run pack:release
npm run test:desktop -- "Desktop 可执行文件的完整路径"
npm run test:desktop -- "Desktop 可执行文件的完整路径" --render
node test/casting-render.mjs docs/demo/the-postmark.jpg
```

`npm test` 检查包内文件和工具行为。`npm run pack:release` 在 `dist/` 生成经过清单检查的 npm 发布包。Desktop 测试在临时配置中安装打包产物，验证启用、重启、会话调用和下载失败时的拦截。加 `--published` 时从 npm 安装 `@latest`。加 `--render` 时复制已有轻量资源，改用 `--download` 可从空目录验证首次下载。这两种导出测试都用本机模拟 H3 检查解码和素材复用，不消耗视频额度。

发布包包含从微软官方 `onnxruntime-node@1.25.1` 提取的 CPU 运行文件。详见 [MIT 许可](third-party/onnxruntime/LICENSE)及[第三方声明](third-party/onnxruntime/ThirdPartyNotices.txt)。

第三方模型和字体在首次制作或主动准备时下载。具体版本、来源与校验值见[资源清单](src/resources.ts)，依赖版本见[锁文件](package-lock.json)。使用或分发前请查阅对应项目的说明与许可。

- **语音与文字**　[SenseVoice](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09) · [Silero VAD](https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models) · [CAM++](https://huggingface.co/csukuangfj/speaker-embedding-models) · [Qwen3-ASR 与 ForcedAligner](https://github.com/QwenLM/Qwen3-ASR) · [pinyin-pro](https://github.com/zh-lx/pinyin-pro)
- **画面**　[OpenCV Zoo](https://github.com/opencv/opencv_zoo) · [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) · [MobileNetV2](https://huggingface.co/onnxmodelzoo/mobilenetv2-12) · [DINOv2 Small](https://huggingface.co/onnx-community/dinov2-small)
- **字体与剪辑**　[Noto CJK](https://github.com/notofonts/noto-cjk) · [Jellyfin FFmpeg](https://github.com/jellyfin/jellyfin-ffmpeg)

## 开源协议

本项目采用 [Apache License 2.0](license.txt)（`Apache-2.0`）。第三方依赖、模型权重和字体分别适用其各自的许可。
