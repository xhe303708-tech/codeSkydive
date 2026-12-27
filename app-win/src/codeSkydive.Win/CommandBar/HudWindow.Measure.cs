using Windows.Foundation;

namespace codeSkydive.CommandBar;

/// <summary>
/// Cached desired size of <see cref="HudView"/> in unscaled DIPs. Measuring the whole bar is only needed when its
/// content changed; every badge/output frame query between changes reuses the cached size instead of laying out the
/// full command bar again.
/// </summary>
public sealed partial class HudWindow
{
    int measuredDipW, measuredDipH;
    bool measureValid;

    void InvalidateMeasureCache() => measureValid = false;

    (int W, int H) MeasuredDipSize()
    {
        if (!measureValid)
        {
            // Measure the view directly (in its own unscaled DIPs): window hugs content exactly, no dead bands.
            view.Measure(new Size(680, 880));
            measuredDipW = Math.Max(280, (int)Math.Ceiling(view.DesiredSize.Width));
            measuredDipH = Math.Max(44, (int)Math.Ceiling(view.DesiredSize.Height));
            measureValid = true;
        }
        return (measuredDipW, measuredDipH);
    }
}
