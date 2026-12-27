using System.Runtime.InteropServices;
using Microsoft.UI.Dispatching;

namespace codeSkydive.CommandBar;

/// <summary>
/// Manages persistent on-screen guidance items (pointer / note / drawings). Items are kept until explicitly
/// cleared (SSE op remove/clear or server snapshot reconcile), never auto-fade, and are hidden — not deleted —
/// while a game has foreground focus or Quiet mode is on (reappearing when the game exits).
/// </summary>
internal sealed class GuideOverlay : IDisposable
{
    readonly AgentClient client;
    readonly DispatcherQueue dispatcher;
    readonly Dictionary<string, GuideWindow> windows = new(StringComparer.Ordinal);
    readonly DispatcherQueueTimer hoverTimer, syncTimer;
    readonly Action quietHandler;
    int syncInFlight;
    bool disposed, lastHidden = true;

    [StructLayout(LayoutKind.Sequential)] struct NativePoint { public int X, Y; }
    [DllImport("user32.dll")] static extern bool GetCursorPos(out NativePoint lpPoint);

    public GuideOverlay(AgentClient client, DispatcherQueue dispatcher)
    {
        this.client = client;
        this.dispatcher = dispatcher;

        hoverTimer = dispatcher.CreateTimer();
        hoverTimer.Interval = TimeSpan.FromMilliseconds(50);
        hoverTimer.IsRepeating = true;
        hoverTimer.Tick += (_, _) => HoverTick();
        hoverTimer.Start();

        syncTimer = dispatcher.CreateTimer();
        syncTimer.Interval = TimeSpan.FromSeconds(8);
        syncTimer.IsRepeating = true;
        syncTimer.Tick += (_, _) => _ = SyncFromServerAsync();
        syncTimer.Start();

        quietHandler = () => dispatcher.TryEnqueue(ApplyQuietVisibility);
        global::codeSkydive.Win.Shell.ShellApp.QuietStateChanged += quietHandler;
        ApplyQuietVisibility();
        _ = SyncFromServerAsync();
    }

    void HoverTick()
    {
        if (disposed || windows.Count == 0) return;
        if (!GetCursorPos(out var p)) return;
        foreach (var w in windows.Values.ToList()) w.HandleHover(p.X, p.Y);
    }

    public void ApplyEvent(AgentEvent.Annotation ev)
    {
        if (disposed) return;
        switch (ev.Op)
        {
            case "clear":
                foreach (var w in windows.Values) w.Dispose();
                windows.Clear();
                break;
            case "remove":
                if (ev.Id is not null && windows.Remove(ev.Id, out var rw)) rw.Dispose();
                break;
            default: // "upsert"
                if (ev.Item is { } item) Upsert(item);
                break;
        }
    }

    void Upsert(GuideItem item)
    {
        if (disposed || string.IsNullOrWhiteSpace(item.Id)) return;
        var hidden = global::codeSkydive.Win.Shell.ShellApp.QuietMode || (global::codeSkydive.Win.Shell.ShellApp.GameFocusActive || global::codeSkydive.Win.Shell.ShellApp.GameFocusRaw);
        if (windows.TryGetValue(item.Id, out var existing))
        {
            existing.Update(item);
            existing.SetHidden(hidden);
            return;
        }
        var w = new GuideWindow(item, OnCloseClicked, hidden);
        if (!w.Created) { w.Dispose(); return; }
        windows[item.Id] = w;
        w.Render(); // hidden windows are created hidden from frame 0 (no flash)
    }

    void OnCloseClicked(string id)
    {
        if (windows.Remove(id, out var w)) w.Dispose(); // instant local removal, no activation of our window
        _ = client.ClearAnnotationAsync(id); // server removes from shared store + broadcasts op:"remove"
    }

    async Task SyncFromServerAsync()
    {
        if (disposed || System.Threading.Interlocked.CompareExchange(ref syncInFlight, 1, 0) != 0) return;
        List<GuideItem>? list;
        try { list = await client.GetAnnotationsAsync(); }
        finally { System.Threading.Interlocked.Exchange(ref syncInFlight, 0); }
        if (list is null || disposed) return;
        dispatcher.TryEnqueue(() =>
        {
            if (disposed) return;
            var ids = new HashSet<string>(list.Select(i => i.Id), StringComparer.Ordinal);
            foreach (var kv in windows.ToList())
                if (!ids.Contains(kv.Key)) { kv.Value.Dispose(); windows.Remove(kv.Key); }
            foreach (var item in list) Upsert(item);
            ApplyQuietVisibility();
        });
    }

    void ApplyQuietVisibility()
    {
        if (disposed) return;
        var hide = global::codeSkydive.Win.Shell.ShellApp.QuietMode || (global::codeSkydive.Win.Shell.ShellApp.GameFocusActive || global::codeSkydive.Win.Shell.ShellApp.GameFocusRaw);
        foreach (var w in windows.Values) w.SetHidden(hide);
        var wasHidden = lastHidden;
        lastHidden = hide;
        if (hide)
        {
            hoverTimer.Stop();
            syncTimer.Stop(); // no polling or hover ticks while hidden in games / Quiet mode
        }
        else
        {
            hoverTimer.Start();
            syncTimer.Start();
            // Only reconcile on the hidden->visible edge. Calling Sync from every ApplyQuietVisibility
            // (including Sync's own completion callback) created a non-stop self-triggering HTTP loop.
            if (wasHidden) _ = SyncFromServerAsync();
        }
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        hoverTimer.Stop();
        syncTimer.Stop();
        global::codeSkydive.Win.Shell.ShellApp.QuietStateChanged -= quietHandler;
        foreach (var w in windows.Values) w.Dispose();
        windows.Clear();
    }
}
