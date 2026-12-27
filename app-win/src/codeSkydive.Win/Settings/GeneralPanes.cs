using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using codeSkydive.Win.Shell;
using codeSkydive.Win.Strings;

namespace codeSkydive.Win.Settings;

/// <summary>
/// Builds the General and Shortcuts settings panes (Voice is VoicePane) using macOS-parity neutral switches,
/// borderless popup buttons, ticked grey sliders, and verbatim hints (W3, W5).
/// </summary>
internal static class GeneralPanes
{
    public static UIElement BuildGeneral(UpdateCheck updates, Action<double> applyScale, Action? resetHud = null)
    {
        var prefs = AppPrefs.Shared;
        var root = new StackPanel { Spacing = 4 };

        root.Children.Add(SettingsChrome.MakeSectionLabel(Loc.T("General_AppSection")));
        var startupSwitch = SettingsChrome.MakeMacSwitch(prefs.StartAtLogin || StartupRegistrar.IsEnabled(), on =>
        {
            prefs.StartAtLogin = on;
            StartupRegistrar.Apply(on);
            prefs.Save();
        });

        string[] langCodes = ["", "en-US", "zh-Hans", "zh-Hant"];
        string[] langLabels = [Loc.T("Lang_System"), "English", "简体中文", "繁體中文"];
        var relaunchNote = SettingsChrome.MakeGroupFooter(Loc.T("General_LanguageNote"));
        var langPopup = SettingsChrome.MakeMacPopup(langLabels, Math.Max(0, Array.IndexOf(langCodes, prefs.Language)), i =>
        {
            prefs.Language = langCodes[i];
            prefs.Save();
            relaunchNote.Text = Loc.T("General_LanguageRelaunch");
        });

        root.Children.Add(SettingsChrome.MakeGroupedCard([
            SettingsChrome.MakeLabeledRow(Loc.T("General_StartAtLogin"), startupSwitch),
            SettingsChrome.MakeLabeledRow(Loc.T("General_Language"), langPopup)
        ]));
        root.Children.Add(relaunchNote);

        root.Children.Add(SettingsChrome.MakeSectionLabel(Loc.T("Updates_Section")));
        var autoSwitch = SettingsChrome.MakeMacSwitch(prefs.AutoDownloadUpdates, on =>
        {
            prefs.AutoDownloadUpdates = on;
            prefs.Save();
            updates.OnAutoDownloadToggled(on);
        });
        root.Children.Add(SettingsChrome.MakeGroupedCard([
            SettingsChrome.MakeLabeledRow(Loc.T("Updates_AutoDownload"), autoSwitch),
            BuildUpdateStatusRow(updates)
        ]));
        root.Children.Add(SettingsChrome.MakeGroupFooter(Loc.T("Updates_AutoDownloadNote")));

        root.Children.Add(SettingsChrome.MakeSectionLabel(Loc.T("General_BehaviorSection")));

        var pctText = new TextBlock
        {
            Text = $"{Math.Round(prefs.HudScale * 100)}%",
            Width = 40,
            FontSize = 13,
            TextAlignment = TextAlignment.Right,
            VerticalAlignment = VerticalAlignment.Center,
            Foreground = new SolidColorBrush(SettingsChrome.TextSecondary)
        };
        var slider = SettingsChrome.MakeMacSlider(0.7, 1.6, 0.1, prefs.HudScale, enabled: true, v =>
        {
            var clamped = AppPrefs.ClampScale(v);
            pctText.Text = $"{Math.Round(clamped * 100)}%";
            prefs.HudScale = clamped;
            prefs.Save();
            applyScale(clamped);
        });
        var scaleRow = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        scaleRow.Children.Add(slider);
        scaleRow.Children.Add(pctText);

        var secondsText = new TextBlock
        {
            Text = Loc.Format("General_MessageSecondsValue", prefs.MessageSeconds),
            Width = 40,
            FontSize = 13,
            TextAlignment = TextAlignment.Right,
            VerticalAlignment = VerticalAlignment.Center,
            Foreground = new SolidColorBrush(SettingsChrome.TextSecondary)
        };
        var secondsSlider = SettingsChrome.MakeMacSlider(2, 60, 1, prefs.MessageSeconds, enabled: true, v =>
        {
            var seconds = Math.Clamp((int)Math.Round(v), 2, 60);
            secondsText.Text = Loc.Format("General_MessageSecondsValue", seconds);
            if (seconds == prefs.MessageSeconds) return;
            prefs.MessageSeconds = seconds;
            prefs.Save();
        }, ticks: false);
        var secondsRow = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        secondsRow.Children.Add(secondsSlider);
        secondsRow.Children.Add(secondsText);

        var atBar = SettingsChrome.MakeMacSwitch(prefs.ResultsAtBar, on => { prefs.ResultsAtBar = on; prefs.Save(); });
        string[] speedCodes = ["deliberate", "balanced", "fast"];
        string[] speedLabels = [Loc.T("General_SpeedDeliberate"), Loc.T("General_SpeedBalanced"), Loc.T("General_SpeedFast")];
        var speedPopup = SettingsChrome.MakeMacPopup(speedLabels, Math.Max(0, Array.IndexOf(speedCodes, AppPrefs.NormalizeActionSpeed(prefs.ActionSpeed))), i =>
        {
            prefs.ActionSpeed = speedCodes[i];
            prefs.Save();
        });
        var doubleEscSwitch = SettingsChrome.MakeMacSwitch(prefs.DoubleEscStop, on => { prefs.DoubleEscStop = on; prefs.Save(); });

        root.Children.Add(SettingsChrome.MakeGroupedCard([
            SettingsChrome.MakeLabeledRow(Loc.T("General_BarSize"), scaleRow, Loc.T("General_BarSizeHint")),
            SettingsChrome.MakeLabeledRow(Loc.T("General_MessageSeconds"), secondsRow, Loc.T("General_MessageSecondsHint")),
            SettingsChrome.MakeLabeledRow(Loc.T("General_ResultsAtBar"), atBar, Loc.T("General_ResultsAtBarHint")),
            SettingsChrome.MakeLabeledRow(Loc.T("General_ActionSpeed"), speedPopup, Loc.T("General_ActionSpeedHint")),
            SettingsChrome.MakeLabeledRow(Loc.T("General_DoubleEscStop"), doubleEscSwitch, Loc.T("General_DoubleEscStopHint"))
        ]));
        root.Children.Add(SettingsChrome.MakeGroupFooter(Loc.T("General_ActionSpeedNote")));

        if (resetHud is not null)
        {
            root.Children.Add(SettingsChrome.MakeSectionLabel(OverhaulStrings.T("Hud_MaterialMenu")));
            var resetBtn = SettingsChrome.MakeMacButton(OverhaulStrings.T("Hud_ResetDefaults"), () => resetHud());
            root.Children.Add(SettingsChrome.MakeGroupedCard([
                SettingsChrome.MakeLabeledRow(OverhaulStrings.T("Hud_ResetDefaults"), resetBtn, OverhaulStrings.T("Hud_ResetDefaultsHint"))
            ]));
        }

        return root;
    }

