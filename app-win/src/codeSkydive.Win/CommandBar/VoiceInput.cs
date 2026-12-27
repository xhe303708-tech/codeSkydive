using codeSkydive.Win.Shell;
using Microsoft.UI.Dispatching;

namespace codeSkydive.CommandBar;

/// <summary>One voice input session with the engine picked in Voice capsule or Settings &gt; Voice (local, Doubao or Windows speech).</summary>
public sealed class VoiceInput : IDisposable
{
    readonly DispatcherQueue dispatcher;
    readonly MicCapture mic = new();
    WindowsSpeechAsr? winAsr;
    SapiSpeechAsr? sapiAsr;
    DoubaoAsr? doubaoAsr;
    LocalAsr? localAsr;
    DispatcherQueueTimer? silenceTimer;
    DispatcherQueueTimer? finalTimer;
    Action<string?, string?>? onEnd;
    string latest = "", committed = "", lastFinalText = "";
    DateTime lastChange = DateTime.UtcNow, lastActivity = DateTime.UtcNow, takeStartedAt = DateTime.UtcNow;
    long lastFinalTicks;
    /// <summary>UTC ticks of the last microphone chunk for the 3 s watchdog; 0 when unwatched.</summary>
    long lastPcm;
    bool streamingUtterances;
    bool finishing;
    int generation;

    string activeEngineLabel = "";

    /// <summary>What the bar shows while this take listens; <see cref="EngineLabelChanged"/> follows a change.</summary>
    public string ActiveEngineLabel
    {
        get => activeEngineLabel;
        private set { if (activeEngineLabel == value) return; activeEngineLabel = value; EngineLabelChanged?.Invoke(); }
    }

    /// <summary>The label changed after <see cref="Start"/> returned, e.g. when Windows speech fell back to a local model.</summary>
    public event Action? EngineLabelChanged;

    /// <summary>Why the last take could not start, when the user has a setting to change; else None.</summary>
    public SpeechTrouble Trouble { get; private set; }

    public VoiceInput(DispatcherQueue dispatcher) => this.dispatcher = dispatcher;

    /// <summary>The engine a take uses now: (kind, local model id or language tag, Doubao credentials).</summary>
    public static (string Kind, string Arg, DoubaoAsr.Credentials? Creds) Resolve(AppPrefs prefs)
    {
        if (LocalVoiceModels.ModelId(prefs.SpeechEngine) is { } id)
        {
            var store = LocalVoiceModels.Shared;
            if (store.List is null || store.Model(id)?.Installed == true) return ("local", id, null);
        }
        if (prefs.SpeechEngine == "doubao" && DoubaoToken.Credentials(prefs.DoubaoAppId) is { } creds)
            return ("doubao", "", creds);
        return ("windows", SpeechLanguages.Resolve(prefs.SpeechLanguage), null);
    }

    /// <summary>
    /// The name of the engine picked in the menu when <see cref="Resolve"/> left it for Windows speech (Doubao without an
    /// App ID and Access Token, a local model not installed), else null.
    /// </summary>
    static string? Unready(AppPrefs prefs)
    {
        if (LocalVoiceModels.ModelId(prefs.SpeechEngine) is { } id) return LocalVoiceModels.Shared.Model(id)?.DisplayName ?? id;
        return prefs.SpeechEngine switch
        {
            "doubao" => Loc.T("Voice_DoubaoName"),
            _ => null,
        };
    }

