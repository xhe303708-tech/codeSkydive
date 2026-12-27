using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media.Animation;
using codeSkydive.Design.Controls;
using codeSkydive.Win.Shell;
using Windows.UI;

namespace codeSkydive.CommandBar;

/// <summary>
/// Low-cost state refresh for the light command bar. Only updates TextBlock.Text and Visibility when values
/// actually change; task rows update text in place and are only rebuilt when the set of task IDs changes.
/// </summary>
public sealed partial class HudView
{
    bool? lastListening;
    string? lastPlaceholder;
    string? lastActionMode;
    bool? lastHealthOk;
    string? lastTaskIds;
    DispatcherTimer? taskTimer;
    bool refreshQueued, waveQueued, tasksDirty = true;
    HealthStatus? lastMenuHealth;
    string? lastMenuPermission;
    bool? lastMenuListening;

    sealed record TaskRowView(Border Pill, TextBlock Text, TextBlock Time);

    readonly List<TaskRowView> taskViews = [];

    /// <summary>Latest-wins refresh: any number of model notifications while one refresh is pending coalesce into it.</summary>
    void ScheduleRefresh()
    {
        if (refreshQueued) return;
        refreshQueued = true;
        DispatcherQueue.TryEnqueue(() => { refreshQueued = false; Refresh(); });
    }

    /// <summary>Coalesces the per-chunk mic levels callbacks into one waveform update per dispatcher turn.</summary>
    void ScheduleWaveBars()
    {
        if (waveQueued) return;
        waveQueued = true;
        DispatcherQueue.TryEnqueue(() => { waveQueued = false; if (model.IsListening) UpdateWaveBars(); });
    }

    public void Refresh()
    {
        var listening = model.IsListening;
        if (lastListening != listening)
        {
            lastListening = listening;
            inputSlot.Visibility = listening ? Visibility.Collapsed : Visibility.Visible;
            listenSlot.Visibility = listening ? Visibility.Visible : Visibility.Collapsed;
            if (listening) UpdateWaveBars();
        }

        if (!updatingText && inputBox.Text != model.Text)
        {
            var selStart = Math.Min(inputBox.SelectionStart, model.Text.Length);
            var selLen = Math.Min(inputBox.SelectionLength, model.Text.Length - selStart);
            updatingText = true;
            inputBox.Text = model.Text;
            inputBox.SelectionStart = selStart;
            inputBox.SelectionLength = selLen;
            updatingText = false;
        }

        var ph = model.Mode == HudMode.Steer || model.Phase == HudPhase.Running ? Loc.T("Bar_PlaceholderSteer") : HudStrings.T("Bar_IdlePlaceholder");
        if (ph != lastPlaceholder)
        {
            lastPlaceholder = ph;
            inputBox.PlaceholderText = ph;
        }

        if (listening)
        {
            var take = !string.IsNullOrWhiteSpace(model.Text)
                ? model.IsVoiceMode && model.Phase == HudPhase.Running
                    ? Loc.T("Voice_Working") + " · " + model.Text
                    : model.Text
                : model.IsVoiceMode && model.Phase == HudPhase.Running
                    ? (string.IsNullOrWhiteSpace(model.Activity) ? Loc.T("Voice_Working") : Loc.Format("Voice_WorkingOn", model.Activity))
                    : (string.IsNullOrWhiteSpace(model.ListeningStatus) ? HudStrings.T("Bar_Listening") : model.ListeningStatus);
            if (listenText.Text != take) listenText.Text = take;
        }

        RefreshMicVisuals();
        RefreshActionButton();
        if (!ReferenceEquals(lastMenuHealth, model.Health) || lastMenuPermission != model.PermissionMode || lastMenuListening != listening)
        {
            lastMenuHealth = model.Health;
            lastMenuPermission = model.PermissionMode;
            lastMenuListening = listening;
            quickMenu.UpdateSummaries();
        }

        var ok = model.Health?.Ok;
        if (lastHealthOk != ok)
        {
            lastHealthOk = ok;
            healthDot.Fill = new Microsoft.UI.Xaml.Media.SolidColorBrush(ok == true
                ? Windows.UI.Color.FromArgb(255, 0x22, 0xC5, 0x5E)
                : ok == false ? Windows.UI.Color.FromArgb(255, 0xF5, 0x9E, 0x0B)
                : Windows.UI.Color.FromArgb(255, 0xA0, 0xAE, 0xC0));
        }

        if (tasksDirty) RefreshTasks();
    }

