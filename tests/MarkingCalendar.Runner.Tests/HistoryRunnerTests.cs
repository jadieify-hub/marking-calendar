using MarkingCalendar.Core.Changes;
using MarkingCalendar.Core.Events;
using MarkingCalendar.Core.Snapshots;
using MarkingCalendar.Infrastructure.Source;
using MarkingCalendar.Infrastructure.Storage;
using MarkingCalendar.Runner;
using System.Text.Json;

namespace MarkingCalendar.Runner.Tests;

public sealed class HistoryRunnerTests
{
    [Fact]
    public async Task CheckAsync_SeedsBundledBaselineOnFirstRun()
    {
        using var temp = new TemporaryDirectory();
        var baseline = Snapshot(Enumerable.Range(1, 120).Select(Event).ToArray());
        var runner = CreateRunner(baseline, baseline);

        var result = await runner.CheckAsync(new HistoryCheckOptions(temp.Path), CancellationToken.None);

        Assert.Equal(HistoryRunnerExitCode.Success, result.ExitCode);
        Assert.Equal("UNCHANGED", result.Output);
        Assert.True(File.Exists(Path.Combine(temp.Path, "current.json")));
        Assert.Equal("{\"source\":\"fixture\"}", await File.ReadAllTextAsync(Path.Combine(temp.Path, "source.json")));
        var manifest = await ReadManifestAsync(temp.Path);
        Assert.Equal(1, manifest.SchemaVersion);
        Assert.Equal(baseline.Id, manifest.SnapshotId);
        Assert.Equal(120, manifest.EventCount);
        Assert.Equal(0, manifest.BatchCount);
        Assert.Equal("groups.json", manifest.GroupsUrl);
        Assert.Equal("history/changes.json", manifest.Files.History);
        using var http = new HttpClient(new PublishedFilesHandler(temp.Path));
        var publicHistory = await new PublicHistoryClient(http,
            new Uri("https://raw.githubusercontent.com/jadieify-hub/marking-calendar/data/manifest.json")).FetchAsync(CancellationToken.None);
        Assert.Empty(publicHistory.History.Batches);
        Assert.NotEmpty(publicHistory.Groups.Groups);
        Assert.Contains("# История изменений календаря маркировки", await File.ReadAllTextAsync(Path.Combine(temp.Path, "CHANGELOG.md")), StringComparison.Ordinal);
        Assert.Contains("<feed", await File.ReadAllTextAsync(Path.Combine(temp.Path, "feed.xml")), StringComparison.Ordinal);
    }

    [Fact]
    public async Task CheckAsync_ChangedSnapshotCreatesOneBatchWithSnapshotIds()
    {
        using var temp = new TemporaryDirectory();
        var baseline = Snapshot(Enumerable.Range(1, 120).Select(Event).ToArray());
        var candidate = Snapshot(baseline.Events.Select((item, index) => index == 0
            ? item with { Start = item.Start?.AddDays(1), Id = "moved-event" }
            : item).ToArray(), minute: 5);
        await CreateRunner(baseline, baseline).CheckAsync(new HistoryCheckOptions(temp.Path), CancellationToken.None);
        var runner = CreateRunner(baseline, candidate);

        var first = await runner.CheckAsync(new HistoryCheckOptions(temp.Path), CancellationToken.None);
        var second = await runner.CheckAsync(new HistoryCheckOptions(temp.Path), CancellationToken.None);
        var paths = new AppPaths(temp.Path, AppStorageLayout.Flat);
        using var store = new CalendarStore(paths, new SnapshotValidator(), new AtomicFileWriter(), maxHistoryBatches: 500);
        var batch = Assert.Single((await store.LoadHistoryAsync(CancellationToken.None)).Batches);

        Assert.Equal(HistoryRunnerExitCode.Success, first.ExitCode);
        Assert.StartsWith("CHANGED=", first.Output, StringComparison.Ordinal);
        Assert.Contains("CHANGES=1", first.Output, StringComparison.Ordinal);
        Assert.Equal("UNCHANGED", second.Output);
        Assert.Equal(baseline.Id, batch.PreviousSnapshotId);
        Assert.Equal(candidate.Id, batch.CurrentSnapshotId);
        Assert.Equal("public", batch.Source);
        Assert.Equal(1, (await ReadManifestAsync(temp.Path)).BatchCount);
    }

