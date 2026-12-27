using codeSkydive.Win.Shell;
namespace codeSkydive.CommandBar;

/// <summary>Voice-mode and push-to-talk extensions for <see cref="HudModel"/>.</summary>
public sealed partial class HudModel
{
    bool voiceContinuous;
    bool voiceChecksIntent;
    DateTime takeStarted;
    int voiceQuickEmptyTakes;
    Task deliveryChain = Task.CompletedTask;
    EarlyVoice? earlyVoice;
    /// <summary>"Open &lt;app&gt;" at the head of a take starts while the user still speaks (EarlyVoice.cs).</summary>
    EarlyVoice Early => earlyVoice ??= new EarlyVoice(client);

    public void ToggleListening()
    {
        if (IsListening) { EndVoice(send: true); return; }
        if (voiceContinuous) { ExitVoiceMode(); return; }
        StartVoice(continuous: true);
    }

    public void StartVoice(bool continuous)
    {
        if (IsListening) return;
        if (!continuous) ClearVoiceMode(); // push-to-talk is one take, never a sticky voice session
        // Dismiss while the phase is still terminal: DismissOutput clears OutputOpen, offers and speech, then goes Idle.
        if (Phase is HudPhase.Failed or HudPhase.Finished or HudPhase.Queued) DismissOutput();
        SpeechOutput.Shared.Stop();
        StopReplySpeech(); // barge-in: the mic must not hear its own TTS reply
        if (AppPrefs.Shared.SpeakReplies) _ = new SpeechSynthesisClient().PrewarmAsync();
        voiceContinuous = continuous;
        voiceChecksIntent = continuous;
        voiceQuickEmptyTakes = 0;
        if (continuous) WatchVoiceRunEnded();
        deliveringTake = false;
        IsListening = true;
        ListeningStatus = Loc.T("Voice_Listening");
        Notify();
        Listen();
    }

    public void EndVoice(bool send)
    {
        var wasContinuous = voiceContinuous;
        ClearVoiceMode(); // an explicit stop finishes the take and leaves voice mode
        if (!IsListening) return;
        // Push-to-talk (!wasContinuous) always flushes the recognizer on key-up even before a partial arrives.
        if (send && (!wasContinuous || !string.IsNullOrWhiteSpace(Text)))
        {
            voice.FinishNow();
            return;
        }
        if (!send) Early.Drop();
        voice.Stop();
        IsListening = false;
        pointMarks.End();
        Notify();
    }

    void Listen()
    {
        Text = "";
        IsListening = true;
        ListeningStatus = Loc.T("Voice_Listening");
        pointer = PointerContext.Capture() ?? pointer;
        pointMarks.Begin();
        takeStarted = DateTime.UtcNow;
        Early.NewTake();
        voice.Start(
            serviceUrl,
            voiceContinuous,
            onPartial: partial =>
            {
                if (!IsListening || deliveringTake) return;
                if (!SpeechOutput.Shared.BargeIn(partial) && SpeechOutput.Shared.IsLikelyEcho(partial)) return;
                Text = Vocabulary.Correct(partial, AppPrefs.Shared.Vocabulary);
                Early.Heard(Text); // the service leaves out its own voice (early.js)
                pointMarks.HeardSoFar(Text);
                Notify();
            },
            onUtterance: utt =>
            {
                if (!IsListening || deliveringTake) return;
                var heard = Vocabulary.Correct(utt, AppPrefs.Shared.Vocabulary).Trim();
                if (heard.Length == 0) return;
                pointer = PointerContext.Capture() ?? pointer;
                var point = pointMarks.Finish();
                if (voiceContinuous)
                {
                    // The mic stays live for the next sentence. A reply can be playing at the same time: AEC plus the
                    // TTS-text echo check keep its own voice out, while a real interruption stops the reply at once.
                    if (SpeechOutput.Shared.IsLikelyEcho(heard)) return;
                    Text = "";
                    Notify();
                    DeliverVoice(heard, point);
                    return;
                }
                deliveringTake = true;
                StopListeningSession(); // close mic NOW so TTS reply is never recorded back into the mic
                DeliverVoice(heard, point);
                deliveringTake = false;
            },
            onLevel: PushLevel,
            onEnd: TakeEnded);
        Notify();
    }

