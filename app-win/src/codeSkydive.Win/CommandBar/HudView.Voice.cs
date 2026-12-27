using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Media.Animation;
using codeSkydive.Design.Motion;

namespace codeSkydive.CommandBar;

/// <summary>
/// Quick settings card open/close transitions. The animations are GPU-only (opacity, a small translate and scale);
/// the card lays out at its natural height and the HWND is resized once through onLayoutChanged. The old dependent
/// Grid.Height animation plus a per-LayoutUpdated clip geometry relaid out the entire bar every frame and made the
/// popup expansion stutter.
/// </summary>
public sealed partial class HudView
{
    bool quickOpen;
    string? quickSection;
    int quickAnimGen;
    Storyboard? quickStoryboard;

    public bool IsQuickOpen => quickOpen;
    public bool IsMorphingCard { get; private set; }

    public void SetQuickOpen(bool open, string? section = null)
    {
        quickCard.VerticalAlignment = VerticalAlignment.Top;
        StopQuickStoryboard();
        if (open)
        {
            var wasOpen = quickOpen;
            var sectionChanged = wasOpen && quickSection != section;
            if (model.Phase is HudPhase.Failed or HudPhase.Finished or HudPhase.Queued) model.DismissOutput();
            quickOpen = true;
            quickSection = section;
            model.PermissionMenuOpen = true;
            quickChevron.Glyph = "\uE70E";
            quickDisc.Background = HudLightGlass.HoverFill;
            quickCardSlot.Visibility = Visibility.Visible;
            if (wasOpen)
            {
                if (sectionChanged) AnimateSectionMorph();
                return;
            }
            quickMenu.SetSection(quickSection);
            ResetCardVisuals();
            onLayoutChanged(); // one HWND resize to the natural card height; layout is not animated
            if (SkydiveMotion.Enabled)
            {
                quickCard.Opacity = 0;
                quickTranslate.Y = -6;
                quickScale.ScaleX = quickScale.ScaleY = 0.98;
                PlayQuickTransition(opening: true);
            }
            return;
        }

        quickOpen = false;
        quickSection = null;
        model.PermissionMenuOpen = false;
        quickChevron.Glyph = "\uE70D";
        quickDisc.Background = HudLightGlass.Clear;
        if (!SkydiveMotion.Enabled)
        {
            CollapseQuickCard();
            return;
        }
        PlayQuickTransition(opening: false);
    }

    public void ToggleQuickSection(string? section)
    {
        if (!quickOpen) { SetQuickOpen(true, section); return; }
        quickCard.VerticalAlignment = VerticalAlignment.Top;
        StopQuickStoryboard();
        quickSection = quickSection == section ? null : section;
        AnimateSectionMorph();
    }

    public void SetAgentMenuOpen(bool open) => SetQuickOpen(open, open ? "model" : null);
    public void SetVoiceMenuOpen(bool open) => SetQuickOpen(open, open ? "voice" : null);

    void AnimateSectionMorph()
    {
        quickMenu.SetSection(quickSection);
        onLayoutChanged(); // snap the HWND to the new section height once, then fade the content in
        if (!SkydiveMotion.Enabled) return;
        quickMenu.Root.Opacity = 0.35;
        var sb = new Storyboard();
        HudMorphCurve.Add(sb, quickMenu.Root, "Opacity", 1, new Duration(TimeSpan.FromSeconds(0.18)),
            new QuarticEase { EasingMode = EasingMode.EaseOut });
        sb.Begin();
    }

    /// <summary>Opacity/translate/scale only: independent animations, no layout pass, no clip geometry per frame.</summary>
    void PlayQuickTransition(bool opening)
    {
        var gen = quickAnimGen;
        var dur = new Duration(TimeSpan.FromSeconds(opening ? 0.24 : 0.16));
        var ease = new QuarticEase { EasingMode = opening ? EasingMode.EaseOut : EasingMode.EaseIn };
        var sb = new Storyboard();
        HudMorphCurve.Add(sb, quickCard, "Opacity", opening ? 1 : 0, dur, ease);
        HudMorphCurve.Add(sb, quickTranslate, "Y", opening ? 0 : -4, dur, ease);
        HudMorphCurve.Add(sb, quickScale, "ScaleX", opening ? 1 : 0.98, dur, ease);
        HudMorphCurve.Add(sb, quickScale, "ScaleY", opening ? 1 : 0.98, dur, ease);
        var finished = false;
        DispatcherQueueTimer? guard = null;
        void Done()
        {
            if (finished || gen != quickAnimGen || quickOpen != opening) return;
            finished = true;
            guard?.Stop();
            if (opening) ResetCardVisuals();
            else CollapseQuickCard();
        }
        sb.Completed += (_, _) => Done();
        // Storyboard.Completed is dropped when XAML rendering pauses; the message-pump guard finishes the transition.
        guard = DispatcherQueue.CreateTimer();
        guard.Interval = TimeSpan.FromMilliseconds(450);
        guard.IsRepeating = false;
        guard.Tick += (_, _) => Done();
        guard.Start();
        quickStoryboard = sb;
        sb.Begin();
    }

    /// <summary>Synchronously collapses the quick card and resets all morph state on Hide/Show.</summary>
    public void ResetQuickCard()
    {
        StopQuickStoryboard();
        CollapseQuickCard();
    }

    void CollapseQuickCard()
    {
        quickOpen = false;
        quickSection = null;
        model.PermissionMenuOpen = false;
        quickChevron.Glyph = "\uE70D";
        quickDisc.Background = HudLightGlass.Clear;
        quickMenu.SetSection(null);
        quickCardSlot.Visibility = Visibility.Collapsed;
        ResetCardVisuals();
        onLayoutChanged();
    }

    void ResetCardVisuals()
    {
        IsMorphingCard = false;
        quickCard.Clip = null;
        quickCardSlot.Clip = null;
        quickCardSlot.Height = double.NaN;
        quickCard.Opacity = 1;
        quickTranslate.Y = 0;
        quickScale.ScaleX = quickScale.ScaleY = 1;
        quickMenu.Root.Opacity = 1;
    }

    void StopQuickStoryboard()
    {
        quickAnimGen++;
        if (quickStoryboard != null) { quickStoryboard.Stop(); quickStoryboard = null; }
        ResetCardVisuals();
    }
}
