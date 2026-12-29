using MarkingCalendar.Core.Changes;

namespace MarkingCalendar.Core.Tests.Changes;

public sealed class ChangeHistoryMergerTests
{
    [Fact]
    public void Merge_RemovesLocalEdgeCoveredByPublicChain()
    {
        var local = History(Batch("local", 10, "a", "c", ChangeBatchSources.Local));
        var shared = History(
            Batch("public-2", 9, "b", "c", ChangeBatchSources.Public),
            Batch("public-1", 8, "a", "b", ChangeBatchSources.Public));

        var result = ChangeHistoryMerger.Merge(local, shared);

        Assert.Equal(["public-2", "public-1"], result.Batches.Select(batch => batch.Id));
    }

    [Fact]
    public void Merge_UsesPublicArrivalAfterLocalCheckSkippedAnIntermediateVersion()
    {
        var local = History(
            Batch("local-cd", 11, "c", "d", ChangeBatchSources.Local),
            Batch("local-ac", 10, "a", "c", ChangeBatchSources.Local));
        var shared = History(
            Batch("public-cd", 9, "c", "d", ChangeBatchSources.Public),
            Batch("public-bc", 8, "b", "c", ChangeBatchSources.Public),
            Batch("public-ab", 7, "a", "b", ChangeBatchSources.Public));

        var merged = ChangeHistoryMerger.Merge(local, shared);

        Assert.Equal(shared.Batches, merged.Batches);
        Assert.Equal(shared.Batches, ChangeHistoryMerger.Merge(merged, shared).Batches);
    }

    [Fact]
    public void Merge_OnlyCoversTheSameOccurrenceOfARepeatedTransition()
    {
        var first = Batch("first", 1, "a", "b", ChangeBatchSources.Public);
        var back = Batch("back", 2, "b", "a", ChangeBatchSources.Public);
        var shared = History(back, first);
        var id = ChangeBatchIdFactory.FromSnapshots("a", "b", shared);
        var next = Batch(id, 3, "a", "b", ChangeBatchSources.Local);
        Assert.Equal(id, ChangeBatchIdFactory.FromSnapshots("a", "b", History(back)));

        var partial = ChangeHistoryMerger.Merge(History(next, back, first), shared);
        Assert.Equal([id, "back", "first"], partial.Batches.Select(batch => batch.Id));
        var complete = History(next with { Source = ChangeBatchSources.Public }, back, first);
        Assert.Equal(id, ChangeBatchIdFactory.FromSnapshots("a", "b", complete));
        Assert.Equal(complete.Batches, ChangeHistoryMerger.Merge(partial, complete).Batches);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void Merge_TruncatedPublicCycleCannotReplaceAnotherOccurrenceOfTheSamePair(bool sameTime)
    {
        var first = Batch(ChangeBatchIdFactory.FromSnapshots("a", "b"), 1, "a", "b", ChangeBatchSources.Local);
        var back = Batch(ChangeBatchIdFactory.FromSnapshots("b", "a", History(first)), sameTime ? 1 : 2, "b", "a", ChangeBatchSources.Local);
        var last = Batch(ChangeBatchIdFactory.FromSnapshots("a", "b", History(back, first)), sameTime ? 1 : 3, "a", "b", ChangeBatchSources.Local);
        var local = History(last, back, first);
        var shared = History(last with { Source = ChangeBatchSources.Public }, back with { Source = ChangeBatchSources.Public });

        Check(local, shared);
        Check(History(back, first), shared);
        Check(History(last, back), History(back with { Source = ChangeBatchSources.Public }, first with { Source = ChangeBatchSources.Public }));
        if (!sameTime) Check(History(first), shared);

        void Check(ChangeHistory retained, ChangeHistory published)
        {
            var merged = ChangeHistoryMerger.Merge(retained, published);

            Assert.Equal([last.Id, back.Id, first.Id], merged.Batches.Select(batch => batch.Id));
            Assert.Equal(merged.Batches, ChangeHistoryMerger.Merge(merged, published).Batches);
        }
    }

    [Fact]
    public void Merge_KeepsUncoveredAndLegacyLocalBatches()
    {
        var local = History(
            Batch("uncovered", 10, "x", "y", ChangeBatchSources.Local),
            new ChangeBatch("legacy", At(7), ChangeSet.Empty));
        var shared = History(Batch("public", 8, "a", "b", ChangeBatchSources.Public));

        var result = ChangeHistoryMerger.Merge(local, shared);

        Assert.Equal(["uncovered", "public", "legacy"], result.Batches.Select(batch => batch.Id));
    }

    [Fact]
    public void Merge_PublicBatchWinsDuplicateIdAndResultIsLimited()
    {
        var localDuplicate = Batch("same", 700, "a", "b", ChangeBatchSources.Local);
        var publicDuplicate = Batch("same", 600, "a", "b", ChangeBatchSources.Public);
        var publicBatches = Enumerable.Range(1, 505)
            .Select(index => Batch($"public-{index}", index, $"p-{index}", $"c-{index}", ChangeBatchSources.Public))
            .Append(publicDuplicate)
            .ToArray();

        var result = ChangeHistoryMerger.Merge(History(localDuplicate), History(publicBatches));

        Assert.Equal(500, result.Batches.Count);
        Assert.Equal(ChangeBatchSources.Public, Assert.Single(result.Batches, batch => batch.Id == "same").Source);
        Assert.Equal(result.Batches.OrderByDescending(batch => batch.CheckedAt).Select(batch => batch.Id), result.Batches.Select(batch => batch.Id));
    }

    private static ChangeHistory History(params ChangeBatch[] batches) => new(batches);

    private static ChangeBatch Batch(string id, int minute, string previous, string current, string source) =>
        new(id, At(minute), ChangeSet.Empty, previous, current, source);

    private static DateTimeOffset At(int minute) => new DateTimeOffset(2026, 9, 1, 0, 0, 0, TimeSpan.Zero).AddMinutes(minute);
}