    [Fact]
    public async Task CheckAsync_AccountsForGroupOnlyChangesAndRepeatedTransitions()
    {
        using var temp = new TemporaryDirectory();
        var item = Event(1) with { Group = "Молоко", Url = new Uri("https://example.test/milk/") };
        var first = Snapshot([item]);
        var second = Snapshot([item with { Group = "Молочная продукция" }]);
        var ids = new HashSet<string>();
        foreach (var target in new[] { second, first, second })
        {
            var result = await CreateRunner(first, target).CheckAsync(new HistoryCheckOptions(temp.Path), CancellationToken.None);
            var lines = result.Output.Split(Environment.NewLine);
            Assert.Equal("CHANGES=1", lines[1]);
            var id = lines[0]["CHANGED=".Length..];
            Assert.True(ids.Add(id));
            var text = await TelegramAnnouncementRenderer.LoadAndRenderAsync(temp.Path, id, CancellationToken.None);
            Assert.Contains("Молоко", text);
            Assert.Contains("Молочная продукция", text);
            Assert.DoesNotContain("и ещё", text);
        }
        Assert.Equal(3, (await ReadManifestAsync(temp.Path)).BatchCount);
        Assert.Equal("UNCHANGED", (await CreateRunner(first, second).CheckAsync(new HistoryCheckOptions(temp.Path), CancellationToken.None)).Output);
    }

    [Fact]
    public async Task CheckAsync_UnchangedRunDoesNotRegenerateManifest()
    {
        using var temp = new TemporaryDirectory();
        var baseline = Snapshot(Enumerable.Range(1, 120).Select(Event).ToArray());
        await CreateRunner(baseline, baseline, new FixedTimeProvider(7)).CheckAsync(new HistoryCheckOptions(temp.Path), CancellationToken.None);

        await CreateRunner(baseline, baseline, new FixedTimeProvider(8)).CheckAsync(new HistoryCheckOptions(temp.Path), CancellationToken.None);

        Assert.Equal(new DateTimeOffset(2026, 9, 2, 7, 10, 0, TimeSpan.Zero), (await ReadManifestAsync(temp.Path)).GeneratedAt);
    }

    [Fact]
    public async Task CheckAsync_RepairsMissingManifestLinksWithoutRedatingTheSnapshot()
    {
        using var temp = new TemporaryDirectory();
        var snapshot = Snapshot([Event(1)]);
        var options = new HistoryCheckOptions(temp.Path);
        await CreateRunner(snapshot, snapshot).CheckAsync(options, CancellationToken.None);
        var path = Path.Combine(temp.Path, "manifest.json");
        var manifest = System.Text.Json.Nodes.JsonNode.Parse(await File.ReadAllTextAsync(path))!.AsObject();
        var generatedAt = manifest["generatedAt"]!.GetValue<DateTimeOffset>();
        manifest.Remove("groupsUrl");
        manifest["files"]!.AsObject().Remove("history");
        await File.WriteAllTextAsync(path, manifest.ToJsonString());

        var result = await CreateRunner(snapshot, snapshot, new FixedTimeProvider(9)).CheckAsync(options, CancellationToken.None);

        Assert.Equal("UNCHANGED", result.Output);
        using var repaired = JsonDocument.Parse(await File.ReadAllTextAsync(path));
        Assert.Equal(generatedAt, repaired.RootElement.GetProperty("generatedAt").GetDateTimeOffset());
        Assert.Equal("groups.json", repaired.RootElement.GetProperty("groupsUrl").GetString());
        Assert.Equal("history/changes.json", repaired.RootElement.GetProperty("files").GetProperty("history").GetString());
    }

    [Fact]
    public async Task CheckAsync_RejectsAnomalousSnapshotWithoutChangingCurrent()
    {
        using var temp = new TemporaryDirectory();
        var baseline = Snapshot(Enumerable.Range(1, 120).Select(Event).ToArray());
        var candidate = Snapshot(Enumerable.Range(1, 10).Select(Event).ToArray(), minute: 5);
        await CreateRunner(baseline, baseline).CheckAsync(new HistoryCheckOptions(temp.Path), CancellationToken.None);
        var runner = CreateRunner(baseline, candidate);

        var result = await runner.CheckAsync(new HistoryCheckOptions(temp.Path), CancellationToken.None);
        var current = await ReadCurrentAsync(temp.Path);

        Assert.Equal(HistoryRunnerExitCode.Rejected, result.ExitCode);
        Assert.Equal(baseline.Id, current.Id);
        Assert.Single(Directory.GetFiles(Path.Combine(temp.Path, "rejected"), "*.json"));
    }

