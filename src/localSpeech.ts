import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";

// System voices are local. No user text or file names are interpolated into shell commands.
const windows = String.raw`
$ErrorActionPreference = "Stop"
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$synth = [Windows.Media.SpeechSynthesis.SpeechSynthesizer,Windows.Media.SpeechSynthesis,ContentType=WindowsRuntime]::new()
$voices = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices
$method = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetGenericArguments().Count -eq 1
} | Select-Object -First 1
$await = $method.MakeGenericMethod([Windows.Media.SpeechSynthesis.SpeechSynthesisStream,Windows.Media.SpeechSynthesis,ContentType=WindowsRuntime])
$lines = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
foreach ($line in $lines) {
  $voice = $voices | Where-Object { $_.Language -eq 'zh-CN' -and $_.Gender.ToString() -eq $line.gender }
  if ($line.voice) { $voice = $voices | Where-Object { $_.DisplayName -eq $line.voice } }
  $slot = if ($line.voice) { 0 } else { $line.index }
  if (!$voice -or $slot -ge @($voice).Count) { Write-Output '-'; continue }
  $synth.Voice = @($voice)[$slot]
  $task = $await.Invoke($null,@($synth.SynthesizeTextToStreamAsync($line.text)))
  $inputStream = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($task.GetAwaiter().GetResult())
  $dest = [System.IO.File]::Create($line.output)
  try { $inputStream.CopyTo($dest) } finally { $dest.Dispose(); $inputStream.Dispose() }
  Write-Output $synth.Voice.DisplayName
}
$synth.Dispose()
`;

export type Utterance = {
  role: string;
  gender: string;
  index: number;
  voice?: string;
  direction: string;
  text: string;
  emotion?: string;
  output: string;
};

// A configured local synthesizer reads one JSON array on stdin, creates WAVs and
// writes one voice name per line. Only a trusted executable configured by the host can run.
export function synthesize(lines: Utterance[]) {
  const adapter = process.env.DRAMA_TTS;
  if (adapter && !isAbsolute(adapter)) throw Error("DRAMA_TTS 需为本机程序绝对路径");
  const args = adapter ? [] : ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", windows];
  return new Promise<string[]>((resolve, reject) => {
    const proc = spawn(adapter || "powershell.exe", args, {
      windowsHide: true,
      timeout: 180000,
      stdio: "pipe",
      env: { ...process.env, DRAMA_VIDEO_TOKEN: "" },
    });
    let output = "",
      log = "";
    proc.stdout.setEncoding("utf8").on("data", (s) => (output += s));
    proc.stderr.setEncoding("utf8").on("data", (s) => (log = (log + s).slice(-600)));
    proc.on("error", reject);
    proc.stdin.on("error", reject);
    proc.on("close", (code) => {
      const names = output.trim().split(/\r?\n/);
      if (code !== 0 || names.length !== lines.length) reject(Error("配音程序执行失败 " + log));
      else resolve(names);
    });
    proc.stdin.end(JSON.stringify(lines));
  });
}