    private static UIElement BuildUpdateStatusRow(UpdateCheck updates)
    {
        var rel = updates.Release;
        switch (updates.Stage)
        {
            case UpdateStage.Ready when rel != null:
                var restartBtn = SettingsChrome.MakeMacButton(Loc.T("Update_InstallAndRestart"), updates.InstallAndRestart);
            restartBtn.Background = new SolidColorBrush(Windows.UI.Color.FromArgb(255, 10, 132, 255));
                restartBtn.Foreground = new SolidColorBrush(Microsoft.UI.Colors.White);
                return SettingsChrome.MakeLabeledRow(Loc.Format("Update_ReadyDetail", rel.Version), restartBtn);
            case UpdateStage.Available when rel != null:
                var dlBtn = SettingsChrome.MakeMacButton(Loc.T("Update_Download"), () => _ = updates.DownloadAsync(rel));
                return SettingsChrome.MakeLabeledRow(Loc.Format("Update_AvailableDetail", rel.Version), dlBtn);
            case UpdateStage.Downloading when rel != null:
                var pct = (int)Math.Round(updates.Progress * 100);
                var track = new Border { Width = 120, Height = 6, CornerRadius = new CornerRadius(3), Background = new SolidColorBrush(Windows.UI.Color.FromArgb(255, 0xE2, 0xEC, 0xFA)), VerticalAlignment = VerticalAlignment.Center };
            track.Child = new Border { Width = Math.Max(4, 120.0 * pct / 100.0), Height = 6, CornerRadius = new CornerRadius(3), HorizontalAlignment = HorizontalAlignment.Left, Background = new SolidColorBrush(Windows.UI.Color.FromArgb(255, 10, 132, 255)) };
                return SettingsChrome.MakeLabeledRow(Loc.Format("Update_DownloadingDetail", rel.Version, pct), track);
            case UpdateStage.Verifying when rel != null:
                return SettingsChrome.MakeLabeledRow(Loc.Format("Update_VerifyingDetail", rel.Version), SettingsChrome.MakeCaption("…", 13));
            case UpdateStage.Installing when rel != null:
                return SettingsChrome.MakeLabeledRow(Loc.Format("Update_RestartingDetail", rel.Version), SettingsChrome.MakeCaption("…", 13));
            case UpdateStage.Failed:
                var retryBtn = SettingsChrome.MakeMacButton(
                    rel != null ? Loc.T("Update_Retry") : Loc.T("Menu_CheckForUpdates"),
                    () => { if (rel != null) _ = updates.DownloadAsync(rel); else _ = updates.MenuActionAsync(); });
                return SettingsChrome.MakeLabeledRow(updates.ErrorMessage ?? Loc.T("Update_InstallFailed"), retryBtn);
            default:
                var checkBtn = SettingsChrome.MakeMacButton(
                    updates.IsChecking ? Loc.T("Update_Checking") : Loc.T("Menu_CheckForUpdates"),
                    () => _ = updates.MenuActionAsync());
                checkBtn.IsEnabled = !updates.IsChecking;
                return SettingsChrome.MakeLabeledRow(Loc.Format("Update_CurrentVersion", UpdateCheck.Current), checkBtn);
        }
    }

