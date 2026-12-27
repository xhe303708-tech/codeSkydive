namespace codeSkydive.CommandBar;

/// <summary>
/// One persistent on-screen guidance item (src/agent/annotations.js): a pointer arrow at (X, Y), a note
/// card near (X, Y), a ring/ellipse centred on (X, Y) or freehand/shape polylines. Stays on screen until
/// removed (its X, voice "clear it", clear_annotations tool or HTTP clear). Never fades on its own.
/// </summary>
public sealed record GuideItem(
    string Id, string Kind, double X, double Y, double Size,
    string Label, string Text, IReadOnlyList<ScreenPoint[]> Strokes)
{
    /// <summary>Deep content equality so periodic server snapshot syncs never re-render identical items.</summary>
    public bool SameContent(GuideItem other)
    {
        if (Kind != other.Kind || Label != other.Label || Text != other.Text) return false;
        if (Math.Abs(X - other.X) > 0.25 || Math.Abs(Y - other.Y) > 0.25 || Math.Abs(Size - other.Size) > 0.25) return false;
        if (Strokes.Count != other.Strokes.Count) return false;
        for (var i = 0; i < Strokes.Count; i++)
        {
            var a = Strokes[i];
            var b = other.Strokes[i];
            if (a.Length != b.Length) return false;
            for (var j = 0; j < a.Length; j++)
                if (Math.Abs(a[j].X - b[j].X) > 0.25 || Math.Abs(a[j].Y - b[j].Y) > 0.25) return false;
        }
        return true;
    }
}

/// <summary>
/// Pure layout/hit-test geometry shared by rendering and hover hit-testing. Every annotation reserves a
/// 30 DIP margin around its drawing so the top-left X pill (6, 6, 22x22 DIP) never covers the annotation.
/// </summary>
public static class GuideLayout
{
    public const float MarginDip = 30f;
    public const float CloseX = 6f, CloseY = 6f, CloseSize = 22f;

    public static bool IsInCloseRect(double canvasDipX, double canvasDipY) =>
        canvasDipX >= CloseX - 2 && canvasDipX <= CloseX + CloseSize + 2 &&
        canvasDipY >= CloseY - 2 && canvasDipY <= CloseY + CloseSize + 2;

    public static bool IsInsideBounds(double canvasDipX, double canvasDipY, double widthDip, double heightDip) =>
        canvasDipX >= -4 && canvasDipY >= -4 && canvasDipX <= widthDip + 4 && canvasDipY <= heightDip + 4;
}