    void TakeEnded(string? final, string? error)
    {
        if (deliveringTake) return;
        var heard = Vocabulary.Correct(final ?? "", AppPrefs.Shared.Vocabulary).Trim();
        var age = DateTime.UtcNow - takeStarted;
        voiceQuickEmptyTakes = heard.Length == 0 && age < TimeSpan.FromSeconds(1.5) ? voiceQuickEmptyTakes + 1 : 0;
        var wasActive = IsListening;
        var point = pointMarks.Finish();
        StopListeningSession();
        if (heard.Length > 0)
        {
            deliveringTake = true;
            DeliverVoice(heard, point);
            deliveringTake = false;
            return;
        }
        // Voice mode stays on: a quiet pause starts the next take at once. A session that fails while it is still
        // starting gives up (and surfaces the error); one that fails after running a while is simply restarted.
        var recoverable = error is null ? voiceQuickEmptyTakes < 3 : age > TimeSpan.FromSeconds(5);
        if (voiceContinuous && recoverable) { Listen(); return; }
        var emptyLoop = voiceQuickEmptyTakes >= 3;
        ClearVoiceMode();
        // Quiet pauses (error == null) return to idle cleanly; real mic/ASR errors always surface even if fast.
        if (wasActive && (!string.IsNullOrWhiteSpace(error) || emptyLoop)) VoiceFailed(error ?? Loc.T("Voice_KeepsStopping"));
        Notify();
    }

    /// <summary>Closes the microphone for this take. Voice mode itself stays on until the user ends it.</summary>
    void StopListeningSession(bool exitVoiceMode = false)
    {
        if (exitVoiceMode) ClearVoiceMode();
        var wasListening = IsListening;
        IsListening = false;
        pointMarks.End();
        if (wasListening) { try { voice.Stop(); } catch { } }
        Text = "";
        Notify();
    }

    void DeliverVoice(string heard, Dictionary<string, object?>? point = null)
    {
        var checkIntent = voiceChecksIntent;
        var rewrite = AppPrefs.Shared.VoiceRewrite;
        var vocabulary = Vocabulary.Terms(AppPrefs.Shared.Vocabulary);
        var spoken = SpeechOutput.Shared.RecentLines;
        SpeechOutput.Shared.BargeIn(heard); // engines without partial results interrupt when the words arrive whole
        // Voice-feedback commands ("别说话了", "stop talking") match locally, as src/agent/voicecmd.js does: no round trip.
        if (VoiceCommands.Feedback(heard) is bool feedback)
        {
            SetVoiceFeedback(feedback);
            ArmVoiceResume();
            return;
        }
        var settled = Early.Settle(heard);
        // Local UI commands (open/click/type/search...) skip the intent-model round trip entirely (0 ms).
        if (IsDirectAction(heard))
        {
            ListeningStatus = Loc.Format("Voice_Sent", heard);
            Notify();
            var prevDirect = deliveryChain;
            deliveryChain = Task.Run(async () =>
            {
                await prevDirect;
                await settled();
                dispatcher.TryEnqueue(() =>
                {
                    Submit(heard, point, fromVoice: true);
                    VoiceListeningSent(heard);
                    ArmVoiceResume();
                });
            });
            return;
        }
        if (!checkIntent)
        {
            // Push-to-talk is one-shot dictation: send the words as soon as they settle. Rewriting is optional and
            // used to stall every take for its full 2 s model timeout; the original words are submitted instead.
            ListeningStatus = Loc.Format("Voice_Sent", heard);
            Notify();
            DeliverPushToTalk(heard, settled, point);
            return;
        }

        ListeningStatus = Loc.Format("Voice_Checking", heard);
        Notify();
        var prevChain = deliveryChain;
        deliveryChain = Task.Run(async () =>
        {
            await prevChain;
            await settled();
            // Voice mode needs to feel like a conversation, not a form: a slow intent model must not add its full
            // timeout to every turn. The server still filters clear chatter; a slow answer falls back to accepting.
            var verdict = await client.IntentAsync(heard, rewrite: rewrite, vocabulary: vocabulary, timeoutSeconds: 2, spoken: spoken, timeoutMs: 500);
            dispatcher.TryEnqueue(() =>
            {
                if (verdict?.Feedback is bool on) { SetVoiceFeedback(on); ArmVoiceResume(); return; }
                if (verdict is { Instruction: false })
                {
                    VoiceListeningStatus("Voice_NotForMe", heard);
                    ArmVoiceResume();
                    return;
                }
                var sent = verdict?.Text ?? heard;
                ListeningStatus = Loc.Format("Voice_Sent", sent);
                Notify();
                Submit(sent, point, fromVoice: true);
                VoiceListeningSent(sent);
                ArmVoiceResume();
            });
        });
    }

