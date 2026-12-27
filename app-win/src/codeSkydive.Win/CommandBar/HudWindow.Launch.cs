using codeSkydive.Win.Shell;

namespace codeSkydive.CommandBar;

public sealed partial class HudWindow
{
    /// <summary>
    /// A shortcut/protocol launch is a person asking to see the bar. Show it without activating it so a
    /// deactivation from the closing launch curtain cannot fold it straight back into the tray. If the user
    /// chose to listen on open, start the same voice session the focused summon would start.
    /// </summary>
    public void ShowLaunch()
    {
        Show(takeKey: false, anchor: null, listenOnOpen: false, explicitUser: true);
        if (AppPrefs.Shared.ListenOnOpen && !Model.IsListening && !Model.IsVoiceMode) Model.ToggleListening();
    }
}
