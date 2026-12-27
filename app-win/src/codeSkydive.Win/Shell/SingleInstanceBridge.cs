using System.IO.Pipes;
using System.Text;
using System.Text.Json;

namespace codeSkydive.Win.Shell;

/// <summary>
/// Enforces one running instance per user session and forwards activation arguments
/// (protocol links, --show commands) to the primary instance over a named pipe.
/// Keeps the legacy OpenSkydive pipe and mutex in sync across the brand rename.
/// </summary>
public sealed class SingleInstanceBridge : IDisposable
{
    private readonly string _pipeName;
    private readonly string _legacyPipeName;
    private readonly Mutex _mutex;
    private readonly Mutex _legacyMutex;
    private readonly bool _ownsMutex;
    private readonly bool _ownsLegacyMutex;
    private readonly CancellationTokenSource _cts = new();

    public bool IsPrimary { get; }

    public SingleInstanceBridge()
    {
        var user = Sanitize(Environment.UserName);
        _pipeName = $"codeskydive-win-activate-{user}";
        _legacyPipeName = $"openskydive-win-activate-{user}";
        _mutex = new Mutex(true, $@"Local\codeSkydive.Win.SingleInstance.{user}", out var created);
        _legacyMutex = new Mutex(true, $@"Local\OpenSkydive.Win.SingleInstance.{user}", out var createdLegacy);
        _ownsMutex = created;
        _ownsLegacyMutex = createdLegacy;
        IsPrimary = created && createdLegacy;
        if (!IsPrimary)
        {
            if (_ownsMutex) { try { _mutex.ReleaseMutex(); } catch { } _ownsMutex = false; }
            if (_ownsLegacyMutex) { try { _legacyMutex.ReleaseMutex(); } catch { } _ownsLegacyMutex = false; }
        }
    }

    public bool TryForwardToPrimary(string[] args)
    {
        return TrySend(_pipeName, args) || TrySend(_legacyPipeName, args);
    }

    private static bool TrySend(string pipeName, string[] args)
    {
        try
        {
            using var client = new NamedPipeClientStream(".", pipeName, PipeDirection.Out);
            client.Connect(1500);
            var payload = JsonSerializer.Serialize(args) + "\n";
            var bytes = Encoding.UTF8.GetBytes(payload);
            client.Write(bytes, 0, bytes.Length);
            client.Flush();
            return true;
        }
        catch
        {
            return false;
        }
    }

    public void StartListening(Action<string[]> onActivated)
    {
        if (!IsPrimary) return;
        _ = Task.Run(() => ListenLoop(_pipeName, onActivated));
        _ = Task.Run(() => ListenLoop(_legacyPipeName, onActivated));
    }

    private async Task ListenLoop(string pipeName, Action<string[]> onActivated)
    {
        while (!_cts.IsCancellationRequested)
        {
            try
            {
                using var server = new NamedPipeServerStream(
                    pipeName, PipeDirection.In, 4, PipeTransmissionMode.Byte, PipeOptions.Asynchronous);
                await server.WaitForConnectionAsync(_cts.Token);
                using var reader = new StreamReader(server, Encoding.UTF8);
                var line = await reader.ReadLineAsync(_cts.Token);
                if (string.IsNullOrWhiteSpace(line)) continue;
                var forwarded = JsonSerializer.Deserialize<string[]>(line);
                if (forwarded != null) onActivated(forwarded);
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch
            {
                try { await Task.Delay(250, _cts.Token); } catch (OperationCanceledException) { break; }
            }
        }
    }

    public void Dispose()
    {
        _cts.Cancel();
        if (_ownsMutex) { try { _mutex.ReleaseMutex(); } catch { } }
        if (_ownsLegacyMutex) { try { _legacyMutex.ReleaseMutex(); } catch { } }
        _mutex.Dispose();
        _legacyMutex.Dispose();
        _cts.Dispose();
    }

    private static string Sanitize(string raw)
    {
        var sb = new StringBuilder(raw.Length);
        foreach (var ch in raw)
            sb.Append(char.IsLetterOrDigit(ch) ? char.ToLowerInvariant(ch) : '_');
        return sb.Length > 0 ? sb.ToString() : "user";
    }
}
