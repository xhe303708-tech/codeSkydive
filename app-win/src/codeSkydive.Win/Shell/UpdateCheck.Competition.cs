using System.Reflection;
using System.Text.Json.Nodes;

namespace codeSkydive.Win.Shell;

/// <summary>
/// Competition test builds are distributed directly instead of through the release feed. Their
/// user-facing version is the label below; the assembly semver stays numeric for build/protocol use.
/// "Check for Updates" reports the version immediately, so an offline machine never sees a network error.
/// </summary>
public sealed partial class UpdateCheck
{
    public static readonly bool CompetitionBuild = true;
    public const string CompetitionVersion = "比赛测试版本 0.01";

    public static string Current => CompetitionBuild ? CompetitionVersion : NumericVersion;

    /// <summary>Semver for User-Agent headers, package metadata and feed comparisons; never localized.</summary>
    public static string NumericVersion
    {
        get
        {
            var asm = Assembly.GetEntryAssembly() ?? typeof(UpdateCheck).Assembly;
            return asm.GetName().Version?.ToString(3) ?? "0";
        }
    }

    void WriteCompetitionResult(string? resultPath)
    {
        if (resultPath is null) return;
        var result = new JsonObject
        {
            ["answered"] = true,
            ["available"] = null,
            ["current"] = Current,
            ["menu"] = MenuTitle,
            ["page"] = null,
        };
        try { File.WriteAllText(resultPath, result.ToJsonString()); } catch { }
    }

    static void ShowCompetitionVersion() =>
        _ = Task.Run(() => MessageBox(0, Current, Loc.T("Update_CompetitionTitle"), MbOk | MbIconInformation | MbSetForeground | MbTopmost));
}
