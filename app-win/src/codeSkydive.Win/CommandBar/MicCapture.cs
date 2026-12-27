using System.Runtime.InteropServices;
using NAudio.CoreAudioApi;
using NAudio.Wave;

namespace codeSkydive.CommandBar;

/// <summary>
/// Captures 16 kHz mono 16-bit PCM audio from the default Windows microphone. WASAPI communications mode is tried
/// first so Windows can run acoustic echo cancellation, noise suppression and automatic gain; winmm is the fallback.
/// A scripted WAV file replaces the microphone when <c>CODESKYDIVE_VOICE_FILE</c> is set.
/// </summary>
public sealed class MicCapture : IDisposable
{
    const int SampleRate = 16000;
    const int BufferCount = 4;
    const int BufferBytes = 3200; // 100 ms of 16 kHz mono s16le
    const uint CALLBACK_FUNCTION = 0x00030000;
    const uint WIM_DATA = 0x3C0;
    const uint WAVE_MAPPER = unchecked((uint)-1);

    [StructLayout(LayoutKind.Sequential)]
    struct WAVEFORMATEX
    {
        public ushort wFormatTag, nChannels;
        public uint nSamplesPerSec, nAvgBytesPerSec;
        public ushort nBlockAlign, wBitsPerSample, cbSize;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct WAVEHDR
    {
        public nint lpData;
        public uint dwBufferLength, dwBytesRecorded;
        public nint dwUser;
        public uint dwFlags, dwLoops;
        public nint lpNext, reserved;
    }

    delegate void WaveInProc(nint hwi, uint uMsg, nint dwInstance, nint dwParam1, nint dwParam2);

    [DllImport("winmm.dll")] static extern uint waveInOpen(out nint phwi, uint uDeviceID, ref WAVEFORMATEX pwfx, WaveInProc dwCallback, nint dwInstance, uint fdwOpen);
    [DllImport("winmm.dll")] static extern uint waveInPrepareHeader(nint hwi, nint pwh, uint cbwh);
    [DllImport("winmm.dll")] static extern uint waveInUnprepareHeader(nint hwi, nint pwh, uint cbwh);
    [DllImport("winmm.dll")] static extern uint waveInAddBuffer(nint hwi, nint pwh, uint cbwh);
    [DllImport("winmm.dll")] static extern uint waveInStart(nint hwi);
    [DllImport("winmm.dll")] static extern uint waveInReset(nint hwi);
    [DllImport("winmm.dll")] static extern uint waveInClose(nint hwi);

    readonly WaveInProc callback;
    readonly List<(nint Header, GCHandle BufferHandle, byte[] Buffer)> buffers = [];
    readonly object wasapiGate = new();
    readonly List<byte> wasapiPending = [];
    WasapiRecorder? wasapi;
    nint handle;
    volatile bool running;
    Action<byte[]>? onPcm;
    Action<double>? onLevel;
    CancellationTokenSource? scriptedCts;

    public MicCapture() => callback = OnWaveIn;

    public string? Start(Action<byte[]> onPcm, Action<double> onLevel, string? scriptedWavPath = null)
    {
        Stop();
        this.onPcm = onPcm;
        this.onLevel = onLevel;

        if (!string.IsNullOrEmpty(scriptedWavPath) && File.Exists(scriptedWavPath))
        {
            running = true;
            scriptedCts = new CancellationTokenSource();
            var ct = scriptedCts.Token;
            _ = Task.Run(() => FeedWavFile(scriptedWavPath, ct), ct);
            return null;
        }

        if (StartWasapi() is null) return null;

        var fmt = new WAVEFORMATEX
        {
            wFormatTag = 1, // PCM
            nChannels = 1,
            nSamplesPerSec = SampleRate,
            wBitsPerSample = 16,
            nBlockAlign = 2,
            nAvgBytesPerSec = SampleRate * 2,
            cbSize = 0,
        };
        var res = waveInOpen(out handle, WAVE_MAPPER, ref fmt, callback, 0, CALLBACK_FUNCTION);
        if (res != 0) return $"Microphone could not open (winmm error {res})";

        var hdrSize = (uint)Marshal.SizeOf<WAVEHDR>();
        for (var i = 0; i < BufferCount; i++)
        {
            var buf = new byte[BufferBytes];
            var pin = GCHandle.Alloc(buf, GCHandleType.Pinned);
            var hdrPtr = Marshal.AllocHGlobal((int)hdrSize);
            Marshal.StructureToPtr(new WAVEHDR { lpData = pin.AddrOfPinnedObject(), dwBufferLength = BufferBytes }, hdrPtr, false);
            waveInPrepareHeader(handle, hdrPtr, hdrSize);
            waveInAddBuffer(handle, hdrPtr, hdrSize);
            buffers.Add((hdrPtr, pin, buf));
        }

        running = true;
        res = waveInStart(handle);
        if (res != 0) { Stop(); return $"Microphone could not start (winmm error {res})"; }
        return null;
    }