    public async void Start(
        string serviceUrl,
        bool continuous,
        Action<string> onPartial,
        Action<string> onUtterance,
        Action<double> onLevel,
        Action<string?, string?> onEnd)
    {
        Stop();
        this.onEnd = onEnd;
        latest = ""; committed = ""; lastFinalText = ""; lastFinalTicks = 0;
        streamingUtterances = continuous;
        finishing = false;
        lastChange = lastActivity = takeStartedAt = DateTime.UtcNow;
        var take = ++generation;
        Trouble = SpeechTrouble.None;
        Interlocked.Exchange(ref lastPcm, 0);
        var scripted = global::codeSkydive.Win.Shell.EnvCompat.Get("CODESKYDIVE_VOICE_FILE");
        var (kind, arg, creds) = Resolve(AppPrefs.Shared);

        var via = kind == "local" ? "local:" + arg : kind;

        void OnMain(Action body) => dispatcher.TryEnqueue(() => { if (take == generation) body(); });
        void Partial(string p) => OnMain(() => {
            var next = streamingUtterances ? p : JoinSpeech(committed, p);
            if (!string.Equals(next, latest, StringComparison.Ordinal)) { latest = next; if (next.Length > 0) lastChange = DateTime.UtcNow; }
            if (p.Trim().Length > 0) lastActivity = DateTime.UtcNow; onPartial(latest);
        });
        void Utterance(string u) => OnMain(() => {
            if (u.Trim().Length == 0) return;
            if (!string.IsNullOrEmpty(scripted)) CrashLog.Write($"voice: heard \"{u}\" ({via})", null);
            if (streamingUtterances) { latest = ""; lastActivity = DateTime.UtcNow; onPartial(""); onUtterance(u); return; }
            var nowT = DateTime.UtcNow;
            if (string.Equals(u, lastFinalText, StringComparison.Ordinal) && nowT.Ticks - lastFinalTicks < TimeSpan.TicksPerSecond) return;
            lastFinalText = u; lastFinalTicks = nowT.Ticks; committed = JoinSpeech(committed, u); latest = committed; lastChange = lastActivity = nowT; onPartial(latest);
        });

        // Local models and Doubao stream the microphone themselves.
        void Stream(string engine, string label)
        {
            ActiveEngineLabel = label;
            if (kind == "windows") CrashLog.Write($"voice: Windows speech fell back to {engine}", null);
            via = engine == "doubao" ? engine : "local:" + engine;
            Action<byte[]> feed;
            if (engine == "doubao")
            {
                doubaoAsr = new DoubaoAsr(creds!, Hotwords(AppPrefs.Shared.Vocabulary), Partial, Utterance,
                    () => OnMain(() => End(null)), err => OnMain(() => End(err)));
                feed = pcm => doubaoAsr?.AppendPcm(pcm);
            }
            else
            {
                // A local model that takes a word list (Qwen3-ASR) hears the vocabulary too.
                var query = new Dictionary<string, string> { ["phrases"] = string.Join(",", Hotwords(AppPrefs.Shared.Vocabulary)) };
                localAsr = new LocalAsr(serviceUrl, engine, Partial, Utterance, () => OnMain(() => End(null)),
                    err => OnMain(() => End(err)), query);
                feed = pcm => localAsr?.AppendPcm(pcm);
            }
            // The microphone watchdog: armed now, so a capture that never delivers is caught too.
            var watched = string.IsNullOrEmpty(scripted);
            if (watched) Interlocked.Exchange(ref lastPcm, DateTime.UtcNow.Ticks);
            var inner = feed;
            feed = pcm => { if (watched) Interlocked.Exchange(ref lastPcm, DateTime.UtcNow.Ticks); inner(pcm); };
            var micErr = mic.Start(feed, lvl => OnMain(() => onLevel(lvl)), scripted);
            if (micErr is not null) { CrashLog.Write($"voice: mic start failed {micErr}", null); Trouble = SpeechTrouble.NoMic; End(SpeechTroubles.Guide(SpeechTrouble.NoMic, "", micErr)); return; }
            StartSilenceTimer();
        }

        // Every engine records the microphone. With microphone access off, Windows hands out silence without an error,
        // so a take would listen forever and hear nothing: say what to turn on instead.
        if (string.IsNullOrEmpty(scripted) && SpeechTroubles.Microphone() is not SpeechTrouble.None and var micTrouble)
        {
            CrashLog.Write($"voice: microphone unusable ({micTrouble})", null);
            Trouble = micTrouble;
            End(SpeechTroubles.Guide(micTrouble, "", null));
            return;
        }

        if (kind == "local") { Stream(arg, Loc.T("Voice_Listening")); return; }
        if (kind == "doubao" && creds is not null) { Stream("doubao", Loc.T("Voice_ListeningDoubao")); return; }

        // The menu still ticks the picked engine: say that this take falls back to Windows speech, and why.
        ActiveEngineLabel = Unready(AppPrefs.Shared) is { } picked
            ? Loc.Format("Voice_FallbackWindows", picked, SpeechLanguages.Name(arg))
            : Loc.Format("Voice_ListeningIn", SpeechLanguages.Name(arg));
        // A lightweight mic RMS meter alongside Windows speech keeps the waveform live.
        _ = mic.Start(_ => { }, lvl => OnMain(() => onLevel(lvl)));
        void Heard(string utt) => OnMain(() =>
        {
            if (!string.IsNullOrEmpty(scripted)) CrashLog.Write($"voice: heard \"{utt}\" (windows{(sapiAsr is null ? "" : ":offline")} {arg})", null);
            lastActivity = DateTime.UtcNow;
            if (continuous) { latest = ""; onPartial(""); onUtterance(utt); }
            else { latest = utt; lastChange = DateTime.UtcNow; onPartial(utt); }
        });
        void Finished() => OnMain(() => End(null));
        void Failed(string msg) => OnMain(() => End(msg));

        string? err = null;
        var trouble = SpeechTrouble.None;
        if (WindowsSpeechAsr.IsLanguageSupported(arg))
        {
            var asr = new WindowsSpeechAsr();
            winAsr = asr;
            err = await asr.StartAsync(arg, Partial, Heard, Finished, Failed);
            if (take != generation || !ReferenceEquals(winAsr, asr)) { asr.Dispose(); return; }
            if (err is null)
            {
                if (finishing) _ = asr.FinishAsync();
                else StartSilenceTimer();
                return;
            }
            trouble = asr.Trouble;
            winAsr = null;
            asr.Dispose();
        }
        // Online speech recognition is off, no dictation pack serves the language or the recognizer refused to start.
        // A local model the user installed hears far better than the offline desktop recognizer (SAPI),
        // and needs nothing from Windows speech.
        if (trouble != SpeechTrouble.None && Fallback()) return;
        if (SapiSpeechAsr.Find(arg) is not null)
        {
            var sapi = new SapiSpeechAsr();
            sapiAsr = sapi;
            var sapiErr = sapi.Start(arg, scripted, Partial, Heard, Finished, Failed);
            if (sapiErr is null)
            {
                ActiveEngineLabel = Loc.Format("Voice_ListeningOffline", SpeechLanguages.Name(arg));
                if (finishing) sapi.Finish();
                else StartSilenceTimer();
                return;
            }
            trouble = SpeechTroubles.Worst(trouble, sapi.Trouble);
            err ??= sapiErr;
            sapiAsr = null;
            sapi.Dispose();
        }
        else trouble = SpeechTroubles.Worst(trouble, SpeechTrouble.NoRecognizer);
        if (Fallback()) return;
        var guide = SpeechTroubles.Guide(trouble, SpeechLanguages.Name(arg), err);
        CrashLog.Write($"voice: no recognizer started ({trouble}): {err}", null);
        Trouble = trouble;
        End(guide);

        bool Fallback()
        {
            // A local model cannot hear either when the microphone itself is the problem.
            if (trouble is SpeechTrouble.MicDenied or SpeechTrouble.NoMic) return false;
            if (InstalledModel() is { } model) { Stream(model.Id, Loc.T("Voice_Listening")); return true; }
            return false;
        }
    }

