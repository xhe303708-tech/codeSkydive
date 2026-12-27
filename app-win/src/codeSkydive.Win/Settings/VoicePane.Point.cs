using System.Diagnostics;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using codeSkydive.Win.Shell;

namespace codeSkydive.Win.Settings;

/// <summary>
/// Settings &gt; Voice &gt; Point shots (macOS PointSettings.swift): whether a pointing word or a click while listening
/// takes a shot, how a forward the user asks for goes (background or pasted into the app named), and the folder the shots are kept in (the service's GET /point), with a button that opens it.
/// </summary>
internal sealed partial class VoicePane
{
    UIElement BuildPointSection()
    {
        var prefs = AppPrefs.Shared;
        var section = new StackPanel { Spacing = 4 };
        section.Children.Add(SettingsChrome.MakeSectionLabel(Loc.T("Point_Section")));
        var words = SettingsChrome.MakeMacSwitch(prefs.PointShots, on => { prefs.PointShots = on; prefs.Save(); });
        var clicks = SettingsChrome.MakeMacSwitch(prefs.PointClickMarks, on => { prefs.PointClickMarks = on; prefs.Save(); });
        var mode = SettingsChrome.MakeMacPopup([Loc.T("Point_ModeBackground"), Loc.T("Point_ModePaste")], prefs.PointForwardMode == "paste" ? 1 : 0,
            i => { prefs.PointForwardMode = i == 1 ? "paste" : "background"; prefs.Save(); });
        var path = SettingsChrome.MakeCaption(Loc.T("Point_FolderLoading"), 11);
        path.TextTrimming = TextTrimming.CharacterEllipsis;
        path.MaxWidth = 300;
        path.IsTextSelectionEnabled = true;
        string? folder = null;
        var open = SettingsChrome.MakeMacButton(Loc.T("Point_Open"), () =>
        {
            if (folder is null) return;
            try { Directory.CreateDirectory(folder); Process.Start(new ProcessStartInfo(folder) { UseShellExecute = true, WorkingDirectory = Environment.GetFolderPath(Environment.SpecialFolder.Windows) }); } catch { }
        });
        var right = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        right.Children.Add(path);
        right.Children.Add(open);
        section.Children.Add(SettingsChrome.MakeGroupedCard([
            SettingsChrome.MakeLabeledRow(Loc.T("Point_Words"), words),
            SettingsChrome.MakeLabeledRow(Loc.T("Point_Clicks"), clicks),
            SettingsChrome.MakeLabeledRow(Loc.T("Point_Mode"), mode),
            SettingsChrome.MakeLabeledRow(Loc.T("Point_Folder"), right),
        ]));
        section.Children.Add(SettingsChrome.MakeGroupFooter(Loc.T("Point_Detail")));
        section.Children.Add(SettingsChrome.MakeGroupFooter(Loc.T("Point_ModeDetail")));
        var dispatcher = Microsoft.UI.Dispatching.DispatcherQueue.GetForCurrentThread();
        _ = Task.Run(async () =>
        {
            // The service may still be starting (Settings opened with the app): ask again for a while.
            string? f = null;
            var client = new codeSkydive.CommandBar.AgentClient($"http://127.0.0.1:{prefs.ServicePort}");
            for (var i = 0; i < 20 && f is null; i++) { f = await client.PointFolderAsync(); if (f is null) await Task.Delay(1000); }
            dispatcher.TryEnqueue(() => { folder = f; path.Text = f ?? Loc.T("Point_FolderLoading"); });
        });
        return section;
    }
}
