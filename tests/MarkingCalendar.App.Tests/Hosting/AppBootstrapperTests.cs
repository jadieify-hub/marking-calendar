using System.Reflection;
using System.Collections.Concurrent;
using System.Windows.Threading;
using MarkingCalendar.App.Hosting;
using MarkingCalendar.App.Updates;
using MarkingCalendar.App.Web;
using MarkingCalendar.Core.Changes;
using MarkingCalendar.Core.Events;
using MarkingCalendar.Core.Groups;
using MarkingCalendar.Core.Products;
using System.Net;
using System.Text.Json;
using MarkingCalendar.Core.Snapshots;
using MarkingCalendar.Infrastructure.Diagnostics;
using MarkingCalendar.Infrastructure.Source;
using MarkingCalendar.Infrastructure.Storage;
using MarkingCalendar.Infrastructure.Updates;

namespace MarkingCalendar.App.Tests.Hosting;

public sealed class AppBootstrapperTests
{
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task RefreshAsync_ProductAndCalendarFailuresAreIndependent(bool calendarFails)
    {
        await using var fixture = await Fixture.CreateAsync(new FixedSource { Fail = calendarFails });
        await using var stream = typeof(AppBootstrapper).Assembly.GetManifestResourceStream("MarkingCalendar.Resources.bundled-products.json")!;
        var bundled = (await JsonSerializer.DeserializeAsync<ProductCatalog>(stream, JsonDefaults.Options))!;
        ProductCatalogValidator.EnsureValid(bundled);
        var next = bundled with { Revision = "remote-revision" };
        var handler = new ProductsHandler(calendarFails ? JsonSerializer.Serialize(next, JsonDefaults.Options) : "{\"groups\":[null],\"schemaVersion\":2,\"revision\":\"bad\"}");
        using var http = new HttpClient(handler);
        fixture.Set("_productCatalogClient", new ProductCatalogClient(http));
        fixture.Set("_productCatalogStore", fixture.ProductStore);
        fixture.Set("_productCatalog", bundled);
        var profile = fixture.Read<AppState>("_state");

        await fixture.RefreshAsync();

        Assert.Same(profile, fixture.Read<AppState>("_state"));
        Assert.Equal(calendarFails ? "error" : "updated", fixture.Read<AppStatusViewModel>("_status").Kind);
        Assert.Equal(calendarFails ? next.Revision : bundled.Revision, fixture.Read<ProductCatalog>("_productCatalog").Revision);
        Assert.Equal(calendarFails ? "ready" : "error", fixture.Read<ProductCatalogViewModel>("_products").Kind);
        await fixture.RefreshAsync();
        Assert.Equal(calendarFails ? 1 : 2, handler.Calls); // Retry failures; throttle only successful checks.
    }

    [Theory]
    [InlineData(null, "Сообщить об ошибке")]
    [InlineData("https://developer.microsoft.com/en-us/microsoft-edge/webview2/", "Скачать компонент")]
    public async Task StartupError_OffersASelectableAddressAndDetailsWithoutAppendingThem(string? download, string action)
    {
        await using var fixture = await Fixture.CreateAsync(new FixedSource());
        await fixture.OnUiAsync(() =>
        {
            var window = fixture.Read<MainWindow>("_window");
            window.ShowFatalError("Сбой запуска", @"Ошибка C:\local\data", download is null ? null : new Uri(download));
            var details = Assert.IsType<System.Windows.Controls.TextBox>(window.FindName("ErrorDetails"));
            var address = Assert.IsType<System.Windows.Controls.TextBox>(window.FindName("RecoveryAddress"));
            var button = Assert.IsType<System.Windows.Controls.Button>(window.FindName("RecoveryButton"));
            Assert.True(details.IsReadOnly && address.IsReadOnly);
            Assert.Equal(@"Ошибка C:\local\data", details.Text);
            Assert.Equal(download ?? ProductInfo.RepositoryUrl + "/issues", address.Text);
            Assert.Equal(action, button.Content);
        });
    }

