using System.Globalization;
using System.Text.Json;

namespace codeSkydive.CommandBar;

/// <summary>Step-only decoding, including the target window used by the CUA feedback overlay.</summary>
public sealed partial class AgentClient
{
    static AgentEvent.Step DecodeStep(JsonElement root, string? run)
    {
        var agent = GetString(root, "agent") ?? GetString(root, "client");
        var agentId = GetString(root, "agent_id") ?? agent ?? run;
        var action = GetString(root, "action") ?? GetString(root, "tool");
        var label = GetString(root, "label") ?? GetString(root, "description");
        return new AgentEvent.Step(
            run, agentId, agent, GetString(root, "app"), action, label, ParsePoint(root),
            root.TryGetProperty("approach", out var ap) && ap.ValueKind == JsonValueKind.True,
            ParseWindow(root), ParseWindowFrame(root), ParseTo(root), ParseInt(root, "count"), ParseInt(root, "hold_ms"),
            GetString(root, "cursor_id"));
    }

    static ScreenPoint? ParsePoint(JsonElement o)
    {
        if (o.TryGetProperty("point", out var p) && p.ValueKind == JsonValueKind.Array && p.GetArrayLength() == 2)
            if (p[0].TryGetDouble(out var px) && p[1].TryGetDouble(out var py)) return new(px, py);
        if (o.TryGetProperty("x", out var x) && o.TryGetProperty("y", out var y) && x.TryGetDouble(out var vx) && y.TryGetDouble(out var vy))
            return new(vx, vy);
        if (o.TryGetProperty("target", out var target) && target.ValueKind == JsonValueKind.Object)
            return ParsePoint(target);
        if (ParseWindowFrame(o) is { } frame)
            return new(frame.X + frame.Width / 2, frame.Y + frame.Height / 2);
        return null;
    }

    static long? ParseWindow(JsonElement o)
    {
        if (!o.TryGetProperty("window", out var window)) return null;
        if (window.ValueKind == JsonValueKind.Number && window.TryGetInt64(out var numeric)) return numeric;
        if (window.ValueKind == JsonValueKind.String
            && long.TryParse(window.GetString(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var text)) return text;
        return null;
    }

    static ScreenRect? ParseWindowFrame(JsonElement o)
    {
        if (!o.TryGetProperty("window_frame", out var frame) || frame.ValueKind != JsonValueKind.Object) return null;
        if (!frame.TryGetProperty("x", out var x) || !frame.TryGetProperty("y", out var y)
            || !frame.TryGetProperty("width", out var width) || !frame.TryGetProperty("height", out var height)) return null;
        if (!x.TryGetDouble(out var vx) || !y.TryGetDouble(out var vy)
            || !width.TryGetDouble(out var vw) || !height.TryGetDouble(out var vh)) return null;
        if (!double.IsFinite(vx) || !double.IsFinite(vy) || !double.IsFinite(vw) || !double.IsFinite(vh)) return null;
        if (vw <= 0 || vh <= 0) return null;
        return new(vx, vy, vw, vh);
    }

    static ScreenPoint? ParseTo(JsonElement o)
    {
        if (!o.TryGetProperty("to", out var to) || to.ValueKind != JsonValueKind.Array || to.GetArrayLength() != 2) return null;
        if (!to[0].TryGetDouble(out var x) || !to[1].TryGetDouble(out var y)) return null;
        return double.IsFinite(x) && double.IsFinite(y) ? new(x, y) : null;
    }

    static int? ParseInt(JsonElement o, string name) =>
        o.TryGetProperty(name, out var value) && value.TryGetInt32(out var number) ? number : null;
}
