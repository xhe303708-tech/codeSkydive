using Microsoft.UI;
using codeSkydive.Design.Controls;
using codeSkydive.Win.Shell;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Windows.UI;

namespace codeSkydive.Win.Settings;

public sealed partial class SettingsWindow
{
    private void RebuildNav()
    {
        _navStack.Children.Clear();
        var anyGroup = false;
        foreach (var group in SettingsPanes.Groups)
        {
            var matched = group.Select(SettingsPanes.Get).Where(p => p.Matches(_query)).ToList();
            if (matched.Count == 0) continue;
            if (anyGroup) _navStack.Children.Add(new Border { Height = 8 });
            anyGroup = true;
            foreach (var meta in matched)
            {
                var isSelected = meta.Id == _selected;
                var fg = isSelected ? SettingsChrome.Accent : SettingsChrome.TextPrimary;
                var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 9 };
                row.Children.Add(SettingsIcons.CreateTile(meta.Id, 22));
                row.Children.Add(new TextBlock
                {
                    Text = meta.NavTitle,
                    FontSize = 13,
                    FontWeight = isSelected ? Microsoft.UI.Text.FontWeights.SemiBold : Microsoft.UI.Text.FontWeights.Medium,
                    TextWrapping = TextWrapping.NoWrap,
                    TextTrimming = TextTrimming.CharacterEllipsis,
                    VerticalAlignment = VerticalAlignment.Center,
                    Foreground = new SolidColorBrush(fg)
                });
                var bg = new SolidColorBrush(isSelected ? SettingsChrome.AccentSoftBg : Colors.Transparent);
                var btn = new Button
                {
                    Content = row,
                    HorizontalAlignment = HorizontalAlignment.Stretch,
                    HorizontalContentAlignment = HorizontalAlignment.Left,
                    Padding = new Thickness(9, 6, 8, 6),
                    CornerRadius = new CornerRadius(9),
                    BorderThickness = new Thickness(1),
                    BorderBrush = new SolidColorBrush(isSelected ? Color.FromArgb(56, 46, 107, 255) : Colors.Transparent),
                    UseSystemFocusVisuals = false,
                    IsTabStop = false,
                    Background = bg
                };
                btn.Resources["ButtonBackground"] = bg;
                btn.Resources["ButtonBackgroundPointerOver"] = new SolidColorBrush(isSelected ? SettingsChrome.AccentSoftBg : Color.FromArgb(18, 46, 107, 255));
                btn.Resources["ButtonBackgroundPressed"] = new SolidColorBrush(Color.FromArgb(32, 46, 107, 255));
                btn.Resources["ButtonBackgroundDisabled"] = bg;
                TactileButton.Attach(btn, 0.98);
                Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(btn, meta.NavTitle);
                var id = meta.Id;
                if (meta.IsAction) btn.Click += (_, _) => _openSupport();
                else btn.Click += (_, _) => SelectPane(id);
                _navStack.Children.Add(btn);
            }
        }
    }

    private void RenderPane()
    {
        _detailHost.Children.Clear();
        var meta = SettingsPanes.Get(_selected);
        var pageTitle = meta.Id is SettingsPaneId.Requirements or SettingsPaneId.Permissions ? meta.NavTitle : meta.Title;

        var textCol = new StackPanel { Spacing = 3, VerticalAlignment = VerticalAlignment.Center };
        textCol.Children.Add(new TextBlock
        {
            Text = pageTitle,
            FontSize = 20,
            FontWeight = Microsoft.UI.Text.FontWeights.Bold,
            TextWrapping = TextWrapping.Wrap,
            Foreground = new SolidColorBrush(SettingsChrome.TextPrimary)
        });
        textCol.Children.Add(new TextBlock
        {
            Text = meta.Summary,
            FontSize = 12.5,
            TextWrapping = TextWrapping.Wrap,
            Foreground = new SolidColorBrush(SettingsChrome.TextSecondary)
        });

        var headerRow = new Grid { ColumnSpacing = 14 };
        headerRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        headerRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        var tile = SettingsIcons.CreateTile(meta.Id, 44);
        tile.VerticalAlignment = VerticalAlignment.Center;
        Grid.SetColumn(tile, 0);
        Grid.SetColumn(textCol, 1);
        headerRow.Children.Add(tile);
        headerRow.Children.Add(textCol);
        _detailHost.Children.Add(SettingsChrome.MakeCard(headerRow, new Thickness(16, 12, 16, 12), 14));

        UIElement body = _selected switch
        {
            SettingsPaneId.Account => AccountPane.Build(),
            SettingsPaneId.General => GeneralPanes.BuildGeneral(_updates, _applyScale, _resetHud),
            SettingsPaneId.Shortcuts => GeneralPanes.BuildShortcuts(),
            SettingsPaneId.Voice => VoicePane.Build(this),
            SettingsPaneId.Model => BuildModelWithLocalAi(this, _config, _supervisor),
            SettingsPaneId.Agents => SystemPanes.BuildAgents(_supervisor),
            SettingsPaneId.Service => SystemPanes.BuildService(_supervisor),
            SettingsPaneId.Requirements => SystemPanes.BuildRequirements(_openOnboarding),
            SettingsPaneId.Browsers => BrowsersPane.Build(_supervisor),
            SettingsPaneId.Permissions => PermissionPane.Build(),
            _ => GeneralPanes.BuildGeneral(_updates, _applyScale)
        };
        _detailHost.Children.Add(body);
    }

    static UIElement BuildModelWithLocalAi(Window owner, ConfigStore config, ServiceSupervisor supervisor)
    {
        // Build each half defensively so one failing section is reported rather than closing Settings (and the app).
        var stack = new StackPanel { Spacing = 18 };
        try { stack.Children.Add(ModelPane.Build(config, supervisor)); }
        catch (Exception ex) { CrashLog.Write("settings: ModelPane failed", ex); stack.Children.Add(new TextBlock { Text = ex.Message, TextWrapping = TextWrapping.Wrap }); }
        try { stack.Children.Add(LocalAIPane.Build(owner)); }
        catch (Exception ex) { CrashLog.Write("settings: LocalAIPane failed", ex); stack.Children.Add(new TextBlock { Text = ex.Message, TextWrapping = TextWrapping.Wrap }); }
        return stack;
    }
}
