using System.Globalization;
using MarkingCalendar.Core.Events;

namespace MarkingCalendar.Core.Changes;

public static class ChangeBatchIdFactory
{
    public static string FromSnapshots(string? previousSnapshotId, string currentSnapshotId, ChangeHistory? history = null)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(currentSnapshotId);
        var pair = $"{previousSnapshotId ?? "initial"}|{currentSnapshotId}";
        if (previousSnapshotId is null || history is null) return EventId.FromCanonicalContent(pair);

        // Общая история может уже содержать ожидающий локального применения переход.
        var last = history.Batches.FirstOrDefault(batch =>
            batch.CurrentSnapshotId == previousSnapshotId || batch.PreviousSnapshotId == previousSnapshotId);
        if (last?.PreviousSnapshotId == previousSnapshotId && last.CurrentSnapshotId == currentSnapshotId) return last.Id;

        // Привязка к последнему приходу в исходную версию различает циклы даже после обрезки истории.
        return EventId.FromCanonicalContent(last?.CurrentSnapshotId == previousSnapshotId ? $"{pair}|{last.Id}" : pair);
    }

    public static string FromChanges(DateTimeOffset checkedAt, ChangeSet changes)
    {
        ArgumentNullException.ThrowIfNull(changes);
        var entries = changes.Added.Select(item => $"A:{item.Id}")
            .Concat(changes.Removed.Select(item => $"R:{item.Id}"))
            .Concat(changes.Moved.Select(item => $"M:{item.Previous.Id}>{item.Current.Id}"))
            .Concat(changes.Changed.Select(item => $"C:{item.Previous.Id}>{item.Current.Id}"))
            .Order(StringComparer.Ordinal);
        var timestamp = checkedAt.ToUniversalTime().ToString("O", CultureInfo.InvariantCulture);
        return EventId.FromCanonicalContent($"{timestamp}|{string.Join('|', entries)}");
    }
}
