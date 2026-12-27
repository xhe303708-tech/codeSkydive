using Microsoft.UI;
using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using codeSkydive.Win.Strings;
using Windows.UI;

namespace codeSkydive.CommandBar;

/// <summary>
/// Approval confirmation card in light frosted glass, stacked in its own slot below the capsule and quick card so
/// it never overlaps them. Shows the action summary, reason and countdown with Deny / Allow session / Allow once.
/// </summary>
public sealed partial class HudView
{
    Border? approvalCard;
    TextBlock? approvalSummary, approvalReason, approvalCountdown;
    TextBlock? approvalApp;
    Button? approvalDeny, approvalOnce, approvalSession;
    DispatcherQueueTimer? approvalTimer;
    string? shownApprovalIds;

    void InitApprovalCard()
    {
        var card = new Border { Width = 392, CornerRadius = new CornerRadius(20), HorizontalAlignment = HorizontalAlignment.Center, RequestedTheme = ElementTheme.Light };
        HudLightGlass.DressCard(card, 20);
        approvalCard = card;

        var stack = new StackPanel { Margin = new Thickness(16, 12, 14, 13), Spacing = 8 };

        var header = new Grid { ColumnSpacing = 8 };
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var titleRow = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6, VerticalAlignment = VerticalAlignment.Center };
        titleRow.Children.Add(new FontIcon { Glyph = "\uE7BA", FontSize = 14, Foreground = new SolidColorBrush(Color.FromArgb(255, 0xD9, 0x7A, 0x06)) });
        titleRow.Children.Add(HudLightGlass.Text(OverhaulStrings.T("Permission_ConfirmTitle"), 13.5, HudLightGlass.Ink, Microsoft.UI.Text.FontWeights.SemiBold));
        Grid.SetColumn(titleRow, 0);
        header.Children.Add(titleRow);

        var rightMeta = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, VerticalAlignment = VerticalAlignment.Center };
        var riskBg = new Border { CornerRadius = new CornerRadius(9), Background = new SolidColorBrush(Color.FromArgb(24, 220, 38, 38)), Padding = new Thickness(7, 2, 7, 2) };
        riskBg.Child = HudLightGlass.Text(OverhaulStrings.T("Permission_RiskBadge"), 10.5, new SolidColorBrush(Color.FromArgb(255, 0xDC, 0x26, 0x26)), Microsoft.UI.Text.FontWeights.SemiBold);
        rightMeta.Children.Add(riskBg);
        approvalCountdown = HudLightGlass.Text("", 11.5, HudLightGlass.InkSub);
        rightMeta.Children.Add(approvalCountdown);
        Grid.SetColumn(rightMeta, 2);
        header.Children.Add(rightMeta);
        stack.Children.Add(header);

        approvalSummary = HudLightGlass.Text("", 13, HudLightGlass.Ink, Microsoft.UI.Text.FontWeights.Medium);
        approvalSummary.TextWrapping = TextWrapping.Wrap;
        approvalSummary.MaxLines = 4;
        approvalSummary.LineHeight = 20;
        stack.Children.Add(approvalSummary);

        approvalApp = HudLightGlass.Text("", 11.5, HudLightGlass.InkSub);
        approvalApp.TextWrapping = TextWrapping.Wrap;
        approvalApp.MaxLines = 2;
        stack.Children.Add(approvalApp);

        approvalReason = HudLightGlass.Text("", 12, HudLightGlass.InkSub);
        approvalReason.TextWrapping = TextWrapping.Wrap;
        approvalReason.MaxLines = 2;
        stack.Children.Add(approvalReason);

        var buttons = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 2, 0, 0) };
        approvalDeny = MakeDecisionButton(OverhaulStrings.T("Permission_Deny"), primary: false);
        approvalSession = MakeDecisionButton(OverhaulStrings.T("Permission_AllowSession"), primary: false, soft: true);
        approvalOnce = MakeDecisionButton(OverhaulStrings.T("Permission_AllowOnce"), primary: true);
        approvalDeny.Click += async (_, _) => await Decide(false, "once");
        approvalSession.Click += async (_, _) => await Decide(true, "session");
        approvalOnce.Click += async (_, _) => await Decide(true, "once");
        buttons.Children.Add(approvalDeny); buttons.Children.Add(approvalSession); buttons.Children.Add(approvalOnce);
        stack.Children.Add(buttons);

        card.Child = stack;
        card.Visibility = Visibility.Collapsed;
        approvalSlot.Visibility = Visibility.Collapsed;
        approvalSlot.Children.Add(card);

        approvalTimer = DispatcherQueue.CreateTimer();
        approvalTimer.Interval = TimeSpan.FromSeconds(1);
        approvalTimer.Tick += (_, _) => UpdateApprovalCountdown();
        RefreshApprovalCard();

        model.PendingChanged += () => DispatcherQueue.TryEnqueue(RefreshApprovalCard);
    }

    static Button MakeDecisionButton(string text, bool primary, bool soft = false)
    {
        var btn = new Button
        {
            Content = text,
            FontFamily = HudLightGlass.TextFont,
            FontSize = 12,
            FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
            Height = 32, MinHeight = 32, MinWidth = 0, Padding = new Thickness(11, 0, 11, 0),
            CornerRadius = new CornerRadius(11),
            BorderThickness = new Thickness(1),
        };
        if (primary)
        {
            btn.Background = HudLightGlass.Accent;
            btn.Foreground = HudLightGlass.White;
            btn.BorderBrush = HudLightGlass.Accent;
        }
        else if (soft)
        {
            btn.Background = new SolidColorBrush(Color.FromArgb(24, 107, 143, 255));
            btn.Foreground = HudLightGlass.Accent;
            btn.BorderBrush = new SolidColorBrush(Color.FromArgb(56, 107, 143, 255));
        }
        else
        {
            btn.Background = new SolidColorBrush(Color.FromArgb(140, 255, 255, 255));
            btn.Foreground = HudLightGlass.InkSub;
            btn.BorderBrush = new SolidColorBrush(Color.FromArgb(50, 90, 107, 133));
        }
        return btn;
    }

    void RefreshApprovalCard()
    {
        var list = model.Pending;
        var ids = string.Join("|", list.Select(p => p.ApprovalId));
        var show = list.Count > 0;
        if (approvalTimer is { } t) { if (show) t.Start(); else t.Stop(); }
        var targetVis = show ? Visibility.Visible : Visibility.Collapsed;

        if (ids != shownApprovalIds)
        {
            shownApprovalIds = ids;
            if (show && list[0] is { } p)
            {
                approvalSummary!.Text = p.Label ?? p.Description ?? p.Action ?? p.App ?? "";
                approvalApp!.Text = p.App is { Length: > 0 } app ? app : "";
                approvalApp.Visibility = approvalApp.Text.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
                approvalReason!.Text = p.Reason ?? "";
                approvalReason.Visibility = approvalReason.Text.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
                UpdateApprovalCountdown();
            }
        }

        if (approvalCard!.Visibility != targetVis || approvalSlot.Visibility != targetVis)
        {
            approvalCard.Visibility = targetVis;
            approvalSlot.Visibility = targetVis;
            onLayoutChanged();
        }
    }

    void UpdateApprovalCountdown()
    {
        if (model.Pending.Count == 0 || approvalCountdown is null) return;
        var left = model.Pending[0].SecondsLeft;
        approvalCountdown.Text = left is { } s ? $"{s}s" : "";
    }

    async System.Threading.Tasks.Task Decide(bool allow, string scope)
    {
        var p = model.Pending.FirstOrDefault();
        if (p is not null) await model.DecidePermissionAsync(p, allow, scope);
    }
}
