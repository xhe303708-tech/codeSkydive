using System.Net.Sockets;

namespace codeSkydive.Win.Shell;

/// <summary>
/// Resolves the running local codeSkydive service base URL (<c>http://127.0.0.1:&lt;port&gt;/</c>, trailing slash).
/// Port discovery reuses <see cref="AppPrefs.ServicePort"/> (env <c>CODESKYDIVE_PORT</c> overrides the stored port,
/// as in <see cref="ServiceSupervisor"/>); a quick TCP probe confirms the service is actually listening.
/// Returns null when the port cannot be discovered or nothing answers.
/// </summary>
public static class LocalServiceUrl
{
    /// <summary>Loopback port the service was started on; -1 when unset.</summary>
    public static int Port => AppPrefs.Shared.ServicePort;

    /// <summary>Base URI of the running service, or null when it is not answering on the configured port.</summary>
    public static Uri? Get() => Get(TimeSpan.FromMilliseconds(300));

    /// <summary>Testable variant: an explicit probe <paramref name="timeout"/>.</summary>
    public static Uri? Get(TimeSpan timeout)
    {
        var port = Port;
        if (port is <= 0 or > 65_535) return null;
        if (!IsListening(port, timeout)) return null;
        return new Uri($"http://127.0.0.1:{port}/", UriKind.Absolute);
    }

    static bool IsListening(int port, TimeSpan timeout)
    {
        try
        {
            using var client = new TcpClient();
            var connect = client.ConnectAsync(System.Net.IPAddress.Loopback, port);
            if (!connect.Wait(timeout)) return false;
            return client.Connected;
        }
        catch { return false; }
    }
}
