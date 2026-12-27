#if CODESKYDIVE_HUD_SELF_TEST
using System;
using System.Collections.Generic;

namespace codeSkydive.CommandBar;

/// <summary>
/// Deterministic, non-UI regression checks for the HUD's pure logic (transcript hygiene, local voice-feedback
/// matching, run-watch probe policy and card idle timing). Compiled only when CODESKYDIVE_HUD_SELF_TEST is defined;
/// the standalone temp project in docs/research/hud-latency-fix-2026-12-26.md links this file plus the pure helpers.
/// </summary>
internal static class HudSelfTest
{
    public static int Run()
    {
        var pass = 0;
        var fail = 0;
        void Check(bool ok, string what) { if (ok) pass++; else { fail++; Console.WriteLine("FAIL: " + what); } }

        // HudTranscript: planning placeholder noise collapses; newest wording wins; bound holds.
        var t = new List<string>();
        HudTranscript.Note(t, "规划中…");
        HudTranscript.Note(t, "规划中");
        Check(t.Count == 1 && t[0] == "规划中", "planning ellipsis duplicate collapses to one row with newest wording");
        HudTranscript.Note(t, "浏览器已在后台打开。");
        HudTranscript.Note(t, "浏览器已在后台打开");
        Check(t.Count == 2 && t[1] == "浏览器已在后台打开", "final answer without trailing period does not duplicate streamed text");
        HudTranscript.Note(t, "   ");
        Check(t.Count == 2, "blank rows are ignored");
        HudTranscript.Note(t, "点击 开始按钮");
        HudTranscript.Note(t, "规划中");
        Check(t.Count == 4, "a non-consecutive repeat is kept as a new progress row");
        t = new List<string>();
        for (var i = 0; i < 100; i++) HudTranscript.Note(t, "row " + i);
        Check(t.Count == HudTranscript.MaxLines && t[0] == "row 20" && t[^1] == "row 99", "transcript is bounded to 80 newest rows");
        Check(HudTranscript.Same("Planning…", "planning."), "English planning placeholder variants match");
        Check(HudTranscript.Same("Done!", "done"), "case and trailing punctuation folded");
        Check(!HudTranscript.Same("", "…"), "empty rows never compare equal");
        Check(HudTranscript.Fold("  a   b  ") == "a b", "internal whitespace folded");

        // VoiceCommands parity with src/agent/voicecmd.js on a fixed corpus.
        var corpus = new (string Text, bool? Want)[]
        {
            ("别说话了", false), ("你别说了", false), ("你先别说话了", false), ("别说了", false), ("闭嘴", false),
            ("安靜點", false), ("关闭语音", false), ("关闭语音反馈", false), ("把语音反馈关了", false), ("语音关掉", false),
            ("不要播报了", false), ("please stop talking", false), ("Please stop talking.", false), ("stop talking please", false),
            ("mute the voice", false), ("shut up", false), ("quiet please", false), ("be quiet", false),
            ("打开语音反馈", true), ("打开语音播报", true), ("你可以说话了", true), ("打开语音反馈吧", true),
            ("turn on voice feedback", true), ("unmute", true), ("you can talk again", true), ("speak again", true),
            ("开启语音", null), ("说话吧", null), ("把语音打开", null), ("打开语音", null), ("打开浏览器", null),
            ("关闭浏览器", null), ("stop", null), ("好的", null), ("停一下", null),
            ("STOP TALKING", false), ("mute feedback", false), ("turn off spoken replies", false), ("别说话了！", false),
        };
        foreach (var (text, want) in corpus)
            Check(VoiceCommands.Feedback(text) == want, "voicecmd '" + text + "'");

        // RunWatchPolicy: active stays; missing run ends after 2 probes; silent service after 8; legacy never ends.
        int lost = 0, down = 0;
        for (var i = 0; i < 20; i++)
            Check(RunWatchPolicy.Next(true, true, "run-1", "run-1", ref lost, ref down) == RunWatchPolicy.Outcome.Keep, "active run stays on probe " + i);
        Check(lost == 0 && down == 0, "active run leaves counters at zero");
        lost = 0; down = 0;
        Check(RunWatchPolicy.Next(true, true, "run-2", "run-1", ref lost, ref down) == RunWatchPolicy.Outcome.Keep, "first missing probe keeps waiting");
        Check(RunWatchPolicy.Next(true, true, null, "run-1", ref lost, ref down) == RunWatchPolicy.Outcome.FinishLost, "second missing probe finishes the lost run");
        Check(lost == 0 && down == 0, "finish resets counters");
        lost = 0; down = 0;
        Check(RunWatchPolicy.Next(true, true, "run-2", "run-1", ref lost, ref down) == RunWatchPolicy.Outcome.Keep, "missing probe 1");
        Check(RunWatchPolicy.Next(true, true, "run-1", "run-1", ref lost, ref down) == RunWatchPolicy.Outcome.Keep, "run reappears");
        Check(RunWatchPolicy.Next(true, true, "run-2", "run-1", ref lost, ref down) == RunWatchPolicy.Outcome.Keep, "missing again counts from one");
        Check(RunWatchPolicy.Next(true, true, "run-2", "run-1", ref lost, ref down) == RunWatchPolicy.Outcome.FinishLost, "two consecutive missing probes finish");
        lost = 0; down = 0;
        for (var i = 0; i < 7; i++)
            Check(RunWatchPolicy.Next(false, false, null, "run-1", ref lost, ref down) == RunWatchPolicy.Outcome.Keep, "silent service probe " + (i + 1) + " keeps");
        Check(RunWatchPolicy.Next(false, false, null, "run-1", ref lost, ref down) == RunWatchPolicy.Outcome.FinishService, "eighth silent probe finishes");
        Check(lost == 0 && down == 0, "service finish resets counters");
        lost = 0; down = 0;
        for (var i = 0; i < 30; i++)
            Check(RunWatchPolicy.Next(true, false, null, "run-1", ref lost, ref down) == RunWatchPolicy.Outcome.Keep, "legacy health without agent field never ends run " + i);

        // OutputIdle: bounded card and open-transcript idle policy.
        Check(OutputIdle.Clamp(0) == 2 && OutputIdle.Clamp(20) == 20 && OutputIdle.Clamp(999) == 60, "message seconds clamped 2..60");
        Check(OutputIdle.OpenIdleSeconds(2) == 10 && OutputIdle.OpenIdleSeconds(20) == 20 && OutputIdle.OpenIdleSeconds(120) == 60, "expanded transcript idle collapse 10..60 s");

        Console.WriteLine($"HUD ux tests: {pass} passed, {fail} failed");
        return fail == 0 ? 0 : 1;
    }
}
#endif
