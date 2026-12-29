namespace MarkingCalendar.Core.Changes;

public static class ChangeHistoryMerger
{
    private const int BatchLimit = 500;

    public static ChangeHistory Merge(ChangeHistory local, ChangeHistory shared)
    {
        ArgumentNullException.ThrowIfNull(local);
        ArgumentNullException.ThrowIfNull(shared);
        var timeline = shared.Batches.DistinctBy(batch => batch.Id, StringComparer.Ordinal)
            .OrderByDescending(batch => batch.CheckedAt).Reverse().ToArray();
        var positions = timeline.Select((batch, index) => (batch.Id, index))
            .ToDictionary(item => item.Id, item => item.index, StringComparer.Ordinal);
        var pendingIds = local.Batches.Select(batch => batch.Id).ToHashSet(StringComparer.Ordinal);
        var arrivals = new Dictionary<string, ChangeBatch>(StringComparer.Ordinal);
        var merged = new List<ChangeBatch>();
        var next = 0;
        foreach (var batch in local.Batches.OrderByDescending(item => item.CheckedAt).Reverse())
        {
            pendingIds.Remove(batch.Id);
            if (!positions.TryGetValue(batch.Id, out var match)) match = FindPublicArrival(batch);
            if (match < 0) merged.Add(batch);
            // Общие записи задают порядок двух журналов даже при совпадающем времени.
            while (next <= match) merged.Add(timeline[next++]);
            if (batch.CurrentSnapshotId is not null)
                arrivals[batch.CurrentSnapshotId] = match < 0 ? batch : timeline[match];
        }
        merged.AddRange(timeline.Skip(next));
        merged.Reverse();
        return new ChangeHistory(merged.OrderByDescending(batch => batch.CheckedAt).Take(BatchLimit).ToArray());

        int FindPublicArrival(ChangeBatch batch)
        {
            if (string.IsNullOrWhiteSpace(batch.PreviousSnapshotId) || string.IsNullOrWhiteSpace(batch.CurrentSnapshotId)) return -1;
            arrivals.TryGetValue(batch.PreviousSnapshotId, out var arrival);
            var start = arrival is not null && positions.TryGetValue(arrival.Id, out var index) ? index + 1 : 0;
            var reachable = new HashSet<string>(StringComparer.Ordinal) { batch.PreviousSnapshotId };
            for (var i = start; i < timeline.Length; i++)
            {
                var edge = timeline[i];
                // Не пересекаем следующий общий переход или последующий возврат в исходный снимок.
                if (pendingIds.Contains(edge.Id)) break;
                if (start == 0 && arrival is not null && edge.CheckedAt <= arrival.CheckedAt) continue;
                if (edge.CurrentSnapshotId == batch.PreviousSnapshotId && edge.CheckedAt > batch.CheckedAt) break;
                if (edge.PreviousSnapshotId is null || edge.CurrentSnapshotId is null || !reachable.Contains(edge.PreviousSnapshotId)) continue;
                if (edge.CurrentSnapshotId == batch.CurrentSnapshotId) return i;
                reachable.Add(edge.CurrentSnapshotId);
            }
            return -1;
        }
    }
}
