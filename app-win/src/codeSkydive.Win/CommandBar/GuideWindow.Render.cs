using System.Numerics;
using Microsoft.Graphics.Canvas;
using Microsoft.Graphics.Canvas.Brushes;
using Microsoft.Graphics.Canvas.Geometry;
using Microsoft.Graphics.Canvas.Text;
using Windows.UI;

namespace codeSkydive.CommandBar;

/// <summary>Win2D drawing for one <see cref="GuideItem"/>: pointer arrow, note card, ring/ellipse or pen strokes, plus hover X.</summary>
internal sealed partial class GuideWindow
{
    static readonly Color AccentBlue = Color.FromArgb(255, 106, 132, 247);

    public void Render()
    {
        if (hwnd == 0) return;
        try { RenderCore(); } catch (Exception e) { global::codeSkydive.Win.Shell.CrashLog.Write("guide overlay: render failed", e); }
    }

    void RenderCore()
    {
        var s = Math.Max(1f, dpi / 96f);
        var device = CanvasDevice.GetSharedDevice();

        // Caption text: note combines label (optional) + body; other kinds show label or text as one bubble.
        string caption;
        if (item.Kind == "note")
            caption = string.IsNullOrWhiteSpace(item.Label) || item.Text == item.Label ? item.Text : $"{item.Label}\n{item.Text}";
        else
            caption = string.IsNullOrWhiteSpace(item.Label) ? item.Text : item.Text.Length > 0 && item.Text != item.Label ? $"{item.Label}\n{item.Text}" : item.Label;

        using var fmt = new CanvasTextFormat { FontFamily = "Microsoft YaHei UI", FontSize = 13f, FontWeight = Microsoft.UI.Text.FontWeights.Medium, WordWrapping = CanvasWordWrapping.Wrap };
        using var layout = string.IsNullOrWhiteSpace(caption) ? null : new CanvasTextLayout(device, caption, fmt, 256f, 380f);
        float bw = layout is null ? 0f : Math.Clamp((float)Math.Ceiling(layout.LayoutBounds.Width) + 22f, 44f, 278f);
        float bh = layout is null ? 0f : (float)Math.Ceiling(layout.LayoutBounds.Height) + 16f;

        var kind = item.Kind;
        var strokes = item.Strokes;
        float rx = Math.Max(22f, (float)(item.Size / s)), ry = rx * 0.72f;
        float minL = -16, minT = -16, maxR = 16, maxB = 16;
        float bx = 0, by = 0; // bubble top-left in local DIP relative to anchor

        switch (kind)
        {
            case "ring":
            case "ellipse":
                if (kind == "ring") ry = rx;
                minL = -rx - 16; maxR = rx + 16; minT = -ry - 16; maxB = ry + 16;
                if (layout is not null) { bx = -bw / 2; by = ry + 14; minL = Math.Min(minL, bx - 8); maxR = Math.Max(maxR, bx + bw + 8); maxB = Math.Max(maxB, by + bh + 8); }
                break;
            case "pointer":
                minL = -8; minT = -8; maxR = 40; maxB = 54;
                if (layout is not null) { bx = 32; by = 26; maxR = Math.Max(maxR, bx + bw + 8); maxB = Math.Max(maxB, by + bh + 8); }
                break;
            case "note":
                {
                    const float cardL = 18, cardT = 12;
                    var cw = bw + 6; var ch = bh + 6;
                    minL = -12; minT = -12; maxR = cardL + cw + 14; maxB = Math.Max(14, cardT + ch + 14);
                    bx = cardL + 3; by = cardT + 3; // text offset inside card (padding 12-3)
                    break;
                }
            default:
                {
                    // box, arrow, underline, cross, check, freehand: draw stroke polylines with pixel fidelity.
                    float minDx = -30, maxDx = 30, minDy = -20, maxDy = 20;
                    if (strokes.Count > 0)
                    {
                        var all = strokes.SelectMany(p => p).ToArray();
                        if (all.Length > 0)
                        {
                            minDx = (float)((all.Min(p => p.X) - item.X) / s);
                            maxDx = (float)((all.Max(p => p.X) - item.X) / s);
                            minDy = (float)((all.Min(p => p.Y) - item.Y) / s);
                            maxDy = (float)((all.Max(p => p.Y) - item.Y) / s);
                        }
                    }
                    minL = minDx - 16; maxR = maxDx + 16; minT = minDy - 16; maxB = maxDy + 16;
                    if (layout is not null) { bx = (minDx + maxDx) / 2 - bw / 2; by = maxDy + 18; minL = Math.Min(minL, bx - 8); maxR = Math.Max(maxR, bx + bw + 8); maxB = Math.Max(maxB, by + bh + 8); }
                    break;
                }
        }

        var winMinL = minL - GuideLayout.MarginDip;
        var winMinT = minT - GuideLayout.MarginDip;
        var wDip = (maxR - minL) + 2 * GuideLayout.MarginDip;
        var hDip = (maxB - minT) + 2 * GuideLayout.MarginDip;
        originXPx = (int)Math.Round(item.X + winMinL * s);
        originYPx = (int)Math.Round(item.Y + winMinT * s);

        Vector2 C(double lx, double ly) => new((float)(lx - winMinL), (float)(ly - winMinT));
        Vector2 SP(ScreenPoint p) => C((p.X - item.X) / s, (p.Y - item.Y) / s);

        using var target = new CanvasRenderTarget(device, wDip, hDip, dpi);
        using (var ds = target.CreateDrawingSession())
        {
            ds.Clear(Color.FromArgb(0, 0, 0, 0));

            if (kind is "ring" or "ellipse")
            {
                var center = C(0, 0);
                using var ringG = CanvasGeometry.CreateEllipse(device, center, rx, ry);
                ds.DrawGeometry(ringG, Color.FromArgb(60, 107, 143, 255), 11f);
                ds.DrawGeometry(ringG, Color.FromArgb(236, 255, 255, 255), 6.5f);
                ds.DrawGeometry(ringG, AccentBlue, 3.5f);
            }
            else if (kind == "pointer")
            {
                (float X, float Y)[] pts = [(0, 0), (0, 31), (8.5f, 24), (14, 38), (20.5f, 35), (15, 21), (26, 21)];
                using var pb = new CanvasPathBuilder(device);
                pb.BeginFigure(C(pts[0].X * 1.22f, pts[0].Y * 1.22f));
                foreach (var p in pts.Skip(1)) pb.AddLine(C(p.X * 1.22f, p.Y * 1.22f));
                pb.EndFigure(CanvasFigureLoop.Closed);
                using var arrow = CanvasGeometry.CreatePath(pb);
                using var style = new CanvasStrokeStyle { StartCap = CanvasCapStyle.Round, EndCap = CanvasCapStyle.Round, LineJoin = CanvasLineJoin.Round };
                ds.DrawGeometry(arrow, Color.FromArgb(45, 107, 143, 255), 10f, style);
                using var grad = new CanvasLinearGradientBrush(device, Color.FromArgb(255, 20, 37, 84), Color.FromArgb(255, 106, 132, 247)) { StartPoint = C(0, 0), EndPoint = C(28, 42) };
                ds.FillGeometry(arrow, grad);
                ds.DrawGeometry(arrow, Color.FromArgb(248, 244, 248, 255), 2.8f, style);
                ds.DrawGeometry(arrow, Color.FromArgb(110, 16, 30, 70), 0.9f, style);
            }
            else if (kind == "note")
            {
                var dot = C(0, 0);
                ds.FillCircle(dot, 7f, Color.FromArgb(230, 255, 255, 255));
                ds.FillCircle(dot, 4.8f, AccentBlue);
                var cardRect = new Windows.Foundation.Rect(C(18, 12).X, C(18, 12).Y, bw + 6, bh + 6);
                var edge = new Vector2((float)cardRect.X, (float)(cardRect.Y + Math.Min(cardRect.Height * 0.4, 30)));
                ds.DrawLine(dot, edge, Color.FromArgb(180, 107, 143, 255), 1.6f);
                ds.FillRoundedRectangle(new Windows.Foundation.Rect(cardRect.X + 2, cardRect.Y + 4, cardRect.Width, cardRect.Height), 14, 14, Color.FromArgb(28, 16, 30, 70));
                ds.FillRoundedRectangle(cardRect, 14, 14, Color.FromArgb(247, 248, 251, 255));
                ds.DrawRoundedRectangle(cardRect, 14, 14, Color.FromArgb(90, 107, 143, 255), 1.2f);
            }

            if (strokes.Count > 0 && kind is not ("ring" or "ellipse" or "pointer" or "note"))
            {
                using var style = new CanvasStrokeStyle { StartCap = CanvasCapStyle.Round, EndCap = CanvasCapStyle.Round, LineJoin = CanvasLineJoin.Round };
                foreach (var stroke in strokes)
                {
                    if (stroke.Length < 2) continue;
                    using var pb = new CanvasPathBuilder(device);
                    pb.BeginFigure(SP(stroke[0]));
                    foreach (var p in stroke.Skip(1)) pb.AddLine(SP(p));
                    pb.EndFigure(CanvasFigureLoop.Open);
                    using var g = CanvasGeometry.CreatePath(pb);
                    ds.DrawGeometry(g, Color.FromArgb(236, 255, 255, 255), 7f, style);
                    ds.DrawGeometry(g, AccentBlue, 3.5f, style);
                }
            }

            if (layout is not null && (kind != "note" || true))
            {
                var left = kind == "note" ? C(18, 12).X + 12 : C(bx, by).X;
                var top = kind == "note" ? C(18, 12).Y + 12 : C(bx, by).Y;
                if (kind != "note")
                {
                    var bubble = new Windows.Foundation.Rect(left - 11, top - 8, bw, bh);
                    ds.FillRoundedRectangle(bubble, 12, 12, Color.FromArgb(245, 250, 252, 255));
                    ds.DrawRoundedRectangle(bubble, 12, 12, Color.FromArgb(86, 107, 143, 255), 1.2f);
                }
                ds.DrawTextLayout(layout, left, top, Color.FromArgb(255, 16, 30, 61));
            }

            // Upper-left X close affordance (official Skydive behaviour: appears when hovering the annotation).
            if (overWindow || overClose)
            {
                var xr = new Windows.Foundation.Rect(GuideLayout.CloseX, GuideLayout.CloseY, GuideLayout.CloseSize, GuideLayout.CloseSize);
                ds.FillRoundedRectangle(xr, 11, 11, overClose ? Color.FromArgb(255, 234, 67, 53) : Color.FromArgb(244, 248, 251, 255));
                ds.DrawRoundedRectangle(xr, 11, 11, overClose ? Color.FromArgb(255, 255, 255, 255) : Color.FromArgb(124, 107, 143, 255), 1.2f);
                var ink = overClose ? Color.FromArgb(255, 255, 255, 255) : Color.FromArgb(255, 36, 52, 92);
                var cx = GuideLayout.CloseX + GuideLayout.CloseSize / 2f;
                var cy = GuideLayout.CloseY + GuideLayout.CloseSize / 2f;
                const float arm = 4.2f;
                ds.DrawLine(cx - arm, cy - arm, cx + arm, cy + arm, ink, 2f);
                ds.DrawLine(cx - arm, cy + arm, cx + arm, cy - arm, ink, 2f);
            }
        }
        Present(target.GetPixelBytes(), (int)target.SizeInPixels.Width, (int)target.SizeInPixels.Height);
    }
}