    [Fact]
    public async Task CheckAsync_FirstRejectedFetchStillSeedsBundledBaseline()
    {
        using var temp = new TemporaryDirectory();
        var baseline = Snapshot(Enumerable.Range(1, 120).Select(Event).ToArray());
        var candidate = Snapshot(Enumerable.Range(1, 10).Select(Event).ToArray(), minute: 5);
        var runner = CreateRunner(baseline, candidate);

        var result = await runner.CheckAsync(new HistoryCheckOptions(temp.Path), CancellationToken.None);

        Assert.Equal(HistoryRunnerExitCode.Rejected, result.ExitCode);
        Assert.Equal(baseline.Id, (await ReadCurrentAsync(temp.Path)).Id);
    }

    [Theory]
    [InlineData("manifest.json")]
    [InlineData("CHANGELOG.md")]
    [InlineData("feed.xml")]
    public async Task CheckAsync_UnchangedRetryRepairsPublicationWithoutAnnouncingAgain(string failingFile)
    {
        using var temp = new TemporaryDirectory();
        var baseline = Snapshot([Event(1)]);
        var current = Snapshot([Event(1), Event(2)], minute: 5);
        var options = new HistoryCheckOptions(temp.Path);
        await CreateRunner(baseline, baseline).CheckAsync(options, CancellationToken.None);
        var runner = CreateRunner(baseline, current, writer: new FailOnceWriter(failingFile));

        var failed = await runner.CheckAsync(options, CancellationToken.None);
        Assert.Equal(HistoryRunnerExitCode.WriteError, failed.ExitCode);
        Assert.Equal(current.Id, (await ReadCurrentAsync(temp.Path)).Id);
        var retried = await runner.CheckAsync(options, CancellationToken.None);
        Assert.Equal("UNCHANGED", retried.Output);
        var manifest = await ReadManifestAsync(temp.Path);
        Assert.Equal(current.Id, manifest.SnapshotId);
        Assert.Equal(1, manifest.BatchCount);
        using var http = new HttpClient(new PublishedFilesHandler(temp.Path));
        var published = await new PublicHistoryClient(http,
            new Uri("https://raw.githubusercontent.com/jadieify-hub/marking-calendar/data/manifest.json")).FetchAsync(CancellationToken.None);
        var batch = Assert.Single(published.History.Batches);
        Assert.Equal(current.Id, batch.CurrentSnapshotId);
        Assert.Contains("Группа 2", await File.ReadAllTextAsync(Path.Combine(temp.Path, "CHANGELOG.md")));
        Assert.Contains(batch.Id, await File.ReadAllTextAsync(Path.Combine(temp.Path, "feed.xml")));
        var stable = await CreateRunner(baseline, current, new FixedTimeProvider(9), new FailOnceWriter(failingFile))
            .CheckAsync(options, CancellationToken.None);
        Assert.Equal("UNCHANGED", stable.Output);
    }

    [Fact]
    public async Task CheckAsync_DryRunRejectsCorruptCurrentWithoutQuarantine()
    {
        using var temp = new TemporaryDirectory();
        var current = Path.Combine(temp.Path, "current.json");
        await File.WriteAllTextAsync(current, "{");
        var snapshot = Snapshot([Event(1)]);
        var result = await CreateRunner(snapshot, snapshot).CheckAsync(new HistoryCheckOptions(temp.Path, DryRun: true), CancellationToken.None);
        Assert.Equal(HistoryRunnerExitCode.Rejected, result.ExitCode);
        Assert.Equal(current, Assert.Single(Directory.GetFileSystemEntries(temp.Path)));
        Assert.Equal("{", await File.ReadAllTextAsync(current));
    }

