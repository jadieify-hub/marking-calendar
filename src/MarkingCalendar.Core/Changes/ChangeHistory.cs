using MarkingCalendar.Core.Events;

namespace MarkingCalendar.Core.Changes;

public static class ChangeBatchSources
{
    public const string Local = "local";
    public const string Public = "public";
}

public sealed record ChangeBatch(
    string Id,
    DateTimeOffset CheckedAt,
    ChangeSet Changes,
    string? PreviousSnapshotId = null,
    string? CurrentSnapshotId = null,
    string Source = ChangeBatchSources.Local)
{
    public bool HasValidStructure() =>
        !string.IsNullOrWhiteSpace(Id) && !string.IsNullOrWhiteSpace(Source) && CheckedAt != default && Changes is not null
        && Changes.Added.All(ValidEvent) && Changes.Removed.All(ValidEvent)
        && Changes.Moved.All(change => ValidChange(change, ChangeKind.Moved))
        && Changes.Changed.All(change => ValidChange(change, ChangeKind.Changed))
        && Changes.GroupsAdded.Concat(Changes.GroupsRemoved).All(group => !string.IsNullOrWhiteSpace(group?.Name))
        && Changes.GroupsRenamed.All(rename => !string.IsNullOrWhiteSpace(rename?.From) && !string.IsNullOrWhiteSpace(rename.To));

    private static bool ValidChange(EventChange? change, ChangeKind kind) =>
        change?.Kind == kind && ValidEvent(change.Previous) && ValidEvent(change.Current);

    private static bool ValidEvent(CalendarEvent? item) =>
        item is not null && !string.IsNullOrWhiteSpace(item.Id) && !string.IsNullOrWhiteSpace(item.Group)
        && !string.IsNullOrWhiteSpace(item.Type) && !string.IsNullOrWhiteSpace(item.Stage)
        && item.Url is not { IsAbsoluteUri: false };
}

public sealed record ChangeHistory(IReadOnlyList<ChangeBatch> Batches)
{
    public static ChangeHistory Empty { get; } = new([]);

    public bool HasValidStructure() => Batches is not null && Batches.All(batch => batch?.HasValidStructure() == true);
}
