// Windows voice mode must stay a full-duplex conversation: the task runs, its work is shown, its reply may play,
// and the microphone stays available for the next sentence. These source-contract checks cover that lifecycle,
// the AEC/echo path and the latency constants.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const voice = read("app-win/src/codeSkydive.Win/CommandBar/HudModel.Voice.cs");
const voiceMode = read("app-win/src/codeSkydive.Win/CommandBar/HudModel.VoiceMode.cs");
const hudModel = read("app-win/src/codeSkydive.Win/CommandBar/HudModel.cs");
const hudEvents = read("app-win/src/codeSkydive.Win/CommandBar/HudModel.Events.cs");
const hudTts = read("app-win/src/codeSkydive.Win/CommandBar/HudModel.Tts.cs");
const speech = read("app-win/src/codeSkydive.Win/CommandBar/SpeechOutput.cs");
const speechTts = read("app-win/src/codeSkydive.Win/CommandBar/SpeechOutput.Tts.cs");
const wire = read("app-win/src/codeSkydive.Win/CommandBar/HudWindow.Wire.cs");
const window = read("app-win/src/codeSkydive.Win/CommandBar/HudWindow.cs");
const deactivate = read("app-win/src/codeSkydive.Win/CommandBar/HudWindow.Deactivate.cs");
const voiceKey = read("app-win/src/codeSkydive.Win/CommandBar/HudWindow.VoiceKey.cs");
const speaker = read("app-win/src/codeSkydive.Win/CommandBar/HudView.Speaker.cs");
const refresh = read("app-win/src/codeSkydive.Win/CommandBar/HudView.Refresh.cs");
const strings = read("app-win/src/codeSkydive.Win/CommandBar/HudStrings.cs");
const input = read("app-win/src/codeSkydive.Win/CommandBar/VoiceInput.cs");
const client = read("app-win/src/codeSkydive.Win/CommandBar/AgentClient.cs");
const worker = read("src/voice/worker.js");
const ttsLocal = read("src/voice/tts-local.js");
const ttsWorker = read("src/voice/tts-worker.js");
const ttsRoutes = read("src/voice/tts-routes.js");
const ttsClient = read("app-win/src/codeSkydive.Win/CommandBar/SpeechSynthesisClient.cs");
const micCapture = read("app-win/src/codeSkydive.Win/CommandBar/MicCapture.cs");
const csproj = read("app-win/src/codeSkydive.Win/codeSkydive.Win.csproj");

