using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using codeSkydive.Design.Controls;
using codeSkydive.Win.Shell;
using codeSkydive.Win.Strings;
using Windows.Foundation;

namespace codeSkydive.CommandBar;

/// <summary>
/// Owner hookup, native drag hit-testing and the elevated-target banner in light glass. Dragging is handled by
/// one native path (<c>WM_NCHITTEST</c> returning <c>HTCAPTION</c> on non-interactive glass and <c>HTCLIENT</c> on
/// buttons/text boxes), so Windows moves the window natively and XAML never releases pointer capture mid-click.
/// </summary>
public sealed partial class HudView
{
    Border? elevatedBanner;
    Button? elevatedActionBtn;

    public HudWindow? Owner { get; set; }

    internal void AttachOwner(HudWindow window)
    {
        Owner = window;
        window.DragHandleTest = HitDragHandle;
    }

    public void SetPermissionMenuOpen(bool open) => SetQuickOpen(open, open ? "permission" : null);

    void InitElevatedBanner()
    {
        var card = new Border { Width = 372, CornerRadius = new CornerRadius(18), HorizontalAlignment = HorizontalAlignment.Center };
        HudLightGlass.DressCard(card, 18);
        elevatedBanner = card;

        var stack = new StackPanel { Margin = new Thickness(14, 10, 14, 12), Spacing = 8 };
        var titleRow = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        titleRow.Children.Add(new FontIcon { Glyph = "\uEA18", FontSize = 14, Foreground = HudLightGlass.Accent });
        titleRow.Children.Add(HudLightGlass.Text(OverhaulStrings.T("Permission_ElevatedBannerTitle"), 13, HudLightGlass.Ink, Microsoft.UI.Text.FontWeights.SemiBold));
        stack.Children.Add(titleRow);

        var body = HudLightGlass.Text(OverhaulStrings.T("Permission_ElevatedBannerBody"), 12, HudLightGlass.InkSub);
        body.TextWrapping = TextWrapping.Wrap;
        stack.Children.Add(body);

        var btnLabel = HudLightGlass.Text(OverhaulStrings.T("Permission_ElevatedButton"), 12, HudLightGlass.Accent, Microsoft.UI.Text.FontWeights.SemiBold);
        btnLabel.Margin = new Thickness(10, 6, 10, 6);
        var actionBtn = ControlPalette.CreateBareButton();
        actionBtn.Content = new Border { CornerRadius = new CornerRadius(12), Background = HudLightGlass.SelectedFill, Child = btnLabel };
        actionBtn.HorizontalAlignment = HorizontalAlignment.Left;
        actionBtn.Click += async (_, _) =>
        {
            actionBtn.IsEnabled = false;
            var prev = btnLabel.Text;
            btnLabel.Text = "…";
            var result = await AdminControlManager.EnableAsync();
            actionBtn.IsEnabled = true;
            if (result.Ok) model.MarkAdminEnabled();
            else btnLabel.Text = prev;
            RefreshElevatedBanner();
        };
        elevatedActionBtn = actionBtn;
        stack.Children.Add(actionBtn);

        card.Child = stack;
        elevatedBanner.Visibility = Visibility.Collapsed;
        elevatedSlot.Visibility = Visibility.Collapsed;
        elevatedSlot.Children.Add(elevatedBanner);

        model.ElevatedChanged += () => DispatcherQueue.TryEnqueue(RefreshElevatedBanner);
        model.PermissionChanged += () => DispatcherQueue.TryEnqueue(RefreshElevatedBanner);
    }

    void RefreshElevatedBanner()
    {
        var show = model.ElevatedBlocked && !model.AdminControlEnabled;
        var target = show ? Visibility.Visible : Visibility.Collapsed;
        if (elevatedBanner!.Visibility != target || elevatedSlot.Visibility != target)
        {
            elevatedBanner.Visibility = target;
            elevatedSlot.Visibility = target;
            onLayoutChanged();
        }
    }

    /// <summary>
    /// <paramref name="windowDip"/> is in window-client DIP coordinates. Returns true (HTCAPTION) over non-interactive
    /// glass of the capsule or open cards, false (HTCLIENT) over buttons, text boxes and interactive controls.
    /// </summary>
    bool HitDragHandle(Point windowDip)
    {
        try
        {
            var toRoot = TransformToVisual(null);
            if (toRoot.Inverse is not { } inverse) return false;
            var p = inverse.TransformPoint(windowDip); // point in this view's local DIP space
            if (OnInteractive(this, p)) return false;

            if (InElement(capsuleHost, p)) return true;
            if (quickCardSlot.Visibility == Visibility.Visible && InElement(quickCard, p)) return true;
            if (elevatedBanner is { Visibility: Visibility.Visible } eb && InElement(eb, p)) return true;
            if (approvalCard is { Visibility: Visibility.Visible } ac && InElement(ac, p)) return true;
            foreach (var child in taskList.Children)
                if (child is FrameworkElement fe && InElement(fe, p)) return true;
            return false;
        }
        catch { return false; }
    }

    bool InElement(FrameworkElement el, Point pLocal)
    {
        if (el.Visibility != Visibility.Visible || el.ActualWidth <= 0 || el.ActualHeight <= 0) return false;
        try
        {
            var b = el.TransformToVisual(this).TransformBounds(new Rect(0, 0, el.ActualWidth, el.ActualHeight));
            return b.Contains(pLocal);
        }
        catch { return false; }
    }

    bool OnInteractive(DependencyObject node, Point pLocal)
    {
        if (node is FrameworkElement { Visibility: not Visibility.Visible }) return false;
        if (node is Microsoft.UI.Xaml.Controls.Primitives.ButtonBase or TextBox or ComboBox or ToggleSwitch
            or Slider or ScrollViewer or ListViewBase or NumberBox or PasswordBox
            && node is FrameworkElement fe && InElement(fe, pLocal))
            return true;
        var count = Microsoft.UI.Xaml.Media.VisualTreeHelper.GetChildrenCount(node);
        for (var i = 0; i < count; i++)
            if (OnInteractive(Microsoft.UI.Xaml.Media.VisualTreeHelper.GetChild(node, i), pLocal)) return true;
        return false;
    }

    /// <summary>Suppresses hover tips in this HUD window while the quick card is open; other windows keep theirs.</summary>
    void InstallQuickTipFilter()
    {
        var prev = HoverTip.Filter;
        HoverTip.Filter = anchor => !ReferenceEquals(anchor.XamlRoot, XamlRoot)
            ? prev?.Invoke(anchor) ?? true
            : !quickOpen;
    }
}
