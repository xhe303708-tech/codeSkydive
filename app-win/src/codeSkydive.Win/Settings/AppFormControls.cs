using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using codeSkydive.Design.Controls;
using codeSkydive.Win.Shell;

namespace codeSkydive.Win.Settings;

/// <summary>
/// In-app drawn form controls for the relay editor page (no WinUI ContentDialog, MenuFlyout, system button bar or
/// default Fluent chrome). Buttons override their template resources so pointer-over and pressed states keep the
/// app's palette instead of turning into Windows accent/white surfaces.
/// </summary>
internal static class AppFormControls
{
    static readonly Windows.UI.Color NormalBg = SettingsChrome.Hex(0xEDF4FF);
    static readonly Windows.UI.Color NormalHover = SettingsChrome.Hex(0xDFEEFF);
    static readonly Windows.UI.Color NormalPressed = SettingsChrome.Hex(0xCCE2FF);

    public static Button MakeButton(string text, Action onClick, bool primary = false, double minWidth = 72, string? glyph = null)
    {
        var fg = primary ? Microsoft.UI.Colors.White : SettingsChrome.TextPrimary;
        var bg = primary ? VoiceParts.Accent : NormalBg;
        var hover = primary ? SettingsChrome.Hex(0x2B95FF) : NormalHover;
        var pressed = primary ? SettingsChrome.Hex(0x0670DB) : NormalPressed;
        UIElement content;
        if (glyph is not null)
        {
            var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 5, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
            row.Children.Add(new FontIcon { Glyph = glyph, FontSize = 11, Foreground = new SolidColorBrush(fg), VerticalAlignment = VerticalAlignment.Center });
            row.Children.Add(new TextBlock { Text = text, FontSize = 12, Foreground = new SolidColorBrush(fg), VerticalAlignment = VerticalAlignment.Center });
            content = row;
        }
        else
        {
            content = new TextBlock { Text = text, FontSize = 12, Foreground = new SolidColorBrush(fg), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
        }

        var b = new Button
        {
            Content = content, MinWidth = minWidth, MinHeight = 30, Height = 30, Padding = new Thickness(10, 0, 10, 0),
            CornerRadius = new CornerRadius(8), BorderThickness = new Thickness(1), BorderBrush = new SolidColorBrush(primary ? bg : SettingsChrome.Hex(0xCFE0F9)), Background = new SolidColorBrush(bg),
            UseSystemFocusVisuals = false, IsTabStop = false, HorizontalContentAlignment = HorizontalAlignment.Stretch, VerticalContentAlignment = VerticalAlignment.Center,
        };
        b.Resources["ButtonBackground"] = new SolidColorBrush(bg);
        b.Resources["ButtonBackgroundPointerOver"] = new SolidColorBrush(hover);
        b.Resources["ButtonBackgroundPressed"] = new SolidColorBrush(pressed);
        b.Resources["ButtonBackgroundDisabled"] = new SolidColorBrush(bg);
        b.Resources["ButtonForeground"] = new SolidColorBrush(fg);
        b.Resources["ButtonForegroundPointerOver"] = new SolidColorBrush(fg);
        b.Resources["ButtonForegroundPressed"] = new SolidColorBrush(fg);
        b.Resources["ButtonForegroundDisabled"] = new SolidColorBrush(fg);
        var clear = new SolidColorBrush(Windows.UI.Color.FromArgb(0, 0, 0, 0));
        b.Resources["ButtonBorderBrush"] = b.BorderBrush;
        b.Resources["ButtonBorderBrushPointerOver"] = new SolidColorBrush(primary ? hover : SettingsChrome.Hex(0x9EC5FF));
        b.Resources["ButtonBorderBrushPressed"] = new SolidColorBrush(primary ? pressed : SettingsChrome.Hex(0x9EC5FF));
        TactileButton.Attach(b, 0.96);
        b.Click += (_, _) => onClick();
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(b, text);
        return b;
    }

    public static void SetText(Button b, string text)
    {
        if (b.Content is TextBlock tb) tb.Text = text;
        else if (b.Content is StackPanel sp && sp.Children.LastOrDefault() is TextBlock last) last.Text = text;
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(b, text);
    }

    public static void SetBusy(Button b, bool isBusy)
    {
        b.IsEnabled = !isBusy;
        b.Opacity = isBusy ? 0.6 : 1.0;
    }

    /// <summary>A dark rounded input shell (returned in shell) holding a borderless, left-aligned MacField (returned in box).</summary>
    public static TextBox TextInput(string text, string placeholder, double width, out Border shell) =>
        (TextBox)BuildInput(new TextBox
        {
            Text = text, PlaceholderText = placeholder, FontSize = 13, TextAlignment = TextAlignment.Left,
            MinHeight = 22, VerticalAlignment = VerticalAlignment.Center, UseSystemFocusVisuals = false, Padding = new Thickness(0, 2, 0, 2),
        }, width, out shell);

    public static PasswordBox KeyInput(string placeholder, double width, out Border shell)
    {
        var box = new PasswordBox
        {
            FontSize = 13, MinHeight = 22, UseSystemFocusVisuals = false, PasswordRevealMode = PasswordRevealMode.Peek,
            HorizontalContentAlignment = HorizontalAlignment.Left, PlaceholderText = placeholder, Padding = new Thickness(0, 2, 0, 2),
        };
        return (PasswordBox)BuildInput(box, width, out shell);
    }

    static Control BuildInput<T>(T box, double width, out Border shell) where T : Control
    {
        MacField.Apply(box, SettingsChrome.TextPrimary);
        box.HorizontalAlignment = HorizontalAlignment.Stretch;
        box.Width = width - 18;
        shell = new Border
        {
            Width = width, MinHeight = 32, CornerRadius = new CornerRadius(6), Padding = new Thickness(9, 3, 7, 3),
            HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Center,
            Background = new SolidColorBrush(SettingsChrome.Hex(0xFFFFFF)),
            BorderBrush = new SolidColorBrush(SettingsChrome.Hex(0xCFE0F9)), BorderThickness = new Thickness(1),
            Child = box,
        };
        return box;
    }
}