    [Fact]
    public async Task RefreshAsync_DisabledPublicDataDoesNotRequestProducts()
    {
        await using var fixture = await Fixture.CreateAsync(new FixedSource());
        var handler = new ProductsHandler("{}");
        using var http = new HttpClient(handler);
        fixture.Set("_productCatalogClient", new ProductCatalogClient(http));
        fixture.Set("_productCatalogStore", fixture.ProductStore);
        fixture.Set("_state", fixture.Read<AppState>("_state") with { PublicHistoryEnabled = false });
        await fixture.RefreshAsync();
        Assert.Equal(0, handler.Calls);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task LoadProductsAsync_UsesBundledWhenCacheIsCorruptOrLocked(bool locked)
    {
        await using var fixture = await Fixture.CreateAsync(new FixedSource());
        fixture.Set("_productCatalogStore", fixture.ProductStore);
        await File.WriteAllTextAsync(fixture.ProductFile, "{broken");
        using var fileLock = locked ? File.Open(fixture.ProductFile, FileMode.Open, FileAccess.ReadWrite, FileShare.None) : null;
        var profile = fixture.Read<AppState>("_state");
        await fixture.InvokeAsync("LoadProductsAsync");
        Assert.Contains(fixture.Read<ProductCatalog>("_productCatalog").Groups, group => group.Id == "children");
        Assert.Same(profile, fixture.Read<AppState>("_state"));
        Assert.False(fixture.Read<bool>("_hasDownloadedProducts"));
    }

    [Fact]
    public void NewerGroupMap_PrefersBundledMapWhenSavedOneIsOlder()
    {
        var bundled = new GroupMap(2, "2026-10-15", [], []);
        var older = bundled with { UpdatedAt = "2026-09-18" };
        var newer = bundled with { UpdatedAt = "2026-10-20" };
        GroupMap Pick(GroupMap? saved) => (GroupMap)typeof(AppBootstrapper)
            .GetMethod("NewerGroupMap", BindingFlags.NonPublic | BindingFlags.Static)!.Invoke(null, [saved, bundled])!;

        Assert.Same(bundled, Pick(older));
        Assert.Same(bundled, Pick(null));
        Assert.Same(newer, Pick(newer));
    }

    [Fact]
    public async Task LogGroupMapConflicts_WritesEachConflictOncePerRun()
    {
        await using var fixture = await Fixture.CreateAsync(new FixedSource());
        var link = "https://честныйзнак.рф/business/projects/oil/";
        fixture.Set("_snapshot", CalendarSnapshot.Create(DateTimeOffset.UnixEpoch, new Uri("https://example.test/calendar"),
            [new CalendarEvent("oil", new DateOnly(2026, 10, 1), null, "с октября", "Растительное масло", "Маркировка", "Старт", "Описание", new Uri(link))]));
        fixture.Set("_groupMap", new GroupMap(2, "2026-09-18", [new GroupSector("food", "Еда")],
            [new GroupMapEntry("Растительные масла", "/business/projects/oil/", ["food"])]));

        fixture.Invoke("LogGroupMapConflicts");
        fixture.Invoke("LogGroupMapConflicts");

        Assert.Single(fixture.Logger.Messages, message => message.Contains("Растительные масла", StringComparison.Ordinal));
    }

    [Fact]
    public async Task LegacyProductCacheAndDownload_DoNotReplaceBundledCatalog()
    {
        await using var fixture = await Fixture.CreateAsync(new FixedSource());
        await using var stream = typeof(AppBootstrapper).Assembly.GetManifestResourceStream("MarkingCalendar.Resources.bundled-products.json")!;
        var bundled = (await JsonSerializer.DeserializeAsync<ProductCatalog>(stream, JsonDefaults.Options))!;
        var legacy = bundled with { SchemaVersion = 1, Revision = "legacy", Groups = bundled.Groups.Select(group => group with { Scope = null }).ToArray() };
        var legacyJson = JsonSerializer.Serialize(legacy, JsonDefaults.Options);
        await File.WriteAllTextAsync(fixture.ProductFile, legacyJson);
        fixture.Set("_productCatalogStore", fixture.ProductStore);

        await fixture.InvokeAsync("LoadProductsAsync");

        Assert.Equal(bundled.Revision, fixture.Read<ProductCatalog>("_productCatalog").Revision);
        Assert.False(fixture.Read<bool>("_hasDownloadedProducts"));
        using var http = new HttpClient(new ProductsHandler(legacyJson));
        fixture.Set("_productCatalogClient", new ProductCatalogClient(http));

        await fixture.RefreshAsync();

        Assert.Equal(bundled.Revision, fixture.Read<ProductCatalog>("_productCatalog").Revision);
        Assert.Equal("error", fixture.Read<ProductCatalogViewModel>("_products").Kind);
        Assert.Equal(legacyJson, await File.ReadAllTextAsync(fixture.ProductFile));
    }

    private sealed class ProductsHandler(string json) : HttpMessageHandler
    {
        public int Calls { get; private set; }
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Calls++;
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(json) });
        }
    }

    [Fact]
    public async Task SendStateAsync_BuildsSelectionAfterEarlierDispatcherChanges()
    {
        await using var fixture = await Fixture.CreateAsync(new FixedSource());
        var summaryFactory = new RecordingSummaryFactory();
        fixture.Set("_viewModelFactory", new AppViewModelFactory(summaryFactory, TimeProvider.System));
        fixture.Set("_history", new ChangeHistory([new("batch", Snapshot().RetrievedAt,
            new ChangeSet([Snapshot().Events[0]], [], [], []))]));
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var changeSelection = fixture.OnUiAsync(() =>
        {
            entered.SetResult();
            Assert.True(release.Task.Wait(TimeSpan.FromSeconds(10)));
            fixture.Set("_state", AppState.Initial.WithGroups(["бакалея"]));
            fixture.Set("_selectionRevision", 1);
        });
        await entered.Task.WaitAsync(TimeSpan.FromSeconds(10));
        var queued = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var sending = Task.Run(() =>
        {
            var pending = fixture.SendStateAsync();
            queued.SetResult();
            return pending;
        });
        try
        {
            await queued.Task.WaitAsync(TimeSpan.FromSeconds(10));
        }
        finally
        {
            release.TrySetResult();
        }
        await Task.WhenAll(changeSelection, sending).WaitAsync(TimeSpan.FromSeconds(10));

        Assert.Equal(["бакалея"], summaryFactory.SelectedGroups);
    }

    [Fact]
    public async Task QueuedThemeAndProfilePreserveRenameAndProcessedBatch()
    {
        await using var fixture = await Fixture.CreateAsync(new FixedSource());
        var writer = new PausedStateWriter();
        fixture.Set("_stateStore", new AppStateStore(fixture.Paths, writer));
        var manual = new Dictionary<string, bool> { ["старая"] = true };
        fixture.Set("_state", AppState.Initial.WithGroupPreferences(["старая"], manual));
        fixture.Set("_groupMap", new GroupMap(2, "2026-10-15", [new("food", "Еда")], [new("Новая", "/milk/", ["food"])]));
        fixture.Set("_history", new ChangeHistory([new ChangeBatch("rename", DateTimeOffset.UnixEpoch,
            new ChangeSet([], [], [], [], groupsRenamed: [new GroupRenamed("Старая", "Новая")]))]));

        var rename = fixture.InvokeAsync("ApplyGroupRenamesAsync");
        await writer.Started.Task.WaitAsync(TimeSpan.FromSeconds(5));
        var theme = fixture.InvokeAsync("SetThemeAsync", "dark");
        var profile = fixture.InvokeAsync("SaveProfileAsync", new WebProfileSelection(["retail"], [], ["старая"], manual));
        var flushed = fixture.ReadHost().FlushStateAsync();
        Assert.False(flushed.IsCompleted);
        writer.Release.SetResult();
        await Task.WhenAll(rename, theme, profile, flushed).WaitAsync(TimeSpan.FromSeconds(10));

        foreach (var state in new[] { fixture.Read<AppState>("_state"), await fixture.StateStore.LoadAsync(CancellationToken.None) })
        {
            Assert.Equal("dark", state.Theme);
            Assert.Equal(["retail"], state.Roles);
            Assert.Equal(["новая"], state.SelectedGroups);
            Assert.True(state.ManualGroups["новая"]);
            Assert.Equal(["rename"], state.ProcessedGroupRenameBatchIds);
            Assert.DoesNotContain("rename", state.SeenBatchIds);
        }
    }

    private sealed class PausedStateWriter : IAtomicFileWriter
    {
        public TaskCompletionSource Started { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public async Task WriteJsonAsync<T>(string destination, T value, CancellationToken cancellationToken)
        {
            if (Started.TrySetResult()) await Release.Task.WaitAsync(cancellationToken);
            await new AtomicFileWriter().WriteJsonAsync(destination, value, cancellationToken);
        }

        public Task WriteTextAsync(string destination, string value, CancellationToken cancellationToken) =>
            throw new NotSupportedException();
    }

    [Fact]
    public async Task SyncPublicHistoryAsync_IgnoresOlderMapAndAcceptsNewerMap()
    {
        await using var fixture = await Fixture.CreateAsync(new FixedSource());
        var maps = new GroupMapStore(fixture.Paths, new AtomicFileWriter());
        var map = new GroupMap(2, "2026-10-15", [], []);
        await maps.SaveAsync(map, CancellationToken.None);
        fixture.Set("_groupMapStore", maps);
        fixture.Set("_groupMap", map);
        fixture.Set("_stateStore", fixture.StateStore);
        foreach (var (offered, expected) in new[] { ("2026-10-13", "2026-10-15"), ("2026-10-16", "2026-10-16") })
        {
            using var http = new HttpClient(new HistoryHandler(map with { UpdatedAt = offered }));
            fixture.Set("_publicHistoryClient", new PublicHistoryClient(http, new Uri("https://raw.githubusercontent.com/jadieify-hub/marking-calendar/data/manifest.json")));
            fixture.Set("_state", AppState.Initial);
            await fixture.InvokeAsync("SyncPublicHistoryAsync");
            Assert.NotNull(fixture.Read<AppState>("_state").LastPublicHistorySync);
            Assert.Equal(expected, fixture.Read<GroupMap>("_groupMap").UpdatedAt);
            Assert.Equal(expected, (await maps.LoadAsync(CancellationToken.None))!.UpdatedAt);
        }
    }

    private sealed class HistoryHandler(GroupMap map) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            object body = Path.GetFileName(request.RequestUri!.AbsolutePath) switch
            {
                "manifest.json" => new PublicHistoryManifest(1, DateTimeOffset.UtcNow, "test", 100, 0, new PublicHistoryFiles()),
                "groups.json" => map,
                _ => ChangeHistory.Empty
            };
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
                { Content = new StringContent(JsonSerializer.Serialize(body, JsonDefaults.Options)) });
        }
    }

    [Fact]
    public async Task Profile_SameLinkUsesCalendarNameAndRetainsExclusionsAcrossSnapshots()
    {
        await using var fixture = await Fixture.CreateAsync(new FixedSource());
        var store = fixture.StateStore;
        fixture.Set("_stateStore", store);
        var map = new GroupMap(2, "2026-10-15", [new("auto", "Авто")],
            [new("Шины новые", "/tyres/", ["auto"]), new("Архив", "/old/", ["auto"]), new("Временно нет", "/absent/", ["auto"])]);
        var snapshot = CalendarSnapshot.Create(DateTimeOffset.UnixEpoch, new Uri("https://example.test"),
            [Snapshot().Events[0] with { Group = "Шины", Url = new Uri("https://example.test/tyres/") },
             Snapshot().Events[0] with { Id = "old", Group = "Архив (завершён)", Url = new Uri("https://example.test/old/") }]);
        fixture.Set("_snapshot", snapshot);
        fixture.Set("_groupMap", map);
        var factory = new AppViewModelFactory(new ChangeSummaryFactory(), TimeProvider.System);
        AppViewModel Display(CalendarSnapshot calendar, AppState state) => factory.Create(calendar, ChangeHistory.Empty,
            new AppStatusViewModel("ready", "Готово"), null, state, groupMap: map);
        await fixture.InvokeAsync("SaveProfileAsync", new WebProfileSelection([], ["auto"], [], new Dictionary<string, bool>()));
        var saved = await store.LoadAsync(CancellationToken.None);
        var model = Display(snapshot, saved);
        Assert.Equal(["шины"], model.SelectedGroups);
        Assert.Equal(["шины", "временно нет"], Assert.Single(model.Profile.Sectors).GroupKeys);

        fixture.Set("_state", saved);
        await fixture.InvokeAsync("SetGroupsAsync", (object)Array.Empty<string>());
        saved = await store.LoadAsync(CancellationToken.None);
        Assert.Empty(Display(snapshot, saved).SelectedGroups);
        Assert.False(Display(snapshot, saved).Profile.ManualGroups["шины"]);
        Assert.Contains("временно нет", saved.SelectedGroups);
        var previous = snapshot with { Events = [snapshot.Events[0] with { Group = "Шины новые" }] };
        Assert.False(Display(previous, saved).Profile.ManualGroups["шины новые"]);
        Assert.Empty(Display(previous, saved).SelectedGroups);
    }

    [Fact]
    public async Task SaveProfileAsync_RetainsExplicitGroupsAfterReloadAndSectorRemoval()
    {
        await using var fixture = await Fixture.CreateAsync(new FixedSource());
        var store = fixture.StateStore;
        fixture.Set("_stateStore", store);
        fixture.Set("_groupMap", new GroupMap(2, "2026-09-02", [new("food", "Продукты")],
            [new("БАД", "/bad/", ["food"])]));
        var manual = new Dictionary<string, bool> { ["бад"] = true };
        await fixture.InvokeAsync("SaveProfileAsync", new WebProfileSelection(["retail"], ["food"], ["бад"], manual));
        var saved = await store.LoadAsync(CancellationToken.None);
        Assert.True(saved.ManualGroups["бад"]);
        fixture.Set("_state", saved);
        await fixture.InvokeAsync("SaveProfileAsync", new WebProfileSelection(["retail"], [], ["бад"], saved.ManualGroups));
        saved = await store.LoadAsync(CancellationToken.None);
        Assert.Contains("бад", saved.SelectedGroups);
        Assert.Empty(saved.SelectedSectors);
    }

    [Fact]
    public async Task RefreshAsync_FromBackgroundThread_PresentsFoundChanges()
    {
        await using var fixture = await Fixture.CreateAsync(new FixedSource());

        await Task.Run(() => fixture.RefreshAsync()).WaitAsync(TimeSpan.FromSeconds(10));

        Assert.Equal("updated", fixture.Read<AppStatusViewModel>("_status").Kind);
        var notice = Assert.IsType<ChangeBatch>(fixture.Read<ChangeBatch?>("_notice"));
        Assert.Single(notice.Changes.Moved);
        Assert.Equal(notice.Id, Assert.Single((await fixture.Store.LoadHistoryAsync(CancellationToken.None)).Batches).Id);
    }

    [Fact]
    public async Task RefreshAsync_RecordsAttemptTimeOnSuccessAndFailureWithoutChangingSnapshotDate()
    {
        var source = new FixedSource();
        await using var fixture = await Fixture.CreateAsync(source);
        await fixture.RefreshAsync();
        var updated = fixture.Read<AppStatusViewModel>("_status");
        Assert.NotNull(updated.CheckedAt);
        fixture.Set("_status", updated with { CheckedAt = "01.01.2000, 00:00" });

        await fixture.RefreshAsync();

        var unchanged = fixture.Read<AppStatusViewModel>("_status");
        Assert.Equal("ready", unchanged.Kind);
        Assert.NotNull(unchanged.CheckedAt);
        Assert.NotEqual("01.01.2000, 00:00", unchanged.CheckedAt);
        Assert.Equal(Snapshot(moved: true).RetrievedAt, fixture.Read<CalendarSnapshot>("_snapshot").RetrievedAt);
        fixture.Set("_status", unchanged with { CheckedAt = "01.01.2000, 00:00" });
        source.Fail = true;

        await fixture.RefreshAsync();

        var failed = fixture.Read<AppStatusViewModel>("_status");
        Assert.Equal("error", failed.Kind);
        Assert.NotNull(failed.CheckedAt);
        Assert.NotEqual("01.01.2000, 00:00", failed.CheckedAt);
    }

    [Fact]
    public async Task RefreshAsync_RecordsAttemptTimeWhenFirstUpdateFails()
    {
        var source = new FixedSource { Fail = true };
        await using var fixture = await Fixture.CreateAsync(source);

        await fixture.RefreshAsync();

        var failed = fixture.Read<AppStatusViewModel>("_status");
        Assert.Equal("error", failed.Kind);
        Assert.NotNull(failed.CheckedAt);
    }

    [Theory]
    [InlineData(true, "Встроенная версия")]
    [InlineData(false, "Резервная копия")]
    public async Task RefreshAsync_FailedOrRejectedUpdateKeepsSourceAndReportsReason(
        bool sourceFails,
        string sourceName)
    {
        ICalendarSource source = sourceFails ? new FixedSource { Fail = true } : new RejectingSource();
        await using var fixture = await Fixture.CreateAsync(source);
        fixture.Set("_status", new AppStatusViewModel("ready", "", Source: sourceName));

        await fixture.RefreshAsync();

        var failed = fixture.Read<AppStatusViewModel>("_status");
        Assert.Equal("error", failed.Kind);
        Assert.Equal(sourceName, failed.Source);
        Assert.Equal(sourceFails ? "Источник недоступен" : "Источник вернул пустой календарь.", failed.Message);
        Assert.NotNull(failed.CheckedAt);
    }

    [Fact]
    public async Task MarkHistorySeenAsync_IgnoresHiddenAndUnknownBatches()
    {
        await using var fixture = await Fixture.CreateAsync(new FixedSource());
        fixture.Set("_stateStore", fixture.StateStore);
        var changes = new ChangeSet(Snapshot().Events, [], [], []);
        fixture.Set("_history", new ChangeHistory([new("mine", DateTimeOffset.UtcNow, changes),
            new("hidden", DateTimeOffset.UtcNow, changes)]));
        await fixture.InvokeAsync("MarkHistorySeenAsync", new List<string> { "mine", "missing" });
        Assert.Equal(["mine"], fixture.Read<AppState>("_state").SeenBatchIds);
    }

    [Fact]
    public async Task DismissNoticeAsync_LeavesATruncatedPreviewUnreadUntilOpened()
    {
        await using var fixture = await Fixture.CreateAsync(new FixedSource());
        fixture.Set("_stateStore", fixture.StateStore);
        var rows = Enumerable.Range(1, 14).Select(id => Snapshot().Events[0] with { Id = id.ToString(System.Globalization.CultureInfo.InvariantCulture) }).ToArray();
        var full = new ChangeBatch("full", DateTimeOffset.UtcNow, new ChangeSet([rows[0]], [], [], []));
        var truncated = new ChangeBatch("many", DateTimeOffset.UtcNow, new ChangeSet(rows, [], [], []));
        fixture.Set("_history", new ChangeHistory([full, truncated]));

        foreach (var batch in new[] { full, truncated })
        {
            fixture.Set("_notice", batch);
            await fixture.InvokeAsync("DismissNoticeAsync", batch.Id);
            Assert.Null(fixture.Read<ChangeBatch?>("_notice"));
        }
        Assert.Equal(["full"], fixture.Read<AppState>("_state").SeenBatchIds);
    }

    [Fact]
    public async Task CopyNoticeAsync_CopiesActualNoticeAfterPublicChainReplacesLocalBatch()
    {
        await using var fixture = await Fixture.CreateAsync(new FixedSource());
        var copied = new List<string>();
        fixture.Set("_clipboardService", new WpfClipboardService(copied.Add));
        fixture.Set("_summaryFactory", new ChangeSummaryFactory());
        fixture.Set("_stateStore", fixture.StateStore);
        var at = DateTimeOffset.UtcNow;
        var local = new ChangeBatch("local", at, new ChangeSet([Snapshot().Events[0]], [], [], []), "a", "c");
        var history = ChangeHistoryMerger.Merge(new ChangeHistory([local]), new ChangeHistory([
            new ChangeBatch("first", at.AddMinutes(-2), ChangeSet.Empty, "a", "b", ChangeBatchSources.Public),
            new ChangeBatch("second", at.AddMinutes(-1), ChangeSet.Empty, "b", "c", ChangeBatchSources.Public)]));
        fixture.Set("_history", history);
        fixture.Set("_notice", local);
        Assert.DoesNotContain(history.Batches, batch => batch.Id == local.Id);
        Assert.True(await (Task<bool>)fixture.InvokeAsync("CopyNoticeAsync", local.Id));
        Assert.Contains("Бакалея", Assert.Single(copied));
        await fixture.InvokeAsync("DismissNoticeAsync", local.Id);
        Assert.DoesNotContain(local.Id, fixture.Read<AppState>("_state").SeenBatchIds);
        Assert.False(await (Task<bool>)fixture.InvokeAsync("CopyNoticeAsync", local.Id));
        Assert.False(await (Task<bool>)fixture.InvokeAsync("CopyNoticeAsync", "missing"));
        Assert.Single(copied);
        Assert.Equal(2, fixture.Read<ChangeHistory>("_history").Batches.Count);
    }

    [Fact]
    public async Task RefreshAsync_UnchangedSnapshotKeepsUnreadNoticeAndComparison()
    {
        await using var fixture = await Fixture.CreateAsync(new FixedSource());
        await fixture.RefreshAsync();
        var notice = fixture.Read<ChangeBatch>("_notice");
        var comparison = new SnapshotComparison(Snapshot().RetrievedAt,
            new ChangeSummaryFactory().Create(ChangeSet.Empty, 0, new DateOnly(2026, 9, 5), new HashSet<string>()));
        fixture.Set("_comparison", comparison);

        await fixture.RefreshAsync();

        Assert.Equal("ready", fixture.Read<AppStatusViewModel>("_status").Kind);
        Assert.Same(notice, fixture.Read<ChangeBatch>("_notice"));
        Assert.Contains(notice.Id, fixture.Read<IReadOnlyList<string>>("_noticeRelatedBatchIds"));
        Assert.Same(comparison, fixture.Read<SnapshotComparison>("_comparison"));
    }

    [Fact]
    public async Task RefreshAsync_SkipsOverlappingRequests()
    {
        var source = new PausedSource();
        await using var fixture = await Fixture.CreateAsync(source);
        var first = fixture.RefreshAsync();
        await source.Entered.Task.WaitAsync(TimeSpan.FromSeconds(10));
        var second = fixture.RefreshAsync();
        await fixture.OnUiAsync(() => { });
        source.Release.SetResult();
        await Task.WhenAll(first, second).WaitAsync(TimeSpan.FromSeconds(10));

        Assert.Equal(1, source.Calls);
        Assert.NotNull(fixture.Read<ChangeBatch?>("_notice"));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ReadyAsync_CloseCancelsAppVersionCheckOrDownload(bool downloading)
    {
        await using var fixture = await Fixture.CreateAsync(new FixedSource());
        var source = new PausedVersionSource(downloading);
        var service = new AppUpdateService(source);
        fixture.Set("_appUpdateService", service);
        await fixture.InvokeAsync("ReadyAsync");
        await source.Entered.Task.WaitAsync(TimeSpan.FromSeconds(5));
        await fixture.DisposeHostAsync();
        await fixture.Read<Task>("_appUpdateTask").WaitAsync(TimeSpan.FromSeconds(5));
        Assert.True(source.Token.IsCancellationRequested);
        Assert.Empty(fixture.Logger.Errors);
        Assert.False(service.ApplyAndRestart());
    }

    private sealed class PausedVersionSource(bool downloading) : IAppUpdateSource
    {
        public TaskCompletionSource Entered { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public CancellationToken Token { get; private set; }

        public async Task<AppUpdateRelease?> CheckAsync(CancellationToken cancellationToken)
        {
            if (!downloading) await PauseAsync(cancellationToken);
            return new AppUpdateRelease("1.0", new object());
        }

        public Task DownloadAsync(AppUpdateRelease release, IProgress<int> progress, CancellationToken cancellationToken) =>
            PauseAsync(cancellationToken);

        private Task PauseAsync(CancellationToken token)
        {
            Token = token;
            Entered.SetResult();
            return Task.Delay(Timeout.Infinite, token);
        }

        public void ApplyAndRestart(AppUpdateRelease release) => throw new NotSupportedException();
    }

    [Fact]
    public async Task ReadyAsync_RechecksWhileOpen_AndCancelsOnClose()
    {
        var source = new PausedSource(skipFirst: true);
        await using var fixture = await Fixture.CreateAsync(source);
        await fixture.InvokeAsync("ReadyAsync");
        try
        {
            await fixture.OnUiAsync(() => fixture.Read<DispatcherTimer>("_refreshTimer").Interval = TimeSpan.FromMilliseconds(10));
            await source.Entered.Task.WaitAsync(TimeSpan.FromSeconds(10));
            await fixture.DisposeHostAsync();
            await source.Cancelled.Task.WaitAsync(TimeSpan.FromSeconds(10));
            await fixture.Read<Task>("_refreshTask").WaitAsync(TimeSpan.FromSeconds(10));
            await fixture.RefreshAsync();

            Assert.Equal(2, source.Calls);
            Assert.Empty(fixture.Logger.Errors);
        }
        finally
        {
            source.Release.TrySetResult();
        }
    }

    [Fact]
    public async Task RefreshAsync_ReportsHistoryWriteFailure_AndAllowsRetry()
    {
        await using var fixture = await Fixture.CreateAsync(new FixedSource(), new FailingMergeWriter());

        await fixture.RefreshAsync();

        Assert.Equal("error", fixture.Read<AppStatusViewModel>("_status").Kind);
        Assert.IsType<IOException>(Assert.Single(fixture.Logger.Errors));
        Assert.Equal(Snapshot(moved: true).Id, (await fixture.Store.LoadCurrentAsync(CancellationToken.None))?.Id);

        await fixture.RefreshAsync();
        Assert.Equal("ready", fixture.Read<AppStatusViewModel>("_status").Kind);
    }

    private static CalendarSnapshot Snapshot(bool moved = false)
    {
        var item = new CalendarEvent("", new DateOnly(2026, moved ? 11 : 10, 1), null, "с октября", "Бакалея", "Маркировка", "Старт", "Описание", null);
        return CalendarSnapshot.Create(
            new DateTimeOffset(2026, 9, 5, moved ? 8 : 7, 0, 0, TimeSpan.Zero),
            new Uri("https://example.test/calendar"),
            [item with { Id = item.ComputeId() }]);
    }

    private sealed class RecordingSummaryFactory : IChangeSummaryFactory
    {
        public IReadOnlyList<string> SelectedGroups { get; private set; } = [];

        public ChangeSummaryResult Create(ChangeSet changes, int limit, DateOnly today,
            IReadOnlySet<string> selectedGroups, IReadOnlySet<EventCategory>? priorityCategories = null)
        {
            SelectedGroups = selectedGroups.ToArray();
            return new ChangeSummaryFactory().Create(changes, limit, today, selectedGroups, priorityCategories);
        }
    }

    private sealed class FixedSource : ICalendarSource
    {
        public bool Fail { get; set; }

        public Task<CalendarSnapshot> FetchAsync(CancellationToken cancellationToken) => Fail
            ? throw new HttpRequestException("offline")
            : Task.FromResult(Snapshot(moved: true));
    }

    private sealed class RejectingSource : ICalendarSource
    {
        public Task<CalendarSnapshot> FetchAsync(CancellationToken cancellationToken) =>
            Task.FromResult(CalendarSnapshot.Create(
                DateTimeOffset.UnixEpoch,
                new Uri("https://example.test/calendar"),
                []));
    }

    private sealed class PausedSource(bool skipFirst = false) : ICalendarSource
    {
        private int _calls;
        public int Calls => Volatile.Read(ref _calls);
        public TaskCompletionSource Entered { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Cancelled { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public async Task<CalendarSnapshot> FetchAsync(CancellationToken cancellationToken)
        {
            if (Interlocked.Increment(ref _calls) == 1 && skipFirst) return Snapshot(moved: true);
            Entered.TrySetResult();
            try
            {
                await Release.Task.WaitAsync(cancellationToken);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                Cancelled.TrySetResult();
                throw;
            }
            return Snapshot(moved: true);
        }
    }

    private sealed class FailingMergeWriter : IAtomicFileWriter
    {
        private readonly AtomicFileWriter _writer = new();
        private int _historyWrites;

        public Task WriteJsonAsync<T>(string destination, T value, CancellationToken cancellationToken)
        {
            // The update service already saved the batch; fail the host's subsequent history merge.
            if (value is ChangeHistory && ++_historyWrites == 2) throw new IOException("History write failed.");
            return _writer.WriteJsonAsync(destination, value, cancellationToken);
        }

        public Task WriteTextAsync(string destination, string value, CancellationToken cancellationToken) =>
            _writer.WriteTextAsync(destination, value, cancellationToken);
    }

    // Exercise the real host without starting WebView2, accessing the network or loading the user's profile.
    // Reflection stays in this fixture; the production API does not gain test-only initialization methods.
    private sealed class Fixture : IAsyncDisposable
    {
        private const BindingFlags PrivateInstance = BindingFlags.Instance | BindingFlags.NonPublic;
        private readonly string _root;
        private readonly Thread _thread;
        private readonly Dispatcher _dispatcher;
        private readonly AppBootstrapper _bootstrapper;

        private Fixture(string root, Thread thread, Dispatcher dispatcher, AppBootstrapper bootstrapper, CalendarStore store, RecordingLogger logger)
        {
            _root = root;
            _thread = thread;
            _dispatcher = dispatcher;
            _bootstrapper = bootstrapper;
            Store = store;
            Logger = logger;
        }

        public CalendarStore Store { get; }
        public AppPaths Paths => new(_root);
        public AppStateStore StateStore => new(Paths, new AtomicFileWriter());
        public ProductCatalogStore ProductStore => new(new AppPaths(_root), new AtomicFileWriter());
        public string ProductFile => new AppPaths(_root).ProductCatalogFile;
        public RecordingLogger Logger { get; }

        public static async Task<Fixture> CreateAsync(ICalendarSource source, IAtomicFileWriter? writer = null)
        {
            var root = Path.Combine(Path.GetTempPath(), "MarkingCalendar.Tests", Guid.NewGuid().ToString("N"));
            var paths = new AppPaths(root);
            var store = new CalendarStore(paths, new SnapshotValidator(), writer ?? new AtomicFileWriter());
            var logger = new RecordingLogger();
            await store.SaveValidatedAsync(Snapshot(), CancellationToken.None);
            var ready = new TaskCompletionSource<(Dispatcher Dispatcher, AppBootstrapper Bootstrapper)>(TaskCreationOptions.RunContinuationsAsynchronously);
            var thread = new Thread(() =>
            {
                try
                {
                    var window = new MainWindow(paths.BrowserDataDirectory);
                    var bootstrapper = new AppBootstrapper(window, logger);
                    void Set(string name, object value) => typeof(AppBootstrapper).GetField(name, PrivateInstance)!.SetValue(bootstrapper, value);
                    Set("_store", store);
                    Set("_snapshot", Snapshot());
                    Set("_state", AppState.Initial.WithChangeNotifications(false));
                    Set("_viewModelFactory", new AppViewModelFactory(new ChangeSummaryFactory(), TimeProvider.System));
                    Set("_updatePresentationPolicy", new UpdatePresentationPolicy(new ChangeSummaryFactory(), TimeProvider.System));
                    Set("_updateService", new CalendarUpdateService(source, store, new EventDiffEngine(), TimeProvider.System));
                    ready.SetResult((window.Dispatcher, bootstrapper));
                    Dispatcher.Run();
                }
                catch (Exception error)
                {
                    ready.TrySetException(error);
                }
            }) { IsBackground = true };
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
            // Thread start always completes or faults; the bound only covers cold WPF startup on CI.
            var initialized = await ready.Task.WaitAsync(TimeSpan.FromSeconds(60));
            return new Fixture(root, thread, initialized.Dispatcher, initialized.Bootstrapper, store, logger);
        }

        public T Read<T>(string name) => (T)typeof(AppBootstrapper).GetField(name, PrivateInstance)!.GetValue(_bootstrapper)!;

        public void Set(string name, object value) => typeof(AppBootstrapper).GetField(name, PrivateInstance)!.SetValue(_bootstrapper, value);

        public void Invoke(string method) => typeof(AppBootstrapper).GetMethod(method, PrivateInstance)!.Invoke(_bootstrapper, null);

        public Task RefreshAsync() => InvokeAsync("RefreshAsync", false);

        public Task SendStateAsync() => (Task)typeof(AppBootstrapper)
            .GetMethod("SendStateAsync", PrivateInstance)!.Invoke(_bootstrapper, null)!;

        public Task InvokeAsync(string method, params object[] arguments) => (Task)typeof(AppBootstrapper)
            .GetMethod(method, PrivateInstance)!.Invoke(_bootstrapper, [.. arguments, CancellationToken.None])!;

        public Task OnUiAsync(Action action) => _dispatcher.InvokeAsync(action).Task;

        public AppBootstrapper ReadHost() => _bootstrapper;

        public Task DisposeHostAsync() => OnUiAsync(_bootstrapper.Dispose);

        public async ValueTask DisposeAsync()
        {
            await DisposeHostAsync();
            if (typeof(AppBootstrapper).GetField("_refreshTask", PrivateInstance)?.GetValue(_bootstrapper) is Task pending)
            {
                await pending.WaitAsync(TimeSpan.FromSeconds(10));
            }
            _dispatcher.BeginInvokeShutdown(DispatcherPriority.Send);
            Assert.True(_thread.Join(TimeSpan.FromSeconds(10)));
            Directory.Delete(_root, recursive: true);
        }
    }

    private sealed class RecordingLogger : IAppLogger
    {
        public ConcurrentQueue<Exception> Errors { get; } = new();
        public ConcurrentQueue<string> Messages { get; } = new();
        public void Log(AppLogLevel level, string source, string message, Exception? exception = null)
        {
            Messages.Enqueue(message);
            if (exception is not null) Errors.Enqueue(exception);
        }
        public Task SaveRejectedJsonAsync(string source, string json, CancellationToken cancellationToken) => Task.CompletedTask;
    }
}