    [Fact]
    public async Task ReadOnlyCommands_RejectIncompleteHistoryWithoutRewritingIt()
    {
        using var temp = new TemporaryDirectory();
        var paths = new AppPaths(temp.Path, AppStorageLayout.Flat);
        Directory.CreateDirectory(paths.HistoryDirectory);
        const string content = """
            {"batches":[{"id":"ok","checkedAt":"2026-12-10T09:00:00Z","changes":{}},{"id":"bad"}]}
            """;
        await File.WriteAllTextAsync(paths.ChangeHistoryFile, content);
        var snapshot = Snapshot([Event(1)]);
        var check = await CreateRunner(snapshot, snapshot).CheckAsync(
            new HistoryCheckOptions(temp.Path, DryRun: true), CancellationToken.None);
        Assert.Equal(HistoryRunnerExitCode.Rejected, check.ExitCode);
        await Assert.ThrowsAsync<InvalidDataException>(() =>
            TelegramAnnouncementRenderer.LoadAndRenderAsync(temp.Path, "ok", CancellationToken.None));
        Assert.Equal(paths.ChangeHistoryFile, Assert.Single(Directory.GetFiles(paths.HistoryDirectory)));
        Assert.Equal(content, await File.ReadAllTextAsync(paths.ChangeHistoryFile));
    }

    [Fact]
    public async Task CheckAsync_DryRunDoesNotWriteFiles()
    {
        using var temp = new TemporaryDirectory();
        var baseline = Snapshot(Enumerable.Range(1, 120).Select(Event).ToArray());
        var candidate = Snapshot(baseline.Events.Skip(1).ToArray(), minute: 5);
        var runner = CreateRunner(baseline, candidate);

        var result = await runner.CheckAsync(new HistoryCheckOptions(temp.Path, DryRun: true), CancellationToken.None);

        Assert.Equal(HistoryRunnerExitCode.Success, result.ExitCode);
        Assert.Contains("DRY_RUN", result.Output, StringComparison.Ordinal);
        Assert.Empty(Directory.GetFileSystemEntries(temp.Path));
    }

    [Fact]
    public async Task CheckAsync_AcceptsOnlyCountAnomalyWhenExplicitlyRequested()
    {
        using var temp = new TemporaryDirectory();
        var baseline = Snapshot(Enumerable.Range(1, 120).Select(Event).ToArray());
        var candidate = Snapshot(Enumerable.Range(1, 10).Select(Event).ToArray(), minute: 5);
        await CreateRunner(baseline, baseline).CheckAsync(new HistoryCheckOptions(temp.Path), CancellationToken.None);
        var runner = CreateRunner(baseline, candidate);

        var result = await runner.CheckAsync(new HistoryCheckOptions(temp.Path, AcceptAnomaly: true), CancellationToken.None);

        Assert.Equal(HistoryRunnerExitCode.Success, result.ExitCode);
        Assert.Equal(candidate.Id, (await ReadCurrentAsync(temp.Path)).Id);
        Assert.Contains("ACCEPTED_ANOMALY", result.Output, StringComparison.Ordinal);
    }

    [Fact]
    public async Task CheckAsync_MapsNetworkFailureToExitCodeThree()
    {
        using var temp = new TemporaryDirectory();
        var baseline = Snapshot(Enumerable.Range(1, 120).Select(Event).ToArray());
        var runner = new HistoryRunner(
            new ThrowingSource(),
            baseline,
            new SnapshotValidator(),
            new EventDiffEngine(),
            new AtomicFileWriter(),
            new FixedTimeProvider());

        var result = await runner.CheckAsync(new HistoryCheckOptions(temp.Path), CancellationToken.None);

        Assert.Equal(HistoryRunnerExitCode.NetworkError, result.ExitCode);
        Assert.StartsWith("NETWORK_ERROR:", result.Output, StringComparison.Ordinal);
    }

    [Fact]
    public async Task CheckAsync_HttpForbiddenExplainsRussianRunnerRequirement()
    {
        using var temp = new TemporaryDirectory();
        var baseline = Snapshot(Enumerable.Range(1, 120).Select(Event).ToArray());
        var runner = new HistoryRunner(
            new ForbiddenSource(),
            baseline,
            new SnapshotValidator(),
            new EventDiffEngine(),
            new AtomicFileWriter(),
            new FixedTimeProvider());

        var result = await runner.CheckAsync(new HistoryCheckOptions(temp.Path), CancellationToken.None);

        Assert.Equal(HistoryRunnerExitCode.NetworkError, result.ExitCode);
        Assert.Contains(
            "источник блокирует запросы не из РФ, запускайте runner с российского адреса",
            result.Output,
            StringComparison.Ordinal);
    }

