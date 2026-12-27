using System.Linq;
using System.Runtime.InteropServices;
using System.Text.Json;
using Windows.Media.Core;
using Windows.Media.Playback;
using Windows.Storage;
using Windows.Storage.Streams;
using Windows.Media.SpeechSynthesis;

namespace codeSkydive.CommandBar;

/// <summary>
/// Text-to-speech playback for planner replies and settings previews. Writes synthesized audio to a temp .wav file
/// (never MIME-bound InMemoryRandomAccessStream, which failed MediaFailed silently on audio/wav), plays it via
/// MediaPlayer + StorageFile checking for MediaEnded, then falls back to winmm PlaySound and the Windows system voice.
/// </summary>
public sealed partial class SpeechOutput
{
    const uint SND_FILENAME = 0x00020000, SND_NODEFAULT = 0x00000002;
    [DllImport("winmm.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool PlaySound(string? pszSound, nint hmod, uint fdwSound);

    readonly object ttsLock = new();
    CancellationTokenSource? ttsCts;
    MediaPlayer? ttsPlayer;
    int ttsGen;
    bool ttsSpeaking;
    bool ttsBusy;
    string? ttsKey;
    string? lastEngineLabel;

    public bool TtsSpeaking => ttsSpeaking;
    /// <summary>From the synthesis request until the last audio finishes (or is stopped): a reply is still coming.</summary>
    public bool TtsBusy { get { lock (ttsLock) return ttsBusy; } }
    public string? LastTtsEngineLabel => lastEngineLabel;
    public event Action? TtsStateChanged;

    /// <summary>Speaks <paramref name="text"/> through the TTS pipeline; never throws into UI event handlers.</summary>
    public async Task SpeakTextAsync(string text, CancellationToken cancellationToken = default)
    {
        var gen = 0;
        string? key = null;
        try
        {
            if (!codeSkydive.Win.Shell.AppPrefs.Shared.SpeakReplies) return;
            if (string.IsNullOrWhiteSpace(text)) return;
            StopSpeaking();
            CancellationTokenSource linked;
            lock (ttsLock)
            {
                linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                ttsCts = linked;
                ttsBusy = true;
                gen = ++ttsGen;
                key = $"tts-{gen}";
                ttsKey = key;
            }
            Words(text, key);
            TtsAudio audio;
            try { audio = await new SpeechSynthesisClient().SynthesizeAsync(text, linked.Token); }
            catch (OperationCanceledException) { return; }
            catch (Exception ex)
            {
                codeSkydive.Win.Shell.CrashLog.Write("tts synth request", ex);
                audio = new TtsAudio(null, null, codeSkydive.Win.Strings.TtsStrings.T("Tts_System"), true, "unreachable");
            }
            if (gen != ttsGen || linked.IsCancellationRequested) return;
            if (audio.Bytes is { Length: > 0 } && !audio.UseSystemFallback)
            {
                var path = TempWavPath(gen, "svc");
                try
                {
                    await File.WriteAllBytesAsync(path, audio.Bytes, linked.Token);
                    if (await PlayWavFileAsync(path, audio.EngineLabel, linked.Token, gen)) { LogSpoke(audio.EngineLabel, text); return; }
                    if (gen != ttsGen || linked.IsCancellationRequested) return;
                    if (await PlaySoundFileAsync(path, linked.Token, gen)) { LogSpoke("winmm-service", text); return; }
                }
                finally { TryDelete(path); }
            }
            if (gen != ttsGen || linked.IsCancellationRequested) return;
            await PlaySystemVoiceAsync(text, linked.Token, gen);
        }
        catch (Exception ex)
        {
            try { codeSkydive.Win.Shell.CrashLog.Write("tts playback", ex); } catch { }
            SetTtsSpeaking(false, null);
        }
        finally
        {
            lock (ttsLock) { if (gen != 0 && gen == ttsGen) ttsBusy = false; }
            if (key is not null) EndWords(key);
        }
    }

    static string TempWavPath(int gen, string tag) =>
        Path.Combine(Path.GetTempPath(), $"codeskydive-tts-{tag}-{gen}-{Guid.NewGuid():N}.wav");

    static void TryDelete(string path) { try { if (File.Exists(path)) File.Delete(path); } catch { } }

    void LogSpoke(string engine, string text)
    {
        try { codeSkydive.Win.Shell.CrashLog.Write($"tts: spoke via {engine} ({text.Length} chars)", null); } catch { }
    }

    async Task<bool> PlayWavFileAsync(string path, string label, CancellationToken ct, int gen)
    {
        MediaPlayer? player = null;
        try
        {
            var file = await StorageFile.GetFileFromPathAsync(path).AsTask(ct);
            if (ct.IsCancellationRequested || gen != ttsGen) return false;
            player = new MediaPlayer();
            lock (ttsLock) { if (gen == ttsGen) ttsPlayer = player; }
            if (gen != ttsGen) { CleanupPlayer(player, null); return false; }
            SetTtsSpeaking(true, label);
            var done = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            player.MediaEnded += (_, _) => done.TrySetResult(true);
            player.MediaFailed += (_, e) =>
            {
                try { codeSkydive.Win.Shell.CrashLog.Write($"tts media failed: {e.ErrorMessage}", null); } catch { }
                done.TrySetResult(false);
            };
            using var reg = ct.Register(() => done.TrySetResult(false));
            player.Source = MediaSource.CreateFromStorageFile(file);
            ApplyPlaybackRate(player);
            ApplyPlaybackVolume(player);
            player.Play();
            var timeout = Task.Delay(TimeSpan.FromSeconds(Math.Clamp(new FileInfo(path).Length / 24000.0 + 8, 12, 180)));
            var winner = await Task.WhenAny(done.Task, timeout);
            return ReferenceEquals(winner, done.Task) && await done.Task;
        }
        catch (OperationCanceledException) { return false; }
        catch (Exception ex)
        {
            try { codeSkydive.Win.Shell.CrashLog.Write("tts wav playback", ex); } catch { }
            return false;
        }
        finally
        {
            CleanupPlayer(player, null);
            if (gen == ttsGen) SetTtsSpeaking(false, label);
        }
    }

    async Task<bool> PlaySoundFileAsync(string path, CancellationToken ct, int gen)
    {
        try
        {
            SetTtsSpeaking(true, "Windows WAV");
            var ok = await Task.Run(() => PlaySound(path, nint.Zero, SND_FILENAME | SND_NODEFAULT), CancellationToken.None);
            var played = ok && !ct.IsCancellationRequested && gen == ttsGen;
            if (!played) try { PlaySound(null, nint.Zero, 0); } catch { }
            return played;
        }
        catch (Exception ex)
        {
            try { codeSkydive.Win.Shell.CrashLog.Write("tts playsound", ex); } catch { }
            return false;
        }
        finally { if (gen == ttsGen) SetTtsSpeaking(false, null); }
    }

    async Task PlaySystemVoiceAsync(string text, CancellationToken ct, int gen)
    {
        string? path = null;
        try
        {
            using var synth = new SpeechSynthesizer();
            var cjk = text.Any(c => c >= 0x4E00 && c <= 0x9FFF);
            var preferred = SpeechSynthesizer.AllVoices.FirstOrDefault(v => cjk
                ? v.Language.StartsWith("zh", StringComparison.OrdinalIgnoreCase)
                : v.Language.StartsWith("en", StringComparison.OrdinalIgnoreCase));
            if (preferred is not null) synth.Voice = preferred;
            using var voiceStream = await synth.SynthesizeTextToStreamAsync(text).AsTask(ct);
            if (ct.IsCancellationRequested || gen != ttsGen) return;
            path = TempWavPath(gen, "sys");
            using (var reader = new DataReader(voiceStream.GetInputStreamAt(0)))
            {
                await reader.LoadAsync((uint)voiceStream.Size).AsTask(ct);
                var bytes = new byte[reader.UnconsumedBufferLength];
                reader.ReadBytes(bytes);
                await File.WriteAllBytesAsync(path, bytes, ct);
            }
            var label = codeSkydive.Win.Strings.TtsStrings.T("Tts_System");
            if (await PlayWavFileAsync(path, label, ct, gen)) { LogSpoke("system-mediaplayer", text); return; }
            if (ct.IsCancellationRequested || gen != ttsGen) return;
            if (await PlaySoundFileAsync(path, ct, gen)) { LogSpoke("system-winmm", text); return; }
            codeSkydive.Win.Shell.CrashLog.Write("tts: system voice failed to play on both MediaPlayer and PlaySound", null);
        }
        catch (OperationCanceledException) { }
        catch (Exception ex)
        {
            try { codeSkydive.Win.Shell.CrashLog.Write("tts system voice", ex); } catch { }
        }
        finally
        {
            if (path is not null) TryDelete(path);
            if (gen == ttsGen) SetTtsSpeaking(false, null);
        }
    }

    void CleanupPlayer(MediaPlayer? player, IRandomAccessStream? stream)
    {
        lock (ttsLock) { if (player is not null && ReferenceEquals(ttsPlayer, player)) ttsPlayer = null; }
        if (player is not null)
        {
            try { player.Pause(); } catch { }
            try { player.Source = null; } catch { }
            try { player.Dispose(); } catch { }
        }
        try { stream?.Dispose(); } catch { }
    }

    static void ApplyPlaybackRate(MediaPlayer player)
    {
        try { player.PlaybackSession.PlaybackRate = ReadTtsRate(); } catch { }
    }

    static void ApplyPlaybackVolume(MediaPlayer player)
    {
        try { player.Volume = Math.Clamp(codeSkydive.Win.Shell.AppPrefs.Shared.VoiceVolume, 0.0, 1.0); } catch { }
    }

    static double ReadTtsRate()
    {
        try
        {
            var file = Path.Combine(codeSkydive.Win.Shell.AppPrefs.StateDir, "tts-settings.json");
            if (!File.Exists(file)) return 1.0;
            using var doc = JsonDocument.Parse(File.ReadAllText(file));
            if (doc.RootElement.TryGetProperty("rate", out var r) && r.ValueKind == JsonValueKind.Number && r.TryGetDouble(out var v))
                return Math.Clamp(v, 0.5, 2.0);
        }
        catch { }
        return 1.0;
    }

    /// <summary>Stops any TTS playback at once; safe from UI clicks, disposed sources or barge-in hooks.</summary>
    public void StopSpeaking()
    {
        CancellationTokenSource? oldCts;
        MediaPlayer? oldPlayer;
        string? oldKey;
        lock (ttsLock)
        {
            ttsGen++;
            ttsBusy = false;
            oldKey = ttsKey; ttsKey = null;
            oldCts = ttsCts; ttsCts = null;
            oldPlayer = ttsPlayer; ttsPlayer = null;
        }
        try { PlaySound(null, nint.Zero, 0); } catch { }
        if (oldCts is not null)
        {
            try { oldCts.Cancel(); } catch { }
            try { oldCts.Dispose(); } catch { }
        }
        if (oldPlayer is not null)
        {
            try { oldPlayer.Pause(); } catch { }
            try { oldPlayer.Source = null; } catch { }
            try { oldPlayer.Dispose(); } catch { }
        }
        if (oldKey is not null) EndWords(oldKey);
        SetTtsSpeaking(false, null);
    }

    void SetTtsSpeaking(bool on, string? label)
    {
        ttsSpeaking = on;
        lastEngineLabel = on ? label : null;
        try { TtsStateChanged?.Invoke(); } catch { }
    }
}
