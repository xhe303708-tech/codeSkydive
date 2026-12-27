using System.Numerics;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Imaging;
using Microsoft.UI.Xaml.Shapes;
using codeSkydive.Design;
using Windows.Foundation;
using Windows.UI;

namespace codeSkydive.Win.Shell;

/// <summary>
/// Brand launch card: a light Material 3 Expressive tonal surface, one brand-blue accent,
/// the current flower mark and a five-capsule marquee motion.
/// </summary>
public sealed partial class LaunchIntroWindow
{
    void BuildArt()
    {
        root = new Grid
        {
            Width = Width,
            Height = Height,
            Background = new SolidColorBrush(Color.FromArgb(0, 0, 0, 0)),
            RequestedTheme = ElementTheme.Light,
        };

        card = new Border
        {
            Width = CardWidth,
            Height = CardHeight,
            CornerRadius = new CornerRadius(36),
            Background = BrandTheme.HeroGradient(new Point(0.1, 0), new Point(0.9, 1)),
            BorderBrush = Solid(0x5C, 0x9E, 0xC0, 0xFF),
            BorderThickness = new Thickness(1),
            Shadow = new ThemeShadow(),
            Translation = new Vector3(0, 0, 20),
            HorizontalAlignment = HorizontalAlignment.Center,
            VerticalAlignment = VerticalAlignment.Center,
            RenderTransformOrigin = new Point(0.5, 0.5),
            RenderTransform = cardScale,
            Child = CreateBody(),
        };
        root.Children.Add(card);

        card.Opacity = 0;
        cardScale.ScaleX = cardScale.ScaleY = 0.92;
        iconHost.Opacity = 0;
        iconScale.ScaleX = iconScale.ScaleY = 0.78;
        iconRotate.Angle = -4;
        versionChip.Opacity = 0;
        chipShift.Y = -6;
        title.Opacity = 0;
        titleShift.Y = 10;
        subtitle.Opacity = 0;
        subtitleShift.Y = 8;
        pillsHost.Opacity = 0;
        pillsShift.Y = 6;
    }

    Grid CreateBody()
    {
        var layout = new Grid { Padding = new Thickness(24, 20, 24, 22), RowSpacing = 4 };
        layout.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        layout.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        layout.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        layout.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        layout.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        versionChip = new Border
        {
            HorizontalAlignment = HorizontalAlignment.Center,
            VerticalAlignment = VerticalAlignment.Center,
            Padding = new Thickness(12, 4, 12, 5),
            CornerRadius = new CornerRadius(999),
            Background = Solid(0x2A, 0x6A, 0x84, 0xF7),
            BorderBrush = Solid(0x5C, 0x9E, 0xC0, 0xFF),
            BorderThickness = new Thickness(1),
            Opacity = 0,
            RenderTransform = chipShift,
            Child = new TextBlock
            {
                Text = UpdateCheck.Current,
                FontFamily = new FontFamily("Segoe UI Variable Text"),
                FontSize = 11.5,
                CharacterSpacing = 30,
                FontWeight = Microsoft.UI.Text.FontWeights.Medium,
                Foreground = Solid(0xB2, 0xD4, 0xFF),
            },
        };
        Grid.SetRow(versionChip, 0);
        layout.Children.Add(versionChip);

        var hero = BuildHero();
        Grid.SetRow(hero, 1);
        layout.Children.Add(hero);

        title = new TextBlock
        {
            Text = "codeSkydive",
            HorizontalAlignment = HorizontalAlignment.Center,
            TextAlignment = TextAlignment.Center,
            FontFamily = new FontFamily("Segoe UI Variable Display"),
            FontSize = 31,
            FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
            Foreground = Solid(0xF4, 0xF8, 0xFF),
            Opacity = 0,
            RenderTransform = titleShift,
        };
        Grid.SetRow(title, 2);
        layout.Children.Add(title);

        subtitle = new TextBlock
        {
            Text = Loc.T("Launch_Starting"),
            HorizontalAlignment = HorizontalAlignment.Center,
            TextAlignment = TextAlignment.Center,
            FontFamily = new FontFamily("Segoe UI Variable Text"),
            FontSize = 13.5,
            CharacterSpacing = 20,
            Foreground = Solid(0xAF, 0xC1, 0xE8),
            Opacity = 0,
            RenderTransform = subtitleShift,
        };
        Grid.SetRow(subtitle, 3);
        layout.Children.Add(subtitle);

        pillsHost = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            Spacing = 9,
            Height = 24,
            HorizontalAlignment = HorizontalAlignment.Center,
            VerticalAlignment = VerticalAlignment.Center,
            Opacity = 0,
            RenderTransform = pillsShift,
        };
        var palette = new (byte R, byte G, byte B)[]
        {
            (0x4F, 0x6E, 0xF0), (0x6A, 0x84, 0xF7), (0x79, 0xB4, 0xF8),
            (0xB2, 0xE3, 0xFB), (0xE7, 0xF1, 0xFF),
        };
        for (var i = 0; i < palette.Length; i++)
        {
            var (r, g, b) = palette[i];
            var pill = new Border
            {
                Width = 9,
                Height = 16,
                CornerRadius = new CornerRadius(4.5),
                Background = Solid(r, g, b),
                Opacity = 0.55,
                HorizontalAlignment = HorizontalAlignment.Center,
                VerticalAlignment = VerticalAlignment.Center,
                RenderTransformOrigin = new Point(0.5, 0.5),
                RenderTransform = new ScaleTransform { ScaleY = 0.45 },
            };
            pills.Add(pill);
            pillsHost.Children.Add(pill);
        }
        Grid.SetRow(pillsHost, 4);
        layout.Children.Add(pillsHost);
        return layout;
    }

    Grid BuildHero()
    {
        var hero = new Grid
        {
            Height = 164,
            HorizontalAlignment = HorizontalAlignment.Center,
            VerticalAlignment = VerticalAlignment.Center,
        };
        hero.Children.Add(new Ellipse
        {
            Width = 174,
            Height = 174,
            Fill = Solid(0x24, 0x6A, 0x84, 0xF7),
            HorizontalAlignment = HorizontalAlignment.Center,
            VerticalAlignment = VerticalAlignment.Center,
        });
        hero.Children.Add(new Ellipse
        {
            Width = 144,
            Height = 144,
            Fill = Solid(0x16, 0xD8, 0xE3, 0xFC),
            Stroke = BrandTheme.RingGradient(new Point(0.1, 0), new Point(0.9, 1)),
            StrokeThickness = 5,
            HorizontalAlignment = HorizontalAlignment.Center,
            VerticalAlignment = VerticalAlignment.Center,
        });
        iconHost = new Grid
        {
            Width = 108,
            Height = 108,
            Opacity = 0,
            HorizontalAlignment = HorizontalAlignment.Center,
            VerticalAlignment = VerticalAlignment.Center,
            RenderTransformOrigin = new Point(0.5, 0.5),
            RenderTransform = new TransformGroup { Children = { iconScale, iconRotate } },
        };
        var iconPath = System.IO.Path.Combine(AppContext.BaseDirectory, "Assets", "codeSkydive.png");
        if (File.Exists(iconPath))
            iconHost.Children.Add(new Image
            {
                Source = new BitmapImage(new Uri(iconPath)),
                Width = 98,
                Height = 98,
                Stretch = Stretch.Uniform,
            });
        hero.Children.Add(iconHost);
        return hero;
    }

    static SolidColorBrush Solid(byte r, byte g, byte b, byte a = 255) =>
        new(Color.FromArgb(a, r, g, b));
}