    public static UIElement BuildShortcuts()
    {
        var prefs = AppPrefs.Shared;
        var root = new StackPanel { Spacing = 4 };
        root.Children.Add(SettingsChrome.MakeSectionLabel(Loc.T("Shortcuts_Section")));

        var launcher = new ShortcutRecorder(Loc.T("Shortcuts_Launcher"), () => prefs.LauncherHotkey,
            v => { prefs.LauncherHotkey = v; prefs.Save(); }, () => ActiveHotkeys.LauncherDisplay);
        var stop = new ShortcutRecorder(Loc.T("Shortcuts_Stop"), () => prefs.StopHotkey,
            v => { prefs.StopHotkey = v; prefs.Save(); }, () => ActiveHotkeys.StopDisplay);
        string[] voiceCodes = ["LeftCtrl", "LeftAlt", "RightAlt", "Off"];
        string[] voiceLabels = [.. voiceCodes.Select(ActiveHotkeys.VoiceKeyLabel)];
        var voicePopup = SettingsChrome.MakeMacPopup(voiceLabels, Math.Max(0, Array.IndexOf(voiceCodes, prefs.VoiceKey)), i =>
        {
            prefs.VoiceKey = voiceCodes[i];
            prefs.Save();
        });

        var resetBtn = SettingsChrome.MakeMacButton(Loc.T("Shortcuts_RestoreDefaults"), () =>
        {
            prefs.RestoreDefaultShortcuts();
        });

        root.Children.Add(SettingsChrome.MakeGroupedCard([
            WithNote(SettingsChrome.MakeLabeledRow(Loc.T("Shortcuts_Launcher"), launcher.Element), launcher.Note),
            WithNote(SettingsChrome.MakeLabeledRow(Loc.T("Shortcuts_Stop"), stop.Element), stop.Note),
            SettingsChrome.MakeLabeledRow(Loc.T("Shortcuts_VoiceKey"), voicePopup),
            SettingsChrome.MakeLabeledRow(OverhaulStrings.T("Game_AutoMuteLabel"),
                SettingsChrome.MakeMacSwitch(prefs.AutoMuteInGames, on => { prefs.AutoMuteInGames = on; prefs.Save(); }),
                OverhaulStrings.T("Game_AutoMuteHint")),
            SettingsChrome.MakeCaption(Loc.T("Shortcuts_Hint"), 11),
            resetBtn
        ], rowMinHeight: 40));
        return root;
    }

    /// <summary>A row with its recorder note under it (collapsed until a key is refused), in one card row.</summary>
    static StackPanel WithNote(UIElement row, FrameworkElement note)
    {
        var stack = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
        stack.Children.Add(row);
        stack.Children.Add(note);
        return stack;
    }
}
