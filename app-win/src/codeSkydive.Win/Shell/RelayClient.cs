using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;

namespace codeSkydive.Win.Shell;

/// <summary>One provider as GET /providers lists it (src/providers.js listProviders); never a key.</summary>
public sealed class RelayProvider
{
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("base_url")] public string? BaseUrl { get; set; }
    [JsonPropertyName("model")] public string? Model { get; set; }
    [JsonPropertyName("models")] public List<string>? Models { get; set; }
    [JsonPropertyName("stream")] public bool? Stream { get; set; }
    [JsonPropertyName("format")] public string? Format { get; set; }
    [JsonPropertyName("convention")] public string? Convention { get; set; }
    [JsonPropertyName("fallbacks")] public List<string>? Fallbacks { get; set; }
    /// <summary>Where the key comes from: saved, app, env, config, command or none.</summary>
    [JsonPropertyName("key")] public string Key { get; set; } = "none";
    [JsonPropertyName("in_use")] public List<string> InUse { get; set; } = [];

    public string Host => Uri.TryCreate(BaseUrl, UriKind.Absolute, out var u) ? u.Host : BaseUrl ?? "";
    public List<string> Catalog => Models is { Count: > 0 } ? Models : string.IsNullOrWhiteSpace(Model) ? [] : [Model!];
    public string Signature => $"{Name}|{BaseUrl}|{Model}|{Format}|{Convention}|{Key}|{Stream}|{string.Join(",", InUse)}|{string.Join(",", Catalog)}|{string.Join(",", Fallbacks ?? [])}";
}

public sealed class RelayList
{
    [JsonPropertyName("ok")] public bool? Ok { get; set; }
    [JsonPropertyName("vision")] public string? Vision { get; set; }
    [JsonPropertyName("planner")] public string? Planner { get; set; }
    [JsonPropertyName("vision_model")] public string? VisionModel { get; set; }
    [JsonPropertyName("planner_model")] public string? PlannerModel { get; set; }
    [JsonPropertyName("planner_note")] public string? PlannerNote { get; set; }
    [JsonPropertyName("providers")] public List<RelayProvider>? Providers { get; set; }
    [JsonPropertyName("error")] public string? Error { get; set; }
}

public sealed class RelayTest
{
    [JsonPropertyName("ok")] public bool? Ok { get; set; }
    [JsonPropertyName("format")] public string? Format { get; set; }
    [JsonPropertyName("status")] public int? Status { get; set; }
    [JsonPropertyName("ms")] public int? Ms { get; set; }
    [JsonPropertyName("error")] public string? Error { get; set; }
    [JsonPropertyName("hint")] public string? Hint { get; set; }
    [JsonPropertyName("models")] public List<string>? Models { get; set; }
    [JsonPropertyName("model_listed")] public bool? ModelListed { get; set; }
    [JsonPropertyName("auth")] public string? Auth { get; set; }
}

public sealed class RelayVisionTest
{
    [JsonPropertyName("ok")] public bool? Ok { get; set; }
    [JsonPropertyName("vision")] public bool? Vision { get; set; }
    [JsonPropertyName("format")] public string? Format { get; set; }
    [JsonPropertyName("model")] public string? Model { get; set; }
    [JsonPropertyName("ms")] public int? Ms { get; set; }
    [JsonPropertyName("distance")] public int? Distance { get; set; }
    [JsonPropertyName("point")] public List<int>? Point { get; set; }
    [JsonPropertyName("reply")] public string? Reply { get; set; }
    [JsonPropertyName("error")] public string? Error { get; set; }
    [JsonPropertyName("hint")] public string? Hint { get; set; }
}

public sealed class RelayModels
{
    [JsonPropertyName("ok")] public bool? Ok { get; set; }
    [JsonPropertyName("format")] public string? Format { get; set; }
    [JsonPropertyName("base_url")] public string? BaseUrl { get; set; }
    [JsonPropertyName("auth")] public string? Auth { get; set; }
    [JsonPropertyName("models")] public List<string>? Models { get; set; }
    [JsonPropertyName("models_total")] public int? ModelsTotal { get; set; }
    [JsonPropertyName("status")] public int? Status { get; set; }
    [JsonPropertyName("error")] public string? Error { get; set; }
    [JsonPropertyName("hint")] public string? Hint { get; set; }
}

public sealed class RelaySetResult
{
    [JsonPropertyName("ok")] public bool? Ok { get; set; }
    [JsonPropertyName("error")] public string? Error { get; set; }
    [JsonPropertyName("note")] public string? Note { get; set; }
    [JsonPropertyName("test")] public RelayTest? Test { get; set; }
    [JsonPropertyName("switched")] public string? Switched { get; set; }
}

/// <summary>
/// Settings &gt; Model &gt; Relays and custom APIs talks to the service's /providers routes (src/provider-ops.js), the same
/// code an agent reaches over MCP (execute_action providers.*), as the macOS RelayClient.swift. A key typed in the
/// relay dialog goes to the service once, in the request body to 127.0.0.1, and is never shown again.
/// </summary>
public static class RelayClient
{
    static readonly HttpClient Http = new(new SocketsHttpHandler { UseProxy = false }) { Timeout = TimeSpan.FromSeconds(60) };

    public static async Task<RelayList?> List(Uri baseUri)
    {
        try { return JsonSerializer.Deserialize<RelayList>(await Http.GetStringAsync(new Uri(baseUri, "/providers"))); }
        catch { return null; }
    }

    static async Task<T?> Post<T>(Uri baseUri, string op, JsonObject body) where T : class
    {
        try
        {
            using var content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json");
            using var resp = await Http.PostAsync(new Uri(baseUri, "/providers/" + op), content);
            if (!resp.IsSuccessStatusCode) return null;
            return JsonSerializer.Deserialize<T>(await resp.Content.ReadAsStringAsync());
        }
        catch { return null; }
    }

    public static Task<RelayTest?> Test(Uri b, JsonObject body) => Post<RelayTest>(b, "test", body);
    public static Task<RelayVisionTest?> VisionTest(Uri b, JsonObject body) => Post<RelayVisionTest>(b, "vision_test", body);
    public static Task<RelayModels?> Models(Uri b, JsonObject body) => Post<RelayModels>(b, "models", body);
    public static Task<RelaySetResult?> Set(Uri b, JsonObject body) => Post<RelaySetResult>(b, "set", body);

    public static Task<RelayList?> Use(Uri b, string name, string forUse = "both") =>
        Post<RelayList>(b, "use", new JsonObject { ["name"] = name, ["for"] = forUse });

    public static Task<RelayList?> Remove(Uri b, string name) => Post<RelayList>(b, "remove", new JsonObject { ["name"] = name });

    /// <summary>The prompt behind "Let an agent set it up": placeholders, never a key, and this service's MCP address.</summary>
    public static string AgentPrompt(int port) => Loc.Format("Relay_AgentPrompt", port);
}