    void RefreshActionButton()
    {
        var state = model.IsBusy ? "stop" : !string.IsNullOrWhiteSpace(model.Text) ? "send" : "none";
        if (state == lastActionMode) return;
        lastActionMode = state;

        var visible = state != "none";
        var isStop = state == "stop";
        stopSquare.Visibility = isStop ? Visibility.Visible : Visibility.Collapsed;
        sendIcon.Visibility = isStop ? Visibility.Collapsed : Visibility.Visible;
        actionDisc.Background = isStop
            ? new Microsoft.UI.Xaml.Media.SolidColorBrush(Windows.UI.Color.FromArgb(255, 0x1B, 0x25, 0x38))
            : HudLightGlass.Accent;
        actionBtn.Opacity = visible ? 1 : 0;
        actionBtn.IsHitTestVisible = visible;
        actionBtn.IsEnabled = visible;
        var tip = HudStrings.T(isStop ? "Bar_StopTip" : "Bar_SendTip");
        HoverTip.Attach(actionBtn, tip);
    }

    void OnActionClick()
    {
        if (model.Phase == HudPhase.Running) { model.Stop(); return; }
        if (model.IsListening) { model.ToggleListening(); return; } // finish dictation and send what was heard
        model.Submit();
    }

    void RefreshTasks()
    {
        tasksDirty = false;
        var items = board.Items.Take(TaskBoard.MaxRows).ToList();
        var idsKey = string.Join("|", items.Select(i => i.Id));
        taskList.Visibility = items.Count > 0 ? Visibility.Visible : Visibility.Collapsed;

        if (idsKey != lastTaskIds)
        {
            lastTaskIds = idsKey;
            taskList.Children.Clear();
            taskViews.Clear();
            foreach (var item in items)
            {
                var pill = new Border { CornerRadius = new CornerRadius(16), MinHeight = 32, MaxWidth = 420, HorizontalAlignment = HorizontalAlignment.Center };
                HudLightGlass.DressCapsule(pill, 16);
                var grid = new Grid { ColumnSpacing = 8, Padding = new Thickness(12, 0, 12, 0), MinHeight = 32 };
                grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                var text = HudLightGlass.Text("", 12, HudLightGlass.Ink, Microsoft.UI.Text.FontWeights.Medium);
                text.TextTrimming = TextTrimming.CharacterEllipsis;
                text.MaxLines = 1;
                text.HorizontalAlignment = HorizontalAlignment.Stretch;
                var time = HudLightGlass.Text("", 11, HudLightGlass.InkSub);
                time.Margin = new Thickness(8, 0, 0, 0);
                Grid.SetColumn(text, 0); Grid.SetColumn(time, 1);
                grid.Children.Add(text); grid.Children.Add(time);
                pill.Child = grid;
                Grid.SetColumn(text, 0);
                taskList.Children.Add(pill);
                taskViews.Add(new TaskRowView(pill, text, time));
            }
            onLayoutChanged();
        }

        var now = DateTime.UtcNow;
        for (var i = 0; i < items.Count && i < taskViews.Count; i++)
        {
            var item = items[i];
            var line = $"{item.Agent} · {item.Line}";
            if (taskViews[i].Text.Text != line) taskViews[i].Text.Text = line;
            var secs = Math.Max(0, (int)(now - item.Updated).TotalSeconds);
            var ago = item.Ended ? "✓" : $"{secs}s";
            if (taskViews[i].Time.Text != ago) taskViews[i].Time.Text = ago;
        }

        EnsureTaskTimer(items.Count > 0);
    }

    void EnsureTaskTimer(bool needed)
    {
        if (needed && taskTimer is null)
        {
            taskTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1) };
            taskTimer.Tick += (_, _) => { if (taskList.Visibility == Visibility.Visible) RefreshTasks(); };
            taskTimer.Start();
        }
        else if (!needed && taskTimer is not null)
        {
            taskTimer.Stop();
            taskTimer = null;
        }
    }
}
