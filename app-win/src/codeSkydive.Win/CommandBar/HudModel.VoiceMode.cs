using Microsoft.UI.Dispatching;
using codeSkydive.Win.Shell;

namespace codeSkydive.CommandBar;

/// <summary>
/// Sticky voice mode. <see cref="IsListening"/> says the microphone is open for the current take; voice mode says the
/// conversation continues after that take, through the task and its spoken reply. ChatGPT's voice mode is a persistent
/// session, so after the reply playback ends the microphone opens again without the user pressing the mic each time.
/// </summary>
public sealed partial class HudModel
{
    DispatcherQueueTimer? voiceResumeTimer;
    bool voiceResumeHooked;

    /// <summary>Voice mode is on, even while the mic is briefly closed for a task, its intent check or its reply.</summary>
    public bool IsVoiceMode => voiceContinuous;

    /// <summary>Stops voice mode (the mic button, hiding the bar, a push-to-talk hold taking over).</summary>
    public void ExitVoiceMode()
    {
        if (!voiceContinuous && !IsListening) return;
        ClearVoiceMode();
        var listening = IsListening;
        IsListening = false;
        if (listening) { try { voice.Stop(); } catch { } }
        pointMarks.End();
        SpeechOutput.Shared.Stop();
        StopReplySpeech();
        Text = "";
        Notify();
    }

    /// <summary>Clears the session flags without stopping audio or the current microphone take.</summary>
    void ClearVoiceMode()
    {
        voiceContinuous = false;
        voiceChecksIntent = false;
        voiceResumeTimer?.Stop();
    }

    /// <summary>Runs that end after voice mode began arm the next listening turn; TTS starts before this handler.</summary>
    void WatchVoiceRunEnded()
    {
        if (voiceResumeHooked) return;
        voiceResumeHooked = true;
        RunEnded += _ => ArmVoiceResume();
    }

    /// <summary>Waits for the task and its reply speech, then opens the mic for the next turn.</summary>
    void ArmVoiceResume()
    {
        if (!voiceContinuous) return;
        if (voiceResumeTimer is null)
        {
            voiceResumeTimer = dispatcher.CreateTimer();
            voiceResumeTimer.Interval = TimeSpan.FromMilliseconds(80);
            voiceResumeTimer.Tick += (_, _) => TryResumeVoice();
        }
        voiceResumeTimer.Start();
    }

    void TryResumeVoice()
    {
        if (!voiceContinuous) { voiceResumeTimer?.Stop(); return; }
        // Voice mode keeps the microphone open through the task and its reply: AEC keeps the reply out and a real
        // interruption stops it. Only a queued task (the service is not ready yet) waits before listening resumes.
        if (Phase == HudPhase.Queued) { voiceResumeTimer?.Stop(); return; }
        if (IsListening) { voiceResumeTimer?.Stop(); return; }
        if (deliveringTake) return;
        if (!deliveryChain.IsCompleted) return; // a previous take is still being checked or sent
        voiceResumeTimer?.Stop();
        Listen();
    }

    /// <summary>After a voice submission, say what was heard and that the microphone is still listening.</summary>
    void VoiceListeningSent(string sent) => VoiceListeningStatus("Voice_Sent", sent);

    void VoiceListeningStatus(string statusKey, string text)
    {
        if (!voiceContinuous || !IsListening) return;
        ListeningStatus = Loc.T("Voice_Listening") + " · " + Loc.Format(statusKey, text);
        Notify();
    }
}