    [Fact]
    public async Task CheckAsync_InvalidSourcePayloadIsRejectedAndPreserved()
    {
        using var temp = new TemporaryDirectory();
        var baseline = Snapshot(Enumerable.Range(1, 120).Select(Event).ToArray());
        var runner = new HistoryRunner(
            new InvalidSource(),
            baseline,
            new SnapshotValidator(),
            new EventDiffEngine(),
            new AtomicFileWriter(),
            new FixedTimeProvider());

        var result = await runner.CheckAsync(new HistoryCheckOptions(temp.Path), CancellationToken.None);

        Assert.Equal(HistoryRunnerExitCode.Rejected, result.ExitCode);
        var rejected = Assert.Single(Directory.GetFiles(Path.Combine(temp.Path, "rejected"), "*.json"));
        Assert.Equal("{\"data\":{}}", await File.ReadAllTextAsync(rejected));
    }

    [Fact]
    public async Task CheckAsync_MapsFileFailureToExitCodeFour()
    {
        using var temp = new TemporaryDirectory();
        var dataFile = Path.Combine(temp.Path, "not-a-directory");
        await File.WriteAllTextAsync(dataFile, "occupied");
        var baseline = Snapshot(Enumerable.Range(1, 120).Select(Event).ToArray());
        var runner = CreateRunner(baseline, baseline);

        var result = await runner.CheckAsync(new HistoryCheckOptions(dataFile), CancellationToken.None);

        Assert.Equal(HistoryRunnerExitCode.WriteError, result.ExitCode);
        Assert.StartsWith("WRITE_ERROR:", result.Output, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("changes.json")]
    [InlineData("current.json")]
    public async Task CheckAsync_UpdateWriteFailureKeepsBaselineAndRetrySavesOneBatch(
        string failingFile)
    {
        using var temp = new TemporaryDirectory();
        var baseline = Snapshot(Enumerable.Range(1, 120).Select(Event).ToArray());
        var candidate = Snapshot(baseline.Events.Select((item, index) => index == 0
            ? item with { Description = "Новая редакция", Id = "changed-event" }
            : item).ToArray(), minute: 5);
        await CreateRunner(baseline, baseline).CheckAsync(new HistoryCheckOptions(temp.Path), CancellationToken.None);
        var writer = new FailOnceWriter(failingFile);
        var runner = CreateRunner(baseline, candidate, writer: writer);

        var failed = await runner.CheckAsync(new HistoryCheckOptions(temp.Path), CancellationToken.None);
        var paths = new AppPaths(temp.Path, AppStorageLayout.Flat);
        using (var failedStore = new CalendarStore(paths, new SnapshotValidator(), new AtomicFileWriter(), maxHistoryBatches: 500))
        {
            Assert.Equal(HistoryRunnerExitCode.WriteError, failed.ExitCode);
            Assert.Equal(baseline.Id, (await failedStore.LoadCurrentAsync(CancellationToken.None))?.Id);
            Assert.Empty((await failedStore.LoadHistoryAsync(CancellationToken.None)).Batches);
        }

        var retried = await runner.CheckAsync(new HistoryCheckOptions(temp.Path), CancellationToken.None);
        using var store = new CalendarStore(paths, new SnapshotValidator(), new AtomicFileWriter(), maxHistoryBatches: 500);

        Assert.Equal(HistoryRunnerExitCode.Success, retried.ExitCode);
        Assert.Equal(candidate.Id, (await store.LoadCurrentAsync(CancellationToken.None))?.Id);
        Assert.Single((await store.LoadHistoryAsync(CancellationToken.None)).Batches);
    }

    private static HistoryRunner CreateRunner(
        CalendarSnapshot bundled,
        CalendarSnapshot candidate,
        TimeProvider? timeProvider = null,
        IAtomicFileWriter? writer = null) => new(
        new FixedSource(candidate),
        bundled,
        new SnapshotValidator(),
        new EventDiffEngine(),
        writer ?? new AtomicFileWriter(),
        timeProvider ?? new FixedTimeProvider());

    private static async Task<PublicHistoryManifest> ReadManifestAsync(string root)
    {
        await using var stream = File.OpenRead(Path.Combine(root, "manifest.json"));
        return Assert.IsType<PublicHistoryManifest>(
            await JsonSerializer.DeserializeAsync<PublicHistoryManifest>(stream, JsonDefaults.Options));
    }

    private static async Task<CalendarSnapshot> ReadCurrentAsync(string root)
    {
        using var store = new CalendarStore(
            new AppPaths(root, AppStorageLayout.Flat),
            new SnapshotValidator(),
            new AtomicFileWriter(),
            maxHistoryBatches: 500);
        return Assert.IsType<CalendarSnapshot>(await store.LoadCurrentAsync(CancellationToken.None));
    }

    private static CalendarSnapshot Snapshot(IReadOnlyList<CalendarEvent> events, int minute = 0) =>
        CalendarSnapshot.Create(new DateTimeOffset(2026, 9, 2, 7, minute, 0, TimeSpan.Zero), new Uri("https://example.test/source"),
            events.Select(item => item with { Id = item.ComputeId() }).ToArray());

    private static CalendarEvent Event(int index)
    {
        var date = new DateOnly(2026, 9, 1).AddDays(index);
        return new CalendarEvent($"event-{index}", date, null, date.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture), $"Группа {index}", "Маркировка", "Старт", "Описание", null);
    }

