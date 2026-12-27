using System.Text;
using System.Text.RegularExpressions;

namespace codeSkydive.CommandBar;

/// <summary>
/// Local pattern match for the voice-feedback commands of <c>src/agent/voicecmd.js</c> ("别说话了", "打开语音反馈",
/// "stop talking", ...). Push-to-talk takes must not wait on any service/model round trip, so these toggle speech
/// immediately; every other take is submitted as heard.
/// </summary>
internal static class VoiceCommands
{
    static readonly Regex Punct = new(@"[\p{P}\p{S}]+", RegexOptions.Compiled | RegexOptions.CultureInvariant);
    static readonly Regex Spaces = new(@"\s+", RegexOptions.Compiled);
    static readonly Regex TailParticle = new(@"(?:吧|啊|呀|嘛|哈)$", RegexOptions.Compiled);

    static Regex R(string pattern) => new(pattern, RegexOptions.Compiled | RegexOptions.CultureInvariant);

    static readonly Regex[] Stop =
    [
        R(@"^(?:你?(?:先)?)?(?:别|不要|不用|甭|別|不要再|别再|別再)(?:再)?(?:说话|说了|讲了|讲话|播报|念了|出声|說話|說了|講了|講話|播報|唸了)(?:了)?$"),
        R(@"^(?:闭嘴|閉嘴|安静|安靜|安静点|安靜點|静音|靜音)$"),
        R(@"^(?:关闭|关掉|关了|停止|关|關閉|關掉|關了)(?:语音|語音)(?:反馈|播报|回复|提示|回覆|播報|回饋)?$"),
        R(@"^(?:把)?(?:语音|語音)(?:反馈|播报|回复|播報|回饋|回覆)?(?:关了|关掉|关闭|關了|關掉|關閉)$"),
        R(@"^(?:please )?(?:stop talking|be quiet|quiet|shut up|mute|mute (?:the )?(?:voice|feedback|speech)|(?:turn|switch) off (?:the )?(?:voice|spoken) (?:feedback|replies)|no more talking|don't talk|stop speaking)(?: please)?$"),
    ];

    static readonly Regex[] Start =
    [
        R(@"^(?:打开|开启|开|打開|開啟|開)(?:语音|語音)(?:反馈|播报|回复|提示|回饋|播報|回覆)$"),
        R(@"^(?:把)?(?:语音|語音)(?:反馈|播报|播報|回饋)(?:打开|开启|打開|開啟)$"),
        R(@"^(?:你?可以)?(?:说话|說話)了$"),
        R(@"^(?:please )?(?:(?:turn|switch) on (?:the )?(?:voice|spoken) (?:feedback|replies)|unmute|you can talk again|speak again)(?: please)?$"),
    ];

    static string Bare(string? text)
    {
        var s = (text ?? "").ToLowerInvariant().Normalize(NormalizationForm.FormKC);
        s = Spaces.Replace(Punct.Replace(s, " "), " ").Trim();
        return TailParticle.Replace(s, "").Trim();
    }

    /// <summary>false: turn spoken feedback off; true: on; null: not a voice-feedback command (submit it).</summary>
    public static bool? Feedback(string? text)
    {
        var latin = Bare(text);
        var cjk = Spaces.Replace(latin, "");
        foreach (var re in Stop) if (re.IsMatch(cjk) || re.IsMatch(latin)) return false;
        foreach (var re in Start) if (re.IsMatch(cjk) || re.IsMatch(latin)) return true;
        return null;
    }
}
