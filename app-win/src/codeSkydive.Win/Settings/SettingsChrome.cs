using System.Runtime.InteropServices;
using Microsoft.UI;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using codeSkydive.Design.Controls;
using codeSkydive.Win.Shell;
using Windows.UI;
using WinRT.Interop;

namespace codeSkydive.Win.Settings;

/// <summary>
/// Ice-blue light palette and control factories used exclusively by Settings and its dialogs. WindowChrome stays
/// dark so Notice/Support/UpdateBanner windows are untouched. Text tokens use WCAG AA contrast on light
/// surfaces; blue (#2E6BFF) is the single accent.
/// </summary>
internal static partial class SettingsChrome
{
    public static readonly Color BgWindow = Hex(0xF2F7FE);
    public static readonly Color BgSidebar = Hex(0xE7F0FD);
    public static readonly Color BgCard = Colors.White;
    public static readonly Color BorderSubtle = Hex(0xD6E4F8);
    public static readonly Color DividerColor = Hex(0xE7EFFB);
    public static readonly Color TextPrimary = Hex(0x1B2538);
    public static readonly Color TextSecondary = Hex(0x536480);
    public static readonly Color Accent = Hex(0x2E6BFF);
    public static readonly Color AccentSoftBg = Hex(0xD9E8FF);
    public static readonly Color ButtonNormalBg = Hex(0xEDF4FF);
    public static readonly Color ButtonHoverBg = Hex(0xDFEEFF);
    public static readonly Color ButtonPressedBg = Hex(0xCCE2FF);
    public static readonly Color StatusGreen = WindowChrome.StatusGreen;
    public static readonly Color StatusAmber = WindowChrome.StatusAmber;
    public static readonly Color StatusRed = WindowChrome.StatusRed;

    public static Color Hex(uint rgb) => WindowChrome.Hex(rgb);

    [DllImport("dwmapi.dll")] private static extern int DwmSetWindowAttribute(nint hwnd, int attr, ref int val, int size);

    public static void Configure(Window window, string title, int visibleWidth, int visibleHeight, bool resizable = false)
    {
        WindowChrome.Configure(window, title, visibleWidth, visibleHeight, resizable);
        var hwnd = WindowNative.GetWindowHandle(window);
        int dark = 0;
        DwmSetWindowAttribute(hwnd, 20 /* DWMWA_USE_IMMERSIVE_DARK_MODE */, ref dark, sizeof(int));
        var windowId = Win32Interop.GetWindowIdFromWindow(hwnd);
        var appWindow = AppWindow.GetFromWindowId(windowId);
        if (appWindow.TitleBar != null)
        {
            var tb = appWindow.TitleBar;
            tb.ForegroundColor = TextPrimary;
            tb.InactiveForegroundColor = TextSecondary;
            tb.ButtonForegroundColor = TextSecondary;
            tb.ButtonInactiveForegroundColor = TextSecondary;
            tb.ButtonHoverBackgroundColor = Color.FromArgb(22, 46, 107, 255);
            tb.ButtonHoverForegroundColor = Accent;
        }
    }

    public static void AttachFixedCaption(Window window, Grid root, double leftInset = 0)
    {
        WindowChrome.AttachFixedCaption(window, root, leftInset);
        foreach (var button in FindCaptionButtons(root))
        {
            button.Resources["ButtonForeground"] = new SolidColorBrush(TextSecondary);
            button.Resources["ButtonForegroundPointerOver"] = new SolidColorBrush(Accent);
            button.Resources["ButtonBackgroundPointerOver"] = new SolidColorBrush(Color.FromArgb(20, 46, 107, 255));
        }
    }

    static IEnumerable<Button> FindCaptionButtons(DependencyObject node)
    {
        var count = Microsoft.UI.Xaml.Media.VisualTreeHelper.GetChildrenCount(node);
        for (var i = 0; i < count; i++)
        {
            var child = Microsoft.UI.Xaml.Media.VisualTreeHelper.GetChild(node, i);
            if (child is Button b && b.Width == 38 && b.Height == 28) yield return b;
            foreach (var nested in FindCaptionButtons(child)) yield return nested;
        }
    }