    private sealed class FixedSource(CalendarSnapshot snapshot) : IRawCalendarSource
    {
        public Task<CalendarSnapshot> FetchAsync(CancellationToken cancellationToken) => Task.FromResult(snapshot);

        public Task<CalendarSourcePayload> FetchWithRawAsync(CancellationToken cancellationToken) =>
            Task.FromResult(new CalendarSourcePayload(snapshot, "{\"source\":\"fixture\"}"));
    }

    private sealed class ThrowingSource : IRawCalendarSource
    {
        public Task<CalendarSnapshot> FetchAsync(CancellationToken cancellationToken) =>
            throw new CalendarSourceException(CalendarSourceError.NetworkFailure, "offline");

        public Task<CalendarSourcePayload> FetchWithRawAsync(CancellationToken cancellationToken) =>
            throw new CalendarSourceException(CalendarSourceError.NetworkFailure, "offline");
    }

    private sealed class ForbiddenSource : IRawCalendarSource
    {
        public Task<CalendarSnapshot> FetchAsync(CancellationToken cancellationToken) =>
            throw new CalendarSourceException(CalendarSourceError.HttpFailure, "Источник календаря вернул HTTP 403.");

        public Task<CalendarSourcePayload> FetchWithRawAsync(CancellationToken cancellationToken) =>
            throw new CalendarSourceException(CalendarSourceError.HttpFailure, "Источник календаря вернул HTTP 403.");
    }

    private sealed class InvalidSource : IRawCalendarSource
    {
        public Task<CalendarSnapshot> FetchAsync(CancellationToken cancellationToken) =>
            throw new CalendarSourceException(CalendarSourceError.InvalidPayload, "invalid", rawJson: "{\"data\":{}}");

        public Task<CalendarSourcePayload> FetchWithRawAsync(CancellationToken cancellationToken) =>
            throw new CalendarSourceException(CalendarSourceError.InvalidPayload, "invalid", rawJson: "{\"data\":{}}");
    }

    private sealed class FixedTimeProvider(int hour = 7) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => new(2026, 9, 2, hour, 10, 0, TimeSpan.Zero);
    }

    private sealed class FailOnceWriter(string failingFile) : IAtomicFileWriter
    {
        private readonly AtomicFileWriter _inner = new();
        private bool _failed;

        private void FailIfRequested(string destination)
        {
            var fileName = Path.GetFileName(destination);
            if (!_failed && fileName.Equals(failingFile, StringComparison.OrdinalIgnoreCase))
            {
                _failed = true;
                throw new IOException($"Failed to write {fileName}.");
            }

        }

        public Task WriteJsonAsync<T>(string destination, T value, CancellationToken cancellationToken)
        {
            FailIfRequested(destination);
            return _inner.WriteJsonAsync(destination, value, cancellationToken);
        }

        public Task WriteTextAsync(string destination, string value, CancellationToken cancellationToken)
        {
            FailIfRequested(destination);
            return _inner.WriteTextAsync(destination, value, cancellationToken);
        }
    }

    private sealed class PublishedFilesHandler(string root) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var name = request.RequestUri!.AbsolutePath.Split("/data/")[1];
            var path = Path.Combine(root, name);
            return Task.FromResult(new HttpResponseMessage(System.Net.HttpStatusCode.OK)
                { Content = new ByteArrayContent(File.ReadAllBytes(path)) });
        }
    }

    private sealed class TemporaryDirectory : IDisposable
    {
        public TemporaryDirectory()
        {
            Path = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "MarkingCalendar.Runner.Tests", Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(Path);
        }

        public string Path { get; }

        public void Dispose()
        {
            if (Directory.Exists(Path)) Directory.Delete(Path, recursive: true);
        }
    }
}
