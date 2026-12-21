using System.Reflection;
using System.Collections.Concurrent;
using System.Windows.Threading;
using MarkingCalendar.App.Hosting;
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
    [InlineData(true, "Открыта встроенная версия")]
    [InlineData(false, "Открыта резервная копия от 02.09.2026, 10:00")]
    public async Task RefreshAsync_FailedOrRejectedUpdateWithFallbackReportsErrorAndKeepsFallbackMessage(
        bool sourceFails,
        string fallbackMessage)
    {
        ICalendarSource source = sourceFails ? new FixedSource { Fail = true } : new RejectingSource();
        await using var fixture = await Fixture.CreateAsync(source);
        var fallback = new AppStatusViewModel("ready", fallbackMessage);
        fixture.Set("_fallbackStatus", fallback);
        fixture.Set("_status", fallback);

        await fixture.RefreshAsync();

        var failed = fixture.Read<AppStatusViewModel>("_status");
        Assert.Equal("error", failed.Kind);
        Assert.Equal(fallbackMessage, failed.Message);
        Assert.NotNull(failed.CheckedAt);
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
        var date = new DateOnly(2026, moved ? 11 : 10, 1);
        return CalendarSnapshot.Create(
            new DateTimeOffset(2026, 9, 5, moved ? 8 : 7, 0, 0, TimeSpan.Zero),
            new Uri("https://example.test/calendar"),
            [new CalendarEvent(moved ? "moved" : "original", date, null, "с октября", "Бакалея", "Маркировка", "Старт", "Описание", null)]);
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
        public AppStateStore StateStore => new(new AppPaths(_root), new AtomicFileWriter());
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
