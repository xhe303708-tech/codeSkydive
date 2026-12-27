using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using codeSkydive.Win.Shell;

namespace codeSkydive.CommandBar;

/// <summary>Keeps the user's original instruction visible at the top of the result card, above its answer.</summary>
public sealed partial class OutputCard
{
    readonly TextBlock promptText = new()
    {
        FontFamily = HudLightGlass.TextFont,
        FontSize = 11.5,
        FontWeight = Microsoft.UI.Text.FontWeights.Medium,
        Foreground = HudLightGlass.InkSub,
        LineHeight = 17,
        TextWrapping = TextWrapping.Wrap,
        TextTrimming = TextTrimming.CharacterEllipsis,
        MaxLines = 2,
        Margin = new Thickness(14, 10, 14, 0),
        Visibility = Visibility.Collapsed,
    };

    void InitPrompt(StackPanel bodyStack) => bodyStack.Children.Add(promptText);

    void UpdatePrompt(HudModel model)
    {
        var prompt = model.LastInstruction?.Trim();
        if (string.IsNullOrEmpty(prompt))
        {
            promptText.Text = "";
            promptText.Visibility = Visibility.Collapsed;
            return;
        }
        promptText.Text = Loc.Format("Output_Prompt", prompt);
        promptText.Visibility = Visibility.Visible;
    }
}
