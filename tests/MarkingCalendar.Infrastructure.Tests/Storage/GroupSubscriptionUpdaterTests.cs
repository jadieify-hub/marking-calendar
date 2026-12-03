using MarkingCalendar.Core.Changes;
using MarkingCalendar.Infrastructure.Storage;

namespace MarkingCalendar.Infrastructure.Tests.Storage;

public sealed class GroupSubscriptionUpdaterTests
{
    [Fact]
    public void Apply_ReportsManualOnlyRenameSoCallerPersistsIt()
    {
        var state = AppState.Initial.WithGroupPreferences([], new Dictionary<string, bool> { ["старая"] = false });
        var batch = Batch("rename", DateTimeOffset.UtcNow, "Старая", "Новая");
        var result = GroupSubscriptionUpdater.Apply(state, [batch]);
        Assert.Single(result.AppliedRenames);
        Assert.Empty(result.State.SelectedGroups);
        Assert.False(result.State.ManualGroups["новая"]);
        Assert.DoesNotContain("старая", result.State.ManualGroups.Keys);
        Assert.Empty(GroupSubscriptionUpdater.Apply(result.State, [batch]).AppliedRenames);
    }

    [Fact]
    public void Apply_TransfersSubscriptionAcrossRenameChain()
    {
        var state = AppState.Initial.WithGroups([" Медицинские изделия "]);
        var history = new[]
        {
            Batch("second", new DateTimeOffset(2026, 9, 2, 9, 0, 0, TimeSpan.Zero), "Медицинские изделия 2.0", "Медицинские изделия и приборы"),
            Batch("first", new DateTimeOffset(2026, 9, 1, 9, 0, 0, TimeSpan.Zero), "Медицинские изделия", "Медицинские изделия 2.0")
        };

        var result = GroupSubscriptionUpdater.Apply(state, history);

        Assert.Equal(["медицинские изделия и приборы"], result.State.SelectedGroups);
        Assert.Collection(
            result.AppliedRenames,
            item => Assert.Equal("Медицинские изделия 2.0", item.Rename.To),
            item => Assert.Equal("Медицинские изделия и приборы", item.Rename.To));
    }

    [Fact]
    public void Apply_TransfersManualIncludeAndExcludeAcrossRenames()
    {
        var state = AppState.Initial.WithGroupPreferences(
            ["Старая включённая"],
            new Dictionary<string, bool>
            {
                ["старая включённая"] = true,
                ["старая исключённая"] = false
            });
        var batch = new ChangeBatch(
            "rename",
            new DateTimeOffset(2026, 9, 1, 9, 0, 0, TimeSpan.Zero),
            new ChangeSet([], [], [], [], groupsRenamed:
            [
                new GroupRenamed("Старая включённая", "Новая включённая"),
                new GroupRenamed("Старая исключённая", "Новая исключённая")
            ]));

        var result = GroupSubscriptionUpdater.Apply(state, [batch]);

        Assert.Equal(["новая включенная"], result.State.SelectedGroups);
        Assert.True(result.State.ManualGroups["новая включенная"]);
        Assert.False(result.State.ManualGroups["новая исключенная"]);
        Assert.DoesNotContain("старая включенная", result.State.ManualGroups.Keys);
        Assert.DoesNotContain("старая исключенная", result.State.ManualGroups.Keys);
    }

    [Fact]
    public async Task Apply_RenameCycleIsSilentAndStaysProcessedAfterReload()
    {
        var root = Path.Combine(Path.GetTempPath(), "MarkingCalendar.Tests", Guid.NewGuid().ToString("N"));
        try
        {
            var history = new[]
            {
                Batch("first", DateTimeOffset.UnixEpoch, "Шины", "Шины новые"),
                Batch("second", DateTimeOffset.UnixEpoch.AddDays(1), "Шины новые", "Шины")
            };
            var state = AppState.Initial.WithGroupPreferences(["Шины"], new Dictionary<string, bool> { ["шины"] = false });
            var first = GroupSubscriptionUpdater.Apply(state, history);
            Assert.True(first.StateChanged);
            Assert.Empty(first.AppliedRenames);
            Assert.Equal(state.SelectedGroups, first.State.SelectedGroups);
            Assert.False(first.State.ManualGroups["шины"]);

            var store = new AppStateStore(new AppPaths(root), new AtomicFileWriter());
            await store.SaveAsync(first.State.WithTheme("dark"), CancellationToken.None);
            var loaded = await store.LoadAsync(CancellationToken.None);
            // После обработки истории пользователь может снова изменить выбор.
            var repeated = GroupSubscriptionUpdater.Apply(loaded.WithGroups(["Шины новые"]), history);
            Assert.False(repeated.StateChanged);
            Assert.Empty(repeated.AppliedRenames);
            Assert.Equal(["шины новые"], repeated.State.SelectedGroups);

            var next = Batch("third", DateTimeOffset.UnixEpoch.AddDays(2), "Шины новые", "Шины 2026");
            var updated = GroupSubscriptionUpdater.Apply(repeated.State, history.Append(next));
            Assert.Equal("third", Assert.Single(updated.AppliedRenames).BatchId);
            Assert.Equal(["шины 2026"], updated.State.SelectedGroups);
        }
        finally
        {
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }
    }

    [Fact]
    public void Apply_SeenHistoryStillMigratesExistingPreferences()
    {
        var batch = Batch("seen", DateTimeOffset.UnixEpoch, "Старая", "Новая");
        var state = AppState.Initial.WithGroups(["Старая"]).WithSeen([batch.Id]);
        var result = GroupSubscriptionUpdater.Apply(state, [batch]);
        Assert.Single(result.AppliedRenames);
        Assert.Equal(["новая"], result.State.SelectedGroups);
    }

    [Fact]
    public void Apply_UnselectedRenameIsRecordedWithoutNotification()
    {
        var batch = Batch("unselected", DateTimeOffset.UnixEpoch, "Старая", "Новая");
        var result = GroupSubscriptionUpdater.Apply(AppState.Initial, [batch]);
        Assert.True(result.StateChanged);
        Assert.Empty(result.AppliedRenames);
        Assert.False(GroupSubscriptionUpdater.Apply(result.State.WithGroups(["Старая"]), [batch]).StateChanged);
    }

    private static ChangeBatch Batch(string id, DateTimeOffset checkedAt, string from, string to) => new(
        id,
        checkedAt,
        new ChangeSet([], [], [], [], groupsRenamed: [new GroupRenamed(from, to)]));
}