    void VoiceFailed(string message)
    {
        if (Phase != HudPhase.Running) Phase = HudPhase.Failed;
        Activity = message;
        VoiceFix = voice.Trouble;
    }

    /// <summary>The failed take has a setting to change: the output card offers to open it and stays until closed.</summary>
    public SpeechTrouble VoiceFix { get; private set; }

    /// <summary>Opens Settings &gt; Voice (HudWindow).</summary>
    public Action? OpenSettings { get; set; }

    /// <summary>Opens where <see cref="VoiceFix"/> is fixed: Windows privacy or sound settings, or Settings &gt; Voice for X-ASR.</summary>
    public void FixVoice()
    {
        if (VoiceFix == SpeechTrouble.NoRecognizer) { VoiceMenuCard.RequestVoicePane(); OpenSettings?.Invoke(); }
        else SpeechTroubles.OpenWindowsSettings(VoiceFix);
    }

    void PushLevel(double level)
    {
        for (var i = 0; i < levels.Length - 1; i++) levels[i] = levels[i + 1];
        levels[^1] = Math.Clamp(level, 0.12, 1.0);
        LevelsChanged?.Invoke();
    }

    bool deliveringTake;
    DateTime runStartedAt;

    static readonly System.Text.RegularExpressions.Regex DirectActionRx = new(
        @"^\s*(?:请帮我|请|帮我|麻烦帮我|麻烦|替我|给我|现在|立刻)?\s*(?:打开|启动|开启|开一下|点开|关闭|关掉|退出|点击一下|点一下|点击|按下|按一下|输入|打出来|键入|搜索一下|搜一下|搜索|搜下|查找|查一下|播放|暂停|切换|切到|删除|删掉|下载|安装|卸载|运行|执行|截图|截屏|复制|粘贴|剪切|保存|另存|发送|新建|创建|返回|后退|最大化|最小化|滚动|往下|往上|访问|转到|刷新|回车)" +
        @"|^\s*(?:please\s+|can\s+you\s+)?(?:open|launch|close|click|press|type|search|play|pause|switch|delete|download|install|run|screenshot|copy|paste|save|send|create|scroll|navigate|refresh)\b",
        System.Text.RegularExpressions.RegexOptions.IgnoreCase | System.Text.RegularExpressions.RegexOptions.Compiled);

    internal static bool IsDirectAction(string text) => text.Length > 0 && text.Length <= 80 && DirectActionRx.IsMatch(text);
}

public sealed partial class HudModel
{
    /// <summary>A point shot was kept: the listening line says so for a moment (PointMarks).</summary>
    void PointShot(int n)
    {
        if (!IsListening) return;
        var line = ListeningStatus;
        var saved = Loc.Format("Point_Saved", n);
        ListeningStatus = saved;
        Notify();
        var t = dispatcher.CreateTimer();
        t.Interval = TimeSpan.FromSeconds(1.5);
        t.IsRepeating = false;
        t.Tick += (_, _) => { if (ListeningStatus == saved) { ListeningStatus = line; Notify(); } };
        t.Start();
    }
}
