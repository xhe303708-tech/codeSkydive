using System.Numerics;
using Microsoft.Graphics.Canvas;
using Microsoft.Graphics.Canvas.Brushes;
using Microsoft.Graphics.Canvas.Effects;
using Microsoft.Graphics.Canvas.Geometry;
using Microsoft.Graphics.Canvas.Text;
using Windows.UI;

namespace codeSkydive.Companion;

/// <summary>
/// Rasterises the brand agent cursor with Win2D: a crisp deep-navy-to-accent arrow with a white rim (high
/// contrast on light and dark windows), soft aura, expanding click-ripple frames and a name pill.
/// The arrow tip sits at (<see cref="TipDipX"/>, <see cref="TipDipY"/>) so visual tip equals click point.
/// </summary>
internal static class AgentCursorRenderer
{
    public const float Pad = 48f;
    public const float DipWidth = 210f + 2 * Pad;
    public const float DipHeight = 72f + 2 * Pad;
    public const float TipDipX = 9f + Pad;
    public const float TipDipY = 9f + Pad;

    public static (byte[] Pixels, int WidthPx, int HeightPx) Render(string agent, string? caption, CursorTint tint, bool dark, uint dpi) =>
        RenderFrame(agent, caption, tint, dark, dpi, 0f, 0);

    public static (byte[] Pixels, int WidthPx, int HeightPx) RenderFrame(
        string agent, string? caption, CursorTint tint, bool dark, uint dpi, float rippleRadius, byte rippleAlpha, float pressScale = 1f)
    {
        var scale = Math.Max(1f, dpi / 96f);
        var wPx = (int)Math.Ceiling(DipWidth * scale);
        var hPx = (int)Math.Ceiling(DipHeight * scale);

        var device = CanvasDevice.GetSharedDevice();
        using var target = new CanvasRenderTarget(device, DipWidth, DipHeight, dpi);
        using (var ds = target.CreateDrawingSession())
        {
            ds.Clear(Color.FromArgb(0, 0, 0, 0));
            DrawLocal(ds, agent, tint, dark, rippleRadius, rippleAlpha, pressScale);
        }
        return (target.GetPixelBytes(), wPx, hPx);
    }

    public static void Draw(CanvasDrawingSession ds, string agent, CursorTint tint, bool dark) =>
        DrawLocal(ds, agent, tint, dark, 0f, 0);

    static void DrawLocal(CanvasDrawingSession ds, string agent, CursorTint tint, bool dark, float rippleRadius, byte rippleAlpha, float pressScale = 1f)
    {
        var saved = ds.Transform;
        // Press feedback scales arrow/glow around the arrow tip (9, 9 local DIP); badge stays unscaled.
        var localT = Matrix3x2.CreateTranslation(Pad, Pad);
        ds.Transform = (pressScale != 1f ? Matrix3x2.CreateScale(pressScale, new Vector2(9f, 9f)) * localT : localT) * saved;
        DrawAura(ds, tint.Color, dark);
        if (rippleAlpha > 0) DrawRipple(ds, tint.Color, rippleRadius, rippleAlpha);
        DrawPointer(ds, tint, dark);
        DrawLogoTail(ds);
        ds.Transform = localT * saved;
        DrawBadge(ds, agent, tint);
        ds.Transform = saved;
    }

    static readonly Lazy<CanvasBitmap?> LogoBitmap = new(LoadLogoBitmap);

    static CanvasBitmap? LoadLogoBitmap()
    {
        try
        {
            var path = Path.Combine(AppContext.BaseDirectory, "Assets", "codeSkydive.png");
            if (!File.Exists(path)) return null;
            return CanvasBitmap.LoadAsync(CanvasDevice.GetSharedDevice(), path).AsTask().GetAwaiter().GetResult();
        }
        catch { return null; }
    }

    static void DrawLogoTail(CanvasDrawingSession ds)
    {
        // User's four-petal ice-blue flower + deep navy triangle rides as the arrow's tail; tip (9,9) stays untouched.
        const float cx = 29f, cy = 27f, r = 13.5f;
        DrawBlurred(ds, 3f, s => s.FillCircle(cx, cy + 1.5f, r + 0.5f, Color.FromArgb(80, 10, 22, 48)));
        ds.FillCircle(cx, cy, r, Color.FromArgb(236, 244, 249, 255));
        ds.DrawCircle(cx, cy, r, Color.FromArgb(245, 255, 255, 255), 1.6f);
        if (LogoBitmap.Value is { } bmp)
            ds.DrawImage(bmp, new Windows.Foundation.Rect(cx - 11.5f, cy - 11.5f, 23f, 23f));
    }

    static Color WithAlpha(Color c, double a) => Color.FromArgb((byte)Math.Round(Math.Clamp(a, 0, 1) * 255), c.R, c.G, c.B);

    static void DrawBlurred(CanvasDrawingSession ds, float sigma, Action<CanvasDrawingSession> draw)
    {
        using var list = new CanvasCommandList(ds);
        using (var inner = list.CreateDrawingSession()) draw(inner);
        using var blur = new GaussianBlurEffect
        {
            Source = list,
            BlurAmount = sigma,
            BorderMode = EffectBorderMode.Soft,
            Optimization = EffectOptimization.Quality,
        };
        ds.DrawImage(blur);
    }

