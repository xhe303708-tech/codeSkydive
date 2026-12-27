using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Shapes;
using Windows.Foundation;
using Windows.UI;

namespace codeSkydive.CommandBar;

/// <summary>Vector glyphs of the output card: built when its phase changes, never once per model update.</summary>
internal static class OutputGlyphs
{
    public static FrameworkElement ForPhase(HudPhase phase) => phase switch
    {
        HudPhase.Running => Sparkle(),
        HudPhase.Finished => CheckCircle(),
        HudPhase.Queued => new FontIcon { Glyph = "\uE823", FontSize = 15, Foreground = HudLightGlass.Accent },
        HudPhase.Failed => new FontIcon { Glyph = "\uE7BA", FontSize = 15, Foreground = new SolidColorBrush(Color.FromArgb(255, 0xDC, 0x26, 0x26)) },
        _ => new FontIcon { Glyph = "\uE950", FontSize = 15, Foreground = HudLightGlass.Accent },
    };

    public static FrameworkElement Sparkle()
    {
        var fig = new PathFigure { StartPoint = new Point(8, 0.5), IsClosed = true, IsFilled = true };
        fig.Segments.Add(new QuadraticBezierSegment { Point1 = new Point(8.8, 7.2), Point2 = new Point(15.5, 8) });
        fig.Segments.Add(new QuadraticBezierSegment { Point1 = new Point(8.8, 8.8), Point2 = new Point(8, 15.5) });
        fig.Segments.Add(new QuadraticBezierSegment { Point1 = new Point(7.2, 8.8), Point2 = new Point(0.5, 8) });
        fig.Segments.Add(new QuadraticBezierSegment { Point1 = new Point(7.2, 7.2), Point2 = new Point(8, 0.5) });
        var geo = new PathGeometry();
        geo.Figures.Add(fig);
        return new Microsoft.UI.Xaml.Shapes.Path { Width = 16, Height = 16, Fill = HudLightGlass.Accent, Data = geo };
    }

    public static FrameworkElement CheckCircle()
    {
        var canvas = new Canvas { Width = 16, Height = 16 };
        var accent = HudLightGlass.Accent;
        canvas.Children.Add(new Ellipse { Width = 15, Height = 15, Stroke = accent, StrokeThickness = 1.5 });
        canvas.Children.Add(new Polyline
        {
            Stroke = accent, StrokeThickness = 1.7, StrokeLineJoin = PenLineJoin.Round,
            StrokeStartLineCap = PenLineCap.Round, StrokeEndLineCap = PenLineCap.Round,
            Points = [new Point(4.3, 8.0), new Point(6.9, 10.6), new Point(11.4, 5.4)],
        });
        return canvas;
    }

    public static FrameworkElement Close()
    {
        var canvas = new Canvas { Width = 10, Height = 10 };
        var ink = HudLightGlass.InkSub;
        static Line Stroke(double x1, double y1, double x2, double y2, Brush b) => new()
        {
            X1 = x1, Y1 = y1, X2 = x2, Y2 = y2, Stroke = b, StrokeThickness = 1.6,
            StrokeStartLineCap = PenLineCap.Round, StrokeEndLineCap = PenLineCap.Round,
        };
        canvas.Children.Add(Stroke(1, 1, 9, 9, ink));
        canvas.Children.Add(Stroke(9, 1, 1, 9, ink));
        return canvas;
    }
}
