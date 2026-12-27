namespace codeSkydive.CommandBar;

/// <summary>The user input that produced the current result card, kept separately from the editable command-bar text.</summary>
public sealed partial class HudModel
{
    public string? LastInstruction { get; private set; }
}
