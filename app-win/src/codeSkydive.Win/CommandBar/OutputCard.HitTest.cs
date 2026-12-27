using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;

namespace codeSkydive.CommandBar;

/// <summary>Pointer hit-test helpers for the result card's click-to-fold and transcript selection rules.</summary>
public sealed partial class OutputCard
{
    static bool StartsOnInteractive(DependencyObject? node)
    {
        while (node is not null)
        {
            if (node is Button) return true;
            node = VisualTreeHelper.GetParent(node);
        }
        return false;
    }

    static bool OverText(DependencyObject? node)
    {
        while (node is not null)
        {
            if (node is TextBlock) return true;
            node = VisualTreeHelper.GetParent(node);
        }
        return false;
    }
}