    /// <summary>The installed local model to use when Windows speech cannot start: the recommended one first.</summary>
    static LocalVoiceModel? InstalledModel() =>
        LocalVoiceModels.Shared.Installed.OrderByDescending(m => m.Recommended).FirstOrDefault();

    /// <summary>Vocabulary terms for Doubao's hotwords and local model phrases: "heard =&gt; meant" contributes what is meant.</summary>
    static string[] Hotwords(string vocabulary) => Vocabulary.Terms(vocabulary);

    /// <summary>Appends one ASR segment to the running sentence (space only between Latin letters/digits).</summary>
    static string JoinSpeech(string a, string b) => (a = a.Trim()).Length == 0 ? b.Trim() :
        (b = b.Trim()).Length == 0 ? a : a[^1] < 128 && char.IsLetterOrDigit(a[^1]) && b[0] < 128 && char.IsLetterOrDigit(b[0]) ? a + " " + b : a + b;

    void StartSilenceTimer()
    {
        silenceTimer = dispatcher.CreateTimer();
        silenceTimer.Interval = TimeSpan.FromMilliseconds(200);
        silenceTimer.Tick += (_, _) =>
        {
            var now = DateTime.UtcNow; var pcm = Interlocked.Read(ref lastPcm);
            if (pcm != 0 && (now - new DateTime(pcm, DateTimeKind.Utc)).TotalSeconds > 3) { End(Loc.T("Voice_MicStopped")); return; }
            if (string.IsNullOrEmpty(latest) && (now - lastActivity).TotalSeconds > (streamingUtterances ? 45 : 12)) { FinishNow(); return; }
            if (!streamingUtterances && !string.IsNullOrEmpty(latest) && (now - lastChange).TotalSeconds > 1.25) { FinishNow(); return; }
            if (!streamingUtterances && (now - takeStartedAt).TotalSeconds > 30) FinishNow();
        };
        silenceTimer.Start();
    }

    public void FinishNow()
    {
        if (finalTimer is not null) return;
        finishing = true;
        silenceTimer?.Stop();
        mic.Stop();
        doubaoAsr?.Finish();
        localAsr?.Finish();
        if (winAsr is not null) _ = winAsr.FinishAsync();
        sapiAsr?.Finish();
        finalTimer = dispatcher.CreateTimer();
        finalTimer.Interval = TimeSpan.FromSeconds(1.5);
        finalTimer.IsRepeating = false;
        finalTimer.Tick += (_, _) => End(null);
        finalTimer.Start();
    }

    public void Stop()
    {
        onEnd = null;
        End(null);
    }

    void End(string? error)
    {
        Interlocked.Exchange(ref lastPcm, 0);
        finishing = false;
        silenceTimer?.Stop(); silenceTimer = null; finalTimer?.Stop(); finalTimer = null;
        mic.Stop();
        doubaoAsr?.Dispose(); doubaoAsr = null;
        localAsr?.Dispose(); localAsr = null;
        winAsr?.Dispose(); winAsr = null;
        sapiAsr?.Dispose(); sapiAsr = null;
        var cb = onEnd;
        onEnd = null;
        if (error is not null) CrashLog.Write($"voice: end error: {error}", null);
        cb?.Invoke(error is null ? latest : null, error);
    }

    public void Dispose() => Stop();
}