test("the mic enters sticky voice mode and a normal take does not end it", () => {
  assert.match(voice, /public void ToggleListening\(\)[\s\S]*?StartVoice\(continuous: true\)/);
  assert.match(voice, /void StopListeningSession\(bool exitVoiceMode = false\)[\s\S]*?if \(exitVoiceMode\) ClearVoiceMode\(\);/);
  assert.match(voice, /void Listen\(\)[\s\S]*?IsListening = true;[\s\S]*?ListeningStatus = Loc\.T\("Voice_Listening"\)/);
  assert.match(voice, /voice\.Start\([\s\S]*?voiceContinuous/);
  assert.match(voice, /Voice_NotForMe[\s\S]*?ArmVoiceResume\(\);/);
  assert.match(voiceMode, /public bool IsVoiceMode => voiceContinuous;/);
});

test("voice mode listens while a task runs and again after its reply", () => {
  assert.match(voiceMode, /void TryResumeVoice\(\)[\s\S]*?if \(Phase == HudPhase\.Queued\)/);
  assert.doesNotMatch(voiceMode, /Phase is HudPhase\.Running or HudPhase\.Queued/);
  assert.match(voiceMode, /deliveryChain\.IsCompleted/);
  assert.match(voiceMode, /voiceResumeTimer\?\.Stop\(\);\s*Listen\(\);/);
  assert.match(voiceMode, /RunEnded \+= _ => ArmVoiceResume\(\)/);
  assert.match(hudModel, /if \(IsListening && Phase != HudPhase\.Running\) \{ EndVoice\(send: false\); return; \}[\s\S]*?if \(IsListening\) StopListeningSession\(\);\s*\/\/ Esc stops the task/);
  assert.match(refresh, /void OnActionClick\(\)\s*\{\s*if \(model\.Phase == HudPhase\.Running\) \{ model\.Stop\(\); return; \}/);
  assert.match(speech, /SpokenOutputActive => TtsBusy \|\| TtsSpeaking \|\| IsSpeaking/);
  assert.match(speechTts, /ttsBusy = true;/);
  assert.match(speechTts, /finally\s*\{\s*lock \(ttsLock\) \{ if \(gen != 0 && gen == ttsGen\) ttsBusy = false; \}/);
});

test("voice mode keeps listening through the task and the spoken reply", () => {
  assert.match(voice, /if \(voiceContinuous\)\s*\{[\s\S]*?if \(SpeechOutput\.Shared\.IsLikelyEcho\(heard\)\) return;[\s\S]*?DeliverVoice\(heard, point\);[\s\S]*?return;/);
  assert.match(voice, /DeliverVoice\(heard, point\);[\s\S]*?deliveringTake = true;/, "continuous speech is delivered without stopping the microphone");
  assert.match(voice, /VoiceListeningStatus\("Voice_NotForMe", heard\)/);
  assert.match(voice, /VoiceListeningSent\(sent\)/);
  assert.match(hudModel, /bool fromVoice = false/);
  assert.match(hudModel, /if \(IsListening && !fromVoice\) StopListeningSession\(exitVoiceMode: true\);/);
  assert.match(hudModel, /if \(!fromVoice\) Text = "";/);
  assert.match(hudEvents, /if \(!voiceContinuous && IsListening\) StopListeningSession\(\);/);
  assert.match(hudEvents, /if \(voiceContinuous && IsListening\) ListeningStatus = Loc\.T\("Voice_Listening"\)/);
  assert.match(hudTts, /if \(IsListening && !IsVoiceMode\) return;/);
  assert.match(voiceMode, /if \(IsListening\) \{ voiceResumeTimer\?\.Stop\(\); return; \}/);
});

test("Windows echo protection does not mistake its own speech for the user", () => {
  assert.match(speech, /public bool SpeechActive => TtsSpeaking \|\| IsSpeaking;/);
  assert.match(speech, /public bool IsLikelyEcho\(string text\)/);
  assert.match(speech, /var local = TtsSpeaking;[\s\S]*?if \(!IsSpeaking && !local\) return false;[\s\S]*?if \(local\) StopSpeaking\(\);/);
  assert.match(speechTts, /key = \$"tts-\{gen\}"/);
  assert.match(speechTts, /Words\(text, key\)/);
  assert.match(speechTts, /EndWords\(key\)/);
  assert.match(voice, /!SpeechOutput\.Shared\.BargeIn\(partial\) && SpeechOutput\.Shared\.IsLikelyEcho\(partial\)/);
  assert.match(csproj, /PackageReference Include="NAudio" Version="3\.4\.0"/);
  assert.match(micCapture, /WithCommunicationsMode\(\)/);
  assert.match(micCapture, /WasapiRecorderBuilder/);
  assert.match(micCapture, /using NAudio\.CoreAudioApi;/);
});

test("the command bar shows what is being operated while the task runs", () => {
  assert.match(refresh, /model\.IsVoiceMode && model\.Phase == HudPhase\.Running/);
  assert.match(refresh, /Loc\.T\("Voice_Working"\) \+ " · " \+ model\.Text/);
  assert.match(refresh, /Voice_WorkingOn/);
  for (const path of ["en-US", "zh-Hans", "zh-Hant"]) {
    const table = read(`app-win/src/codeSkydive.Win/Strings/${path}/Resources.resw`);
    assert.match(table, /Voice_WorkingOn/, path);
    assert.match(table, /Bar_PlaceholderSteer"[\s\S]*?(Working|正在操作)/, path);
  }
});

test("voice-mode UI stays available and explains how to end the session", () => {
  assert.match(wire, /!Model\.IsListening && !Model\.IsVoiceMode/);
  assert.match(window, /!Model\.IsListening && !Model\.IsVoiceMode\) Model\.ToggleListening\(\)/);
  assert.match(window, /Model\.IsVoiceMode\) Model\.ExitVoiceMode\(\)/);
  assert.match(deactivate, /Model\.IsVoiceMode/);
  assert.match(speaker, /Bar_VoiceModeTip/);
  assert.match(speaker, /model\.IsVoiceMode \? "Bar_VoiceModeTip" : listening \? "Bar_MicFinishTip"/);
  assert.equal((strings.match(/Bar_VoiceModeTip/g) ?? []).length, 3, "English, Simplified and Traditional Chinese");
  assert.match(voiceKey, /Model\.StartVoice\(continuous: true\)/);
});

test("a voice turn no longer pays the old multi-second local endpoint and intent delays", () => {
  assert.match(client, /int timeoutMs = 0/);
  assert.match(voice, /timeoutMs: 500/);
  assert.match(worker, /rule2MinTrailingSilence: 0\.5/);
  assert.match(worker, /rule1MinTrailingSilence: 1\.2/);
  assert.match(worker, /minSilenceDuration: 0\.3/);
  assert.match(input, /finalTimer\.Interval = TimeSpan\.FromSeconds\(1\.5\)/);
});

test("voice mode warms the local TTS model without speaking a throwaway phrase", () => {
  assert.match(ttsWorker, /if \(req\.warm\) return \{\};/);
  assert.match(ttsLocal, /export function prewarmLocalTts/);
  assert.match(ttsLocal, /warm: true, modelDir: model\.path/);
  assert.match(ttsRoutes, /case "\/voice\/tts\/warm"/);
  assert.match(ttsClient, /voice\/tts\/warm/);
  assert.match(voice, /new SpeechSynthesisClient\(\)\.PrewarmAsync\(\)/);
});
