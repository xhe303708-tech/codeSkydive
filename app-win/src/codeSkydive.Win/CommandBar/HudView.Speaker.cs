using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Media;
using codeSkydive.Design.Controls;
using codeSkydive.Win.Shell;

namespace codeSkydive.CommandBar;

/// <summary>Mic button visuals and compact waveform bars for the listening state of <see cref="HudView"/>.</summary>
public sealed partial class HudView
{
    string? lastMicTip;
    bool? lastMicListening;
    static readonly SolidColorBrush MicListeningFill = new(Windows.UI.Color.FromArgb(40, 107, 143, 255));

    void RefreshMicVisuals()
    {
        var listening = model.IsListening;
        var active = listening || model.IsVoiceMode;
        if (lastMicListening != active)
        {
            lastMicListening = active;
            micDisc.Background = active ? MicListeningFill : HudLightGlass.Clear;
            micIcon.Foreground = active ? HudLightGlass.Accent : HudLightGlass.InkSub;
        }
        // The mic ends the voice session in voice mode; only a push-to-talk take uses "finish and send".
        var tip = HudStrings.T(model.IsVoiceMode ? "Bar_VoiceModeTip" : listening ? "Bar_MicFinishTip" : "Bar_MicTip");
        if (tip != lastMicTip)
        {
            lastMicTip = tip;
            HoverTip.Attach(micBtn, tip);
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(micBtn, tip);
        }
    }

    void UpdateWaveBars()
    {
        var levels = model.Levels;
        for (var i = 0; i < waveScales.Length; i++)
        {
            double level = levels.Count > 0 ? levels[i % levels.Count] : 0.1;
            // Accept 0..1 or 0..100 inputs, and keep a gentle idle ripple so bars look alive, not frozen.
            var norm = level > 1.5 ? level / 100.0 : level;
            var phase = 0.55 + 0.45 * Math.Sin((DateTime.UtcNow.Millisecond / 1000.0) * 6.0 + i * 1.3);
            var scale = Math.Clamp(0.2 + Math.Min(1.0, Math.Abs(norm)) * 0.8 + 0.25 * phase, 0.2, 1.0);
            waveScales[i].ScaleY = scale;
        }
    }
}