    /// <summary>The default microphone through WASAPI communications mode: Windows' echo-cancellation capture path.</summary>
    string? StartWasapi()
    {
        WasapiRecorder? recorder = null;
        try
        {
            recorder = new WasapiRecorderBuilder()
                .WithFormat(new WaveFormat(SampleRate, 16, 1))
                .WithBufferLength(50)
                .WithCommunicationsMode()
                .Build();
            if (recorder.WaveFormat.SampleRate != SampleRate || recorder.WaveFormat.Channels != 1 || recorder.WaveFormat.BitsPerSample != 16)
            {
                recorder.Dispose();
                return "unexpected WASAPI capture format";
            }
            recorder.DataAvailable += OnWasapiData;
            recorder.RecordingStopped += OnWasapiStopped;
            wasapi = recorder;
            running = true;
            recorder.StartRecording();
            codeSkydive.Win.Shell.CrashLog.Write($"mic: WASAPI communications (AEC) {recorder.WaveFormat} on {recorder.DeviceFriendlyName}", null);
            return null;
        }
        catch (Exception ex)
        {
            running = false;
            wasapi = null;
            try { recorder?.Dispose(); } catch { }
            codeSkydive.Win.Shell.CrashLog.Write($"mic: WASAPI capture failed, using winmm: {ex.Message}", null);
            return ex.Message;
        }
    }

    void OnWasapiData(ReadOnlySpan<byte> buffer, AudioClientBufferFlags flags, long devicePosition, long qpcPosition)
    {
        if (!running || buffer.Length == 0) return;
        var copy = buffer.ToArray();
        onLevel?.Invoke(ComputeRms(copy));
        var ready = new List<byte[]>();
        lock (wasapiGate)
        {
            wasapiPending.AddRange(copy);
            while (wasapiPending.Count >= BufferBytes)
            {
                ready.Add(wasapiPending.GetRange(0, BufferBytes).ToArray());
                wasapiPending.RemoveRange(0, BufferBytes);
            }
        }
        foreach (var chunk in ready) onPcm?.Invoke(chunk);
    }

    void OnWasapiStopped(object? sender, StoppedEventArgs e)
    {
        if (running && e.Exception is not null)
            codeSkydive.Win.Shell.CrashLog.Write("mic: WASAPI capture stopped", e.Exception);
    }

    void StopWasapi()
    {
        var recorder = wasapi;
        wasapi = null;
        lock (wasapiGate) wasapiPending.Clear();
        if (recorder is null) return;
        recorder.DataAvailable -= OnWasapiData;
        recorder.RecordingStopped -= OnWasapiStopped;
        try { recorder.StopRecording(); } catch { }
        try { recorder.Dispose(); } catch { }
    }

    void OnWaveIn(nint hwi, uint uMsg, nint dwInstance, nint dwParam1, nint dwParam2)
    {
        if (uMsg != WIM_DATA || !running) return;
        var hdr = Marshal.PtrToStructure<WAVEHDR>(dwParam1);
        if (hdr.dwBytesRecorded > 0)
        {
            var chunk = new byte[hdr.dwBytesRecorded];
            Marshal.Copy(hdr.lpData, chunk, 0, chunk.Length);
            onPcm?.Invoke(chunk);
            onLevel?.Invoke(ComputeRms(chunk));
        }
        if (running) waveInAddBuffer(hwi, dwParam1, (uint)Marshal.SizeOf<WAVEHDR>());
    }

    void FeedWavFile(string path, CancellationToken ct)
    {
        try
        {
            var raw = File.ReadAllBytes(path);
            var offset = raw.Length > 44 && raw[0] == 'R' && raw[1] == 'I' ? 44 : 0;
            while (offset < raw.Length && !ct.IsCancellationRequested)
            {
                var len = Math.Min(BufferBytes, raw.Length - offset);
                var chunk = new byte[len];
                Buffer.BlockCopy(raw, offset, chunk, 0, len);
                onPcm?.Invoke(chunk);
                onLevel?.Invoke(ComputeRms(chunk));
                offset += len;
                Thread.Sleep(100);
            }
            var silence = new byte[BufferBytes];
            for (var i = 0; i < 20 && !ct.IsCancellationRequested; i++)
            {
                onPcm?.Invoke(silence);
                onLevel?.Invoke(0.12);
                Thread.Sleep(100);
            }
        }
        catch { }
    }

    public static double ComputeRms(byte[] pcm16)
    {
        if (pcm16.Length < 2) return 0.12;
        double sum = 0;
        var count = pcm16.Length / 2;
        for (var i = 0; i < count; i++)
        {
            short sample = (short)(pcm16[i * 2] | (pcm16[i * 2 + 1] << 8));
            double norm = sample / 32768.0;
            sum += norm * norm;
        }
        var rms = Math.Sqrt(sum / count);
        return Math.Clamp(rms * 12.0, 0.12, 1.0);
    }

    public void Stop()
    {
        running = false;
        scriptedCts?.Cancel();
        scriptedCts = null;
        StopWasapi();
        if (handle != 0)
        {
            var h = handle;
            handle = 0;
            waveInReset(h);
            var hdrSize = (uint)Marshal.SizeOf<WAVEHDR>();
            foreach (var (hdrPtr, pin, _) in buffers)
            {
                waveInUnprepareHeader(h, hdrPtr, hdrSize);
                Marshal.FreeHGlobal(hdrPtr);
                if (pin.IsAllocated) pin.Free();
            }
            buffers.Clear();
            waveInClose(h);
        }
        onPcm = null;
        onLevel = null;
    }

    public void Dispose() => Stop();
}