    static void DrawAura(CanvasDrawingSession ds, Color accent, bool dark)
    {
        DrawBlurred(ds, 14f, s => s.FillEllipse(17f, 23f, 22f, 17f, WithAlpha(accent, dark ? 0.32 : 0.22)));
        DrawBlurred(ds, 8f, s => s.FillEllipse(15f, 21f, 12f, 10f, WithAlpha(accent, dark ? 0.60 : 0.42)));
    }

    static void DrawRipple(CanvasDrawingSession ds, Color accent, float radius, byte alpha)
    {
        var r = radius / 255f;
        var whiteHalo = Color.FromArgb((byte)Math.Round(alpha * 0.45), 255, 255, 255);
        ds.DrawCircle(9f, 9f, radius, whiteHalo, 4.4f);
        ds.DrawCircle(9f, 9f, radius, WithAlpha(accent, r * 0.85), 2.2f);
        if (radius < 24f)
            ds.FillCircle(9f, 9f, Math.Max(2.5f, radius * 0.16f), WithAlpha(accent, r * 0.35));
    }

    static ICanvasBrush CreateFillBrush(ICanvasResourceCreator rc, CursorTint tint, float x, float y, float w, float h)
    {
        if (tint.Gradient is not { Length: >= 2 } g) return new CanvasSolidColorBrush(rc, tint.Color);
        var stops = new CanvasGradientStop[g.Length];
        for (var i = 0; i < g.Length; i++)
            stops[i] = new CanvasGradientStop { Position = (float)i / (g.Length - 1), Color = g[i] };
        return new CanvasLinearGradientBrush(rc, stops)
        {
            StartPoint = new Vector2(x, y),
            EndPoint = new Vector2(x + w, y + h),
        };
    }

    static CanvasGeometry PointerGeometry(ICanvasResourceCreator rc)
    {
        Vector2 P(float dx, float dy) => new(9f + dx, 9f + dy);
        using var pb = new CanvasPathBuilder(rc);
        pb.BeginFigure(P(0f, 0f));
        pb.AddLine(P(23.8f, 11.4f));
        pb.AddLine(P(14.6f, 13.8f));
        pb.AddLine(P(18.7f, 23.6f));
        pb.AddLine(P(14.5f, 25.3f));
        pb.AddLine(P(10.4f, 15.4f));
        pb.AddLine(P(3.2f, 21.6f));
        pb.EndFigure(CanvasFigureLoop.Closed);
        return CanvasGeometry.CreatePath(pb);
    }

    static void DrawPointer(CanvasDrawingSession ds, CursorTint tint, bool dark)
    {
        using var geo = PointerGeometry(ds);
        DrawBlurred(ds, 2.5f, s =>
        {
            using var g = geo.Transform(Matrix3x2.CreateTranslation(0f, 1.6f));
            s.FillGeometry(g, Color.FromArgb(dark ? (byte)125 : (byte)92, 0, 0, 0));
        });

        using var rim = new CanvasSolidColorBrush(ds, Color.FromArgb(246, 255, 255, 255));
        using var fillBrush = CreateFillBrush(ds, tint, 9f, 9f, 26f, 26f);
        var style = new CanvasStrokeStyle { LineJoin = CanvasLineJoin.Round, StartCap = CanvasCapStyle.Round, EndCap = CanvasCapStyle.Round };
        ds.FillGeometry(geo, fillBrush);
        ds.DrawGeometry(geo, rim, 2.2f, style);
        ds.FillGeometry(geo, fillBrush);
        ds.DrawGeometry(geo, Color.FromArgb(60, 255, 255, 255), 0.7f);
    }

    static void DrawBadge(CanvasDrawingSession ds, string agent, CursorTint tint)
    {
        if (string.IsNullOrWhiteSpace(agent)) return;
        const float bx = 46f, by = 26f, padX = 8f, padY = 3.5f, maxW = 168f;

        using var nameFmt = new CanvasTextFormat
        {
            FontFamily = "Segoe UI Variable Small",
            FontSize = 11f,
            FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
            WordWrapping = CanvasWordWrapping.NoWrap,
            TrimmingGranularity = CanvasTextTrimmingGranularity.Character,
        };
        using var nameLayout = new CanvasTextLayout(ds, agent, nameFmt, maxW - padX * 2, 18f);
        var pillW = Math.Min(maxW, Math.Max(36f, (float)nameLayout.LayoutBounds.Width + padX * 2));
        var pillH = (float)nameLayout.LayoutBounds.Height + padY * 2;
        var radius = pillH / 2f;

        DrawBlurred(ds, 3f, s => s.FillRoundedRectangle(bx, by + 1.5f, pillW, pillH, radius, radius, Color.FromArgb(72, 0, 0, 0)));
        using var pillBrush = CreateFillBrush(ds, tint, bx, by, pillW, pillH);
        ds.FillRoundedRectangle(bx, by, pillW, pillH, radius, radius, pillBrush);
        ds.DrawRoundedRectangle(bx, by, pillW, pillH, radius, radius, Color.FromArgb(180, 255, 255, 255), 1f);
        ds.DrawTextLayout(nameLayout, bx + padX, by + padY - 1f, Color.FromArgb(255, 255, 255, 255));
    }
}
