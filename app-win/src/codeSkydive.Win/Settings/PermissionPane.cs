using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using codeSkydive.CommandBar;
using codeSkydive.Win.Shell;
using codeSkydive.Win.Strings;

namespace codeSkydive.Win.Settings;

/// <summary>
/// Settings &gt; Permissions: the three-tier operation confirmation policy (same rows as the HUD dropdown, built by
/// <see cref="PermissionMenuBuilder"/>) and the Windows integrity-level / admin-control toggle. The two layers are
/// labeled separately so users do not confuse operation confirmation with Windows integrity level (plan §6.6).
/// </summary>
internal static class PermissionPane
{
    public static UIElement Build()
    {
        var root = new StackPanel { Spacing = 16 };

        root.Children.Add(SettingsChrome.MakeSectionLabel(OverhaulStrings.T("Settings_OpPolicyHeader")));
        root.Children.Add(SettingsChrome.MakeCaption(OverhaulStrings.T("Settings_OpPolicyDesc"), 11));
        var policyRows = PermissionMenuBuilder.BuildRows(ExecutionPolicy.ReadMode(), OnPolicySelected);
        root.Children.Add(SettingsChrome.MakeCard(policyRows, new Thickness(10, 6, 10, 6), 12));

        root.Children.Add(SettingsChrome.MakeSectionLabel(OverhaulStrings.T("Settings_AdminSection")));
        root.Children.Add(SettingsChrome.MakeCaption(OverhaulStrings.T("Settings_AdminDesc"), 11));
        root.Children.Add(BuildAdminCard());

        return root;
    }

    static void OnPolicySelected(string mode)
    {
        ExecutionPolicy.WriteMode(mode);
        _ = SyncPolicyAsync(mode);
    }

    static async Task SyncPolicyAsync(string mode)
    {
        try
        {
            var client = new AgentClient($"http://127.0.0.1:{AppPrefs.Shared.ServicePort}");
            await client.SetPermissionModeAsync(mode);
        }
        catch { /* Local file is already written; the service picks it up on restart. */ }
    }

    static UIElement BuildAdminCard()
    {
        var statusText = new TextBlock
        {
            FontSize = 12,
            Foreground = new SolidColorBrush(SettingsChrome.TextSecondary),
            TextWrapping = TextWrapping.Wrap,
        };
        var integrityText = new TextBlock
        {
            FontSize = 11,
            Foreground = new SolidColorBrush(SettingsChrome.TextSecondary),
            TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(0, 2, 0, 0),
        };
        var appElevatedText = new TextBlock
        {
            FontSize = 11,
            Foreground = new SolidColorBrush(SettingsChrome.StatusAmber),
            TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(0, 2, 0, 0),
            Visibility = Visibility.Collapsed,
        };
        if (AdminControlManager.IsAppElevated())
        {
            appElevatedText.Visibility = Visibility.Visible;
            appElevatedText.Text = OverhaulStrings.T("Settings_AppElevated");
        }

        var ring = new ProgressRing { IsActive = false, Width = 18, Height = 18, Visibility = Visibility.Collapsed };
        var actionLabel = new TextBlock();
        var actionBtn = new Button { Content = new StackPanel
        {
            Orientation = Orientation.Horizontal, Spacing = 8, VerticalAlignment = VerticalAlignment.Center,
            Children = { ring, actionLabel },
        }, Margin = new Thickness(0, 10, 0, 0), HorizontalAlignment = HorizontalAlignment.Left };

        async Task RefreshAsync()
        {
            var status = AdminControlManager.GetStatus();
            var health = status.Enabled
                ? await NativePipeProbe.HealthAsync(status.Pipe, 600) : null;
            var elevated = health?.Elevated == true;
            var integrity = !string.IsNullOrEmpty(health?.Integrity) ? health!.Integrity! : status.Integrity;
            statusText.Text = elevated
                ? OverhaulStrings.T("Settings_AdminStatusElevated")
                : OverhaulStrings.T("Settings_AdminStatusStandard");
            integrityText.Text = string.Format(OverhaulStrings.T("Settings_AdminHelperLine"), IntegrityWord(integrity));
            actionLabel.Text = elevated
                ? OverhaulStrings.T("Settings_AdminDisable")
                : OverhaulStrings.T("Settings_AdminEnable");
            actionBtn.IsEnabled = true;
            ring.IsActive = false;
            ring.Visibility = Visibility.Collapsed;
        }

        actionBtn.Click += async (_, _) =>
        {
            actionBtn.IsEnabled = false;
            ring.IsActive = true;
            ring.Visibility = Visibility.Visible;
            var status = AdminControlManager.GetStatus();
            var result = status.Enabled
                ? await AdminControlManager.DisableAsync()
                : await AdminControlManager.EnableAsync();
            if (!result.Ok && !string.IsNullOrEmpty(result.Reason))
                statusText.Text = result.Reason switch
                {
                    "uac-cancelled" => OverhaulStrings.T("Settings_AdminCancelled"),
                    "helper-missing" => OverhaulStrings.T("Settings_AdminMissing"),
                    _ => OverhaulStrings.T("Settings_AdminFailed"),
                };
            await RefreshAsync();
        };

        var card = new StackPanel { Spacing = 4, Padding = new Thickness(14, 12, 14, 12) };
        card.Children.Add(statusText);
        card.Children.Add(integrityText);
        card.Children.Add(appElevatedText);
        card.Children.Add(actionBtn);
        _ = RefreshAsync();
        return SettingsChrome.MakeCard(card, null, 12);
    }

    static string IntegrityWord(string? integrity) => integrity switch
    {
        "high" or "system" => OverhaulStrings.T("Settings_IntegrityElevated"),
        _ => OverhaulStrings.T("Settings_IntegrityStandard"),
    };
}