    public static Button MakeMacButton(string text, Action onClick, bool enabled = true)
    {
        var normal = new SolidColorBrush(ButtonNormalBg);
        var hover = new SolidColorBrush(ButtonHoverBg);
        var pressed = new SolidColorBrush(ButtonPressedBg);
        var fg = new SolidColorBrush(TextPrimary);
        var border = new SolidColorBrush(Hex(0xCFE0F9));
        var borderHover = new SolidColorBrush(Hex(0x9EC5FF));
        var btn = new Button
        {
            Content = new TextBlock
            {
                Text = text, FontSize = 12.5, Foreground = fg,
                FontWeight = Microsoft.UI.Text.FontWeights.Medium, VerticalAlignment = VerticalAlignment.Center,
            },
            MinHeight = 30,
            Height = 30,
            Padding = new Thickness(14, 0, 14, 0),
            CornerRadius = new CornerRadius(8),
            BorderBrush = border,
            BorderThickness = new Thickness(1),
            Background = normal,
            IsEnabled = enabled,
            Opacity = enabled ? 1.0 : 0.5,
            UseSystemFocusVisuals = false,
        };
        btn.Resources["ButtonBackground"] = normal;
        btn.Resources["ButtonBackgroundPointerOver"] = hover;
        btn.Resources["ButtonBackgroundPressed"] = pressed;
        btn.Resources["ButtonBackgroundDisabled"] = new SolidColorBrush(ButtonNormalBg);
        btn.Resources["ButtonForeground"] = fg;
        btn.Resources["ButtonForegroundPointerOver"] = fg;
        btn.Resources["ButtonForegroundPressed"] = fg;
        btn.Resources["ButtonForegroundDisabled"] = fg;
        btn.Resources["ButtonBorderBrush"] = border;
        btn.Resources["ButtonBorderBrushPointerOver"] = borderHover;
        btn.Resources["ButtonBorderBrushPressed"] = borderHover;
        TactileButton.Attach(btn, 0.96);
        AutomationProperties.SetName(btn, text);
        btn.Click += (_, _) => onClick();
        return btn;
    }
    public static Button StyleLightButton(Button btn)
    {
        var normal = new SolidColorBrush(ButtonNormalBg);
        var hover = new SolidColorBrush(ButtonHoverBg);
        var pressed = new SolidColorBrush(ButtonPressedBg);
        var fg = new SolidColorBrush(TextPrimary);
        var border = new SolidColorBrush(Hex(0xCFE0F9));
        var borderHover = new SolidColorBrush(Hex(0x9EC5FF));
        var label = btn.Content as string;
        if (label is not null)
        {
            btn.Content = new TextBlock { Text = label, FontSize = 12.5, Foreground = fg, FontWeight = Microsoft.UI.Text.FontWeights.Medium, VerticalAlignment = VerticalAlignment.Center };
            AutomationProperties.SetName(btn, label);
        }
        btn.MinHeight = 30;
        btn.Padding = new Thickness(14, 4, 14, 4);
        btn.CornerRadius = new CornerRadius(8);
        btn.BorderThickness = new Thickness(1);
        btn.BorderBrush = border;
        btn.Background = normal;
        btn.RequestedTheme = ElementTheme.Light;
        btn.UseSystemFocusVisuals = false;
        btn.Resources["ButtonBackground"] = normal;
        btn.Resources["ButtonBackgroundPointerOver"] = hover;
        btn.Resources["ButtonBackgroundPressed"] = pressed;
        btn.Resources["ButtonBackgroundDisabled"] = new SolidColorBrush(ButtonNormalBg);
        btn.Resources["ButtonForeground"] = fg;
        btn.Resources["ButtonForegroundPointerOver"] = fg;
        btn.Resources["ButtonForegroundPressed"] = fg;
        btn.Resources["ButtonForegroundDisabled"] = fg;
        btn.Resources["ButtonBorderBrush"] = border;
        btn.Resources["ButtonBorderBrushPointerOver"] = borderHover;
        btn.Resources["ButtonBorderBrushPressed"] = borderHover;
        TactileButton.Attach(btn, 0.96);
        return btn;
    }
    public static TextBox MakeMacTextField(string text, string placeholder = "", double width = 220)
    {
        var tb = new TextBox
        {
            Text = text, PlaceholderText = placeholder, Width = width, FontSize = 13,
            TextAlignment = TextAlignment.Right, BorderThickness = new Thickness(0),
            Background = new SolidColorBrush(Colors.Transparent), Foreground = new SolidColorBrush(TextPrimary),
            Padding = new Thickness(4, 6, 2, 0), MinHeight = 28, VerticalAlignment = VerticalAlignment.Center,
            UseSystemFocusVisuals = false,
        };
        return MacField.Apply(tb, TextPrimary);
    }



    public static Grid MakeLabeledRow(string label, FrameworkElement control, string? subtitle = null)
    {
        var grid = new Grid { ColumnSpacing = 12 };
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var left = new StackPanel { Spacing = 3, VerticalAlignment = VerticalAlignment.Center };
        left.Children.Add(new TextBlock { Text = label, FontSize = 13, FontWeight = Microsoft.UI.Text.FontWeights.Medium, Foreground = new SolidColorBrush(TextPrimary), TextWrapping = TextWrapping.Wrap });
        if (!string.IsNullOrEmpty(subtitle)) left.Children.Add(MakeCaption(subtitle, 12));
        Grid.SetColumn(left, 0);
        grid.Children.Add(left);

        if (control is MacSwitch && string.IsNullOrEmpty(AutomationProperties.GetName(control))) AutomationProperties.SetName(control, label);
        if (control is MacSwitch && !string.IsNullOrEmpty(subtitle) && string.IsNullOrEmpty(AutomationProperties.GetHelpText(control))) AutomationProperties.SetHelpText(control, subtitle);
        control.VerticalAlignment = VerticalAlignment.Center;
        Grid.SetColumn(control, 1);
        grid.Children.Add(control);
        return grid;
    }
}
