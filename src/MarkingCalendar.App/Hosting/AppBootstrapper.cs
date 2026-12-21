using System.IO;
using System.Net.Http;
using System.Reflection;
using System.Globalization;
using System.Windows.Threading;
using MarkingCalendar.App.Web;
using MarkingCalendar.App.Updates;
using MarkingCalendar.Core.Changes;
using MarkingCalendar.Core.Events;
using MarkingCalendar.Core.Export;
using MarkingCalendar.Core.Groups;
using MarkingCalendar.Core.Snapshots;
using MarkingCalendar.Core.Products;
using MarkingCalendar.Infrastructure.Migration;
using MarkingCalendar.Infrastructure.Diagnostics;
using MarkingCalendar.Infrastructure.Source;
using MarkingCalendar.Infrastructure.Storage;
using MarkingCalendar.Infrastructure.Updates;

namespace MarkingCalendar.App.Hosting;

public sealed class AppBootstrapper(MainWindow window, IAppLogger logger) : IDisposable
{
    private static readonly CultureInfo RussianCulture = CultureInfo.GetCultureInfo("ru-RU");
    private readonly MainWindow _window = window ?? throw new ArgumentNullException(nameof(window));
    private readonly IAppLogger _logger = logger ?? throw new ArgumentNullException(nameof(logger));
    private readonly HttpClient _httpClient = new();
    private readonly HttpClient _productsHttpClient = new(new HttpClientHandler { AllowAutoRedirect = false });
    private CalendarStore? _store;
    private AppStateStore? _stateStore;
    private GroupMapStore? _groupMapStore;
    private ProductCatalogStore? _productCatalogStore;
    private ProductCatalogClient? _productCatalogClient;
    private CalendarUpdateService? _updateService;
    private AppUpdateService? _appUpdateService;
    private ChangeNotificationService? _changeNotificationService;
    private AppViewModelFactory? _viewModelFactory;
    private UpdatePresentationPolicy? _updatePresentationPolicy;
    private ChangeSummaryFactory? _summaryFactory;
    private EventDiffEngine? _diffEngine;
    private CalendarSnapshot? _snapshot;
    private CalendarSnapshot? _bundledSnapshot;
    private IReadOnlyList<SnapshotArchiveInfo> _archives = [];
    private SnapshotComparison? _comparison;
    private WpfClipboardService? _clipboardService;
    private bool _exportInProgress;
    private ChangeHistory _history = ChangeHistory.Empty;
    private ChangeHistory _publicHistory = ChangeHistory.Empty;
    private PublicHistoryClient? _publicHistoryClient;
    private GroupMap? _groupMap;
    private GroupMap? _bundledGroupMap;
    private readonly HashSet<string> _loggedGroupConflicts = new(StringComparer.Ordinal);
    private ProductCatalog? _productCatalog;
    private ProductCatalogViewModel? _products;
    private bool _hasDownloadedProducts;
    private DateTimeOffset? _productsCheckedAt;
    private AppState _state = AppState.Initial;
    private AppStatusViewModel _status = new("ready", "Сохранённые данные");
    private ChangeBatch? _notice;
    private IReadOnlyList<string> _noticeRelatedBatchIds = [];
    private ToastViewModel? _toast;
    private AppStatusViewModel? _fallbackStatus;
    private readonly HashSet<string> _notifiedBatchIds = new(StringComparer.Ordinal);
    private readonly CancellationTokenSource _refreshLifetime = new();
    private DispatcherTimer? _refreshTimer;
    private Task _refreshTask = Task.CompletedTask;
    private volatile bool _disposed;

    public async Task InitializeAsync(CancellationToken cancellationToken)
    {
        var paths = AppPaths.ForCurrentUser();
        var writer = new AtomicFileWriter();
        var normalizer = new EventNormalizer();
        _store = new CalendarStore(
            paths,
            new SnapshotValidator(),
            writer,
            timeProvider: TimeProvider.System,
            logger: _logger,
            maxHistoryBatches: 500);
        _stateStore = new AppStateStore(paths, writer);
        _groupMapStore = new GroupMapStore(paths, writer);
        _productCatalogStore = new ProductCatalogStore(paths, writer);
        var legacyDirectory = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "CHZ-MarkingCalendar");
        var importer = new LegacyCalendarImporter(legacyDirectory, paths, _store, normalizer, _logger);
        await importer.ImportOnceAsync(cancellationToken);

        _bundledSnapshot = await LoadBundledAsync(normalizer, cancellationToken);
        var bundledGroups = await LoadBundledGroupsAsync(cancellationToken);
        _bundledGroupMap = bundledGroups;
        try
        {
            _groupMap = NewerGroupMap(await _groupMapStore.LoadAsync(cancellationToken), bundledGroups);
        }
        catch (InvalidDataException error)
        {
            _logger.Log(AppLogLevel.Warning, "groups", "Сохранённая карта групп повреждена, используется встроенная.", error);
            _groupMap = bundledGroups;
        }
        await LoadProductsAsync(cancellationToken);
        var recovery = await new SnapshotRecoveryService(
            _store,
            _ => Task.FromResult(_bundledSnapshot ?? throw new InvalidOperationException("Встроенный снимок не загружен."))).ResolveAsync(cancellationToken);
        _snapshot = recovery.Snapshot;
        LogGroupMapConflicts();
        _fallbackStatus = recovery.Origin switch
        {
            SnapshotOrigin.Archive => new AppStatusViewModel(
                "ready",
                $"Открыта резервная копия от {FormatTime(recovery.Snapshot.RetrievedAt)}"),
            SnapshotOrigin.Bundled => new AppStatusViewModel("ready", "Открыта встроенная версия"),
            _ => null
        };
        if (_fallbackStatus is not null) _status = _fallbackStatus;

        _state = await _stateStore.LoadAsync(cancellationToken);
        _window.ApplyTitleBarTheme(_state.Theme);
        _history = await _store.LoadHistoryAsync(cancellationToken);
        if (_history.Batches.Count == 0)
        {
            var bundledHistory = await LoadBundledHistoryAsync(cancellationToken);
            if (bundledHistory.Batches.Count > 0)
            {
                _history = bundledHistory;
                await _store.SaveHistoryAsync(_history, cancellationToken);
                _state = _state.WithSeen(_history.Batches.Select(batch => batch.Id));
                await _stateStore.SaveAsync(_state, cancellationToken);
            }
        }
        await ApplyGroupRenamesAsync(cancellationToken);
        _publicHistory = new ChangeHistory(_history.Batches
            .Where(batch => batch.Source.Equals(ChangeBatchSources.Public, StringComparison.Ordinal))
            .ToArray());
        _publicHistoryClient = new PublicHistoryClient(
            _httpClient,
            new Uri(ProductInfo.PublicHistoryManifestUrl),
            ProductInfo.Version);
        _productCatalogClient = new ProductCatalogClient(_productsHttpClient, ProductInfo.Version);
        _archives = await BuildArchiveListAsync(cancellationToken);
        var summaryFactory = new ChangeSummaryFactory();
        var diffEngine = new EventDiffEngine();
        _summaryFactory = summaryFactory;
        _diffEngine = diffEngine;
        _viewModelFactory = new AppViewModelFactory(summaryFactory, TimeProvider.System);
        _updatePresentationPolicy = new UpdatePresentationPolicy(summaryFactory, TimeProvider.System);
        _updateService = new CalendarUpdateService(
            new MarkingCalendarClient(_httpClient, normalizer, TimeProvider.System, ProductInfo.Version, logger: _logger),
            _store,
            diffEngine,
            TimeProvider.System,
            _logger);
        _appUpdateService = new AppUpdateService(new VelopackUpdateSource(_logger), _logger);
        _appUpdateService.StateChanged += AppUpdateService_StateChanged;
        _changeNotificationService = new ChangeNotificationService();
        var clipboard = new WpfClipboardService();
        _clipboardService = clipboard;
        var router = new WebMessageRouter(
            new ShellExternalLauncher(),
            clipboard,
            cancellationToken => RefreshAsync(forceProducts: true, cancellationToken),
            OpenChangesAsync,
            DismissNoticeAsync,
            ReadyAsync,
            () => _appUpdateService.ApplyAndRestart(),
            () => ShellFolderLauncher.Open(paths.LogDirectory),
            _logger,
            MarkHistorySeenAsync,
            new WebPreferenceHandlers(
                SetGroupsAsync,
                SetThemeAsync,
                SetPublicHistoryAsync,
                HideGroupSuggestionAsync,
                SaveProfileAsync,
                SkipProfileAsync,
                SetChangeNotifications: SetChangeNotificationsAsync,
                SelectionChanged: revision => _selectionRevision = revision),
            CompareWithAsync,
            CopyBatchAsync,
            CopyNoticeAsync,
            CopyComparisonAsync,
            ExportCalendarAsync,
            _window.PrintCalendarAsync);
        await _window.InitializeBrowserAsync(router, ReportCommandFailureAsync, cancellationToken);
        _logger.Log(AppLogLevel.Info, "bootstrap", $"Приложение {ProductInfo.Version} готово к работе.");
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        if (_refreshTimer is not null)
        {
            _refreshTimer.Stop();
            _refreshTimer.Tick -= RefreshTimer_Tick;
        }
        _refreshLifetime.Cancel();
        if (_appUpdateService is not null)
        {
            _appUpdateService.StateChanged -= AppUpdateService_StateChanged;
            _appUpdateService.Dispose();
        }
        _changeNotificationService?.Dispose();
        _ = DisposeRefreshResourcesAsync();
    }

    private async Task DisposeRefreshResourcesAsync()
    {
        // Do not dispose the stores' semaphores while a cancelled check is still releasing them.
        await _refreshTask.ConfigureAwait(false);
        _updateService?.Dispose();
        _store?.Dispose();
        _httpClient.Dispose();
        _productsHttpClient.Dispose();
        _refreshLifetime.Dispose();
    }

    private async Task ReadyAsync(CancellationToken cancellationToken)
    {
        await UiDispatcher.InvokeAsync(_window.Dispatcher, () =>
        {
            if (_disposed) return Task.CompletedTask;
            if (_refreshTimer is null)
            {
                _refreshTimer = new DispatcherTimer(DispatcherPriority.Background, _window.Dispatcher)
                {
                    Interval = TimeSpan.FromHours(3)
                };
                _refreshTimer.Tick += RefreshTimer_Tick;
                _refreshTimer.Start();
            }
            return Task.CompletedTask;
        }).ConfigureAwait(false);
        if (!_disposed && _appUpdateService is not null)
        {
            _ = _appUpdateService.CheckAndDownloadAsync(cancellationToken);
        }
        await RefreshAsync(cancellationToken: cancellationToken).ConfigureAwait(false);
    }

    private async void RefreshTimer_Tick(object? sender, EventArgs e) =>
        await RefreshAsync(cancellationToken: CancellationToken.None);

    private Task RefreshAsync(bool forceProducts = false, CancellationToken cancellationToken = default) =>
        UiDispatcher.InvokeAsync(_window.Dispatcher, () =>
        {
            // Startup, the timer and the manual command share the entire refresh, not just the HTTP request.
            if (_disposed || !_refreshTask.IsCompleted) return Task.CompletedTask;
            _refreshTask = RefreshSafelyAsync(cancellationToken, forceProducts);
            return _refreshTask;
        });

    private async Task RefreshSafelyAsync(CancellationToken cancellationToken, bool forceProducts = false)
    {
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, _refreshLifetime.Token);
        try
        {
            var productsTask = RefreshProductsSafelyAsync(forceProducts, linked.Token);
            try
            {
                await RefreshCoreAsync(linked.Token).ConfigureAwait(false);
            }
            finally
            {
                await productsTask.ConfigureAwait(false);
            }
        }
        catch (OperationCanceledException) when (linked.IsCancellationRequested)
        {
            // Closing the application cancels its pending check without an error notification.
        }
        catch (Exception error)
        {
            _logger.Log(AppLogLevel.Error, "calendar-refresh", "Не удалось завершить проверку календаря.", error);
            _status = new AppStatusViewModel(
                "error",
                "Не удалось завершить проверку. Открыта сохранённая версия",
                FormatTime(DateTimeOffset.Now));
            try
            {
                await SendStateAsync().ConfigureAwait(false);
            }
            catch (Exception presentationError)
            {
                _logger.Log(AppLogLevel.Error, "calendar-refresh", "Не удалось показать результат проверки.", presentationError);
            }
        }
    }

    private async Task RefreshCoreAsync(CancellationToken cancellationToken)
    {
        if (_updateService is null || _store is null) return;
        _status = new AppStatusViewModel("checking", "Проверяем обновления…", _status.CheckedAt);
        await SendStateAsync().ConfigureAwait(false);
        await SyncPublicHistoryAsync(cancellationToken).ConfigureAwait(false);
        var previousRetrievedAt = _snapshot?.RetrievedAt;
        var result = await _updateService.CheckAsync(cancellationToken).ConfigureAwait(false);
        if (result.Snapshot is not null && result.Snapshot.Id != _snapshot?.Id) _comparison = null;
        _snapshot = result.Snapshot ?? _snapshot;
        LogGroupMapConflicts();
        var storedHistory = await _store.LoadHistoryAsync(cancellationToken).ConfigureAwait(false);
        _history = ChangeHistoryMerger.Merge(storedHistory, _publicHistory);
        await _store.SaveHistoryAsync(_history, cancellationToken).ConfigureAwait(false);
        _archives = await BuildArchiveListAsync(cancellationToken).ConfigureAwait(false);
        _toast = null;
        await ApplyGroupRenamesAsync(cancellationToken).ConfigureAwait(false);
        if (result.Status == CalendarUpdateStatus.Updated && result.Batch is not null && _updatePresentationPolicy is not null)
        {
            await _window.Dispatcher.InvokeAsync(() =>
            {
                var windowActive = _window.IsActive && _window.WindowState != System.Windows.WindowState.Minimized;
                var alreadyNotified = _notifiedBatchIds.Contains(result.Batch.Id);
                if (ChangeNotificationPolicy.ShouldShow(result.Batch, _state, windowActive, alreadyNotified))
                {
                    _notifiedBatchIds.Add(result.Batch.Id);
                    var batchId = result.Batch.Id;
                    var changeCount = result.Batch.Changes.Total + result.Batch.Changes.GroupTotal;
                    _changeNotificationService?.Show(changeCount, () => OpenChangeNotification(batchId));
                }
            }, DispatcherPriority.Normal, cancellationToken).Task.ConfigureAwait(false);
            var presentation = _updatePresentationPolicy.Evaluate(result.Batch, _state);
            _notice = presentation.Notice;
            _toast = presentation.Toast ?? _toast;
            _noticeRelatedBatchIds = previousRetrievedAt is null
                ? [result.Batch.Id]
                : _history.Batches
                    .Where(batch => batch.CheckedAt > previousRetrievedAt.Value)
                    .Select(batch => batch.Id)
                    .DefaultIfEmpty(result.Batch.Id)
                    .ToArray();
            if (presentation.MarkSeen && _stateStore is not null)
            {
                _state = _state.WithSeen([result.Batch.Id]);
                await _stateStore.SaveAsync(_state, cancellationToken).ConfigureAwait(false);
            }
        }
        _status = (result.Status switch
        {
            CalendarUpdateStatus.NoChanges => new AppStatusViewModel("ready", "Данные актуальны"),
            CalendarUpdateStatus.Updated => new AppStatusViewModel("updated", "Календарь обновлён"),
            CalendarUpdateStatus.Rejected => _fallbackStatus is null
                ? new AppStatusViewModel("error", "Обновление отклонено")
                : _fallbackStatus with { Kind = "error" },
            CalendarUpdateStatus.Failed => _fallbackStatus is null
                ? new AppStatusViewModel("error", "Не удалось обновить")
                : _fallbackStatus with { Kind = "error" },
            _ => new AppStatusViewModel("ready", result.UserMessage)
        }) with
        {
            CheckedAt = FormatTime(DateTimeOffset.Now)
        };
        if (result.Status is CalendarUpdateStatus.NoChanges or CalendarUpdateStatus.Updated)
        {
            _fallbackStatus = null;
        }
        await SendStateAsync().ConfigureAwait(false);
        _toast = null;
    }

    private async Task OpenChangesAsync(string batchId)
    {
        await DismissNoticeAsync(batchId, CancellationToken.None).ConfigureAwait(false);
    }

    private void OpenChangeNotification(string batchId)
    {
        _ = _window.Dispatcher.InvokeAsync(() =>
        {
            if (_window.WindowState == System.Windows.WindowState.Minimized)
            {
                _window.WindowState = System.Windows.WindowState.Normal;
            }
            _window.Show();
            _window.Activate();
            _window.PostOpenChanges(batchId);
        });
    }

    private async Task DismissNoticeAsync(string batchId, CancellationToken cancellationToken)
    {
        if (_stateStore is null || string.IsNullOrWhiteSpace(batchId)) return;
        _state = _state.WithSeen([batchId]);
        _notice = null;
        await _stateStore.SaveAsync(_state, cancellationToken).ConfigureAwait(false);
    }

    private Task SendStateAsync() => _window.Dispatcher.InvokeAsync(() =>
    {
        if (_disposed || _snapshot is null || _viewModelFactory is null) return Task.CompletedTask;
        var model = _viewModelFactory.Create(
            _snapshot,
            _history,
            _status,
            _notice,
            _state,
            _appUpdateService?.State,
            _toast,
            _archives,
            _comparison,
            _noticeRelatedBatchIds,
            _groupMap,
            _products,
            _bundledGroupMap) with { SelectionRevision = _selectionRevision };
        return _window.PostStateAsync(model);
    }).Task.Unwrap();

    private async Task ReportCommandFailureAsync(string message)
    {
        _toast = new ToastViewModel("error", message);
        await SendStateAsync().ConfigureAwait(false);
        _toast = null;
    }

    private async Task MarkHistorySeenAsync(CancellationToken cancellationToken)
    {
        if (_stateStore is null) return;
        _state = _state.WithSeen(_history.Batches.Select(batch => batch.Id));
        await _stateStore.SaveAsync(_state, cancellationToken).ConfigureAwait(false);
        await SendStateAsync().ConfigureAwait(false);
    }

    private int _selectionRevision;

    private async Task SetGroupsAsync(IReadOnlyList<string> groups, CancellationToken cancellationToken)
    {
        if (_stateStore is null) return;
        _state = _groupMap is null
            ? _state.WithGroups(groups)
            : _state.WithGroupPreferences(
                groups,
                GroupSelectionCalculator.CaptureOverrides(_groupMap, _state.SelectedSectors, groups, _state.ManualGroups));
        await _stateStore.SaveAsync(_state, cancellationToken).ConfigureAwait(false);
    }

    private async Task SaveProfileAsync(WebProfileSelection profile, CancellationToken cancellationToken)
    {
        if (_stateStore is null || _groupMap is null) return;
        var knownSectors = _groupMap.Sectors.Select(sector => sector.Id).ToHashSet(StringComparer.Ordinal);
        var sectors = profile.Sectors.Where(knownSectors.Contains).ToArray();
        var manual = profile.ManualGroups ?? GroupSelectionCalculator.CaptureOverrides(_groupMap, sectors, profile.Groups, _state.ManualGroups);
        var selected = GroupSelectionCalculator.Calculate(_groupMap, sectors, manual);
        _state = _state.WithProfile(profile.Roles, sectors, manual, selected);
        await _stateStore.SaveAsync(_state, cancellationToken).ConfigureAwait(false);
        await SendStateAsync().ConfigureAwait(false);
    }

    private async Task SkipProfileAsync(CancellationToken cancellationToken)
    {
        if (_stateStore is null) return;
        _state = _state.CompleteOnboarding();
        await _stateStore.SaveAsync(_state, cancellationToken).ConfigureAwait(false);
        await SendStateAsync().ConfigureAwait(false);
    }

    private async Task SetThemeAsync(string theme, CancellationToken cancellationToken)
    {
        if (_stateStore is null) return;
        _state = _state.WithTheme(theme);
        _window.ApplyTitleBarTheme(theme);
        await _stateStore.SaveAsync(_state, cancellationToken).ConfigureAwait(false);
    }

    private async Task SetPublicHistoryAsync(bool enabled, CancellationToken cancellationToken)
    {
        if (_stateStore is null) return;
        _state = _state.WithPublicHistory(enabled);
        await _stateStore.SaveAsync(_state, cancellationToken).ConfigureAwait(false);
        await SendStateAsync().ConfigureAwait(false);
    }

    private async Task SetChangeNotificationsAsync(bool enabled, CancellationToken cancellationToken)
    {
        if (_stateStore is null) return;
        _state = _state.WithChangeNotifications(enabled);
        await _stateStore.SaveAsync(_state, cancellationToken).ConfigureAwait(false);
        await SendStateAsync().ConfigureAwait(false);
    }

    private async Task HideGroupSuggestionAsync(string key, CancellationToken cancellationToken)
    {
        if (_stateStore is null) return;
        _state = _state.WithHiddenGroupSuggestions((_state.HiddenGroupSuggestions ?? []).Append(key));
        await _stateStore.SaveAsync(_state, cancellationToken).ConfigureAwait(false);
        await SendStateAsync().ConfigureAwait(false);
    }

    private async Task ApplyGroupRenamesAsync(CancellationToken cancellationToken)
    {
        if (_stateStore is null) return;
        var update = GroupSubscriptionUpdater.Apply(_state, _history.Batches);
        if (!update.StateChanged) return;
        var updatedState = update.State.WithSeen(update.AppliedRenames.Select(item => item.BatchId));
        await _stateStore.SaveAsync(updatedState, cancellationToken).ConfigureAwait(false);
        _state = updatedState;
        if (update.AppliedRenames.Count == 0) return;
        foreach (var applied in update.AppliedRenames)
        {
            var rename = applied.Rename;
            _logger.Log(AppLogLevel.Info, "groups", $"Настройки группы перенесены: «{rename.From}» → «{rename.To}».");
        }
        var latest = update.AppliedRenames[^1].Rename;
        _toast = new ToastViewModel("success", $"Группа «{latest.From}» переименована в «{latest.To}», настройки сохранены");
    }

    private async Task SyncPublicHistoryAsync(CancellationToken cancellationToken)
    {
        if (_publicHistoryClient is null
            || _store is null
            || _stateStore is null
            || _snapshot is null
            || !PublicHistorySyncPolicy.ShouldSync(_state, TimeProvider.System.GetUtcNow()))
        {
            return;
        }

        try
        {
            var result = await _publicHistoryClient.FetchAsync(cancellationToken).ConfigureAwait(false);
            if (_groupMapStore is not null)
            {
                await _groupMapStore.SaveAsync(result.Groups, cancellationToken).ConfigureAwait(false);
                _groupMap = result.Groups;
                LogGroupMapConflicts();
            }
            var local = await _store.LoadHistoryAsync(cancellationToken).ConfigureAwait(false);
            _publicHistory = result.History;
            _history = ChangeHistoryMerger.Merge(local, _publicHistory);
            await _store.SaveHistoryAsync(_history, cancellationToken).ConfigureAwait(false);
            await ApplyGroupRenamesAsync(cancellationToken).ConfigureAwait(false);
            var syncedAt = TimeProvider.System.GetUtcNow();
            _state = PublicHistorySyncPolicy.Apply(_state, _publicHistory, _snapshot.RetrievedAt, syncedAt);
            await _stateStore.SaveAsync(_state, cancellationToken).ConfigureAwait(false);
            await SendStateAsync().ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception error) when (error is PublicHistoryException or IOException or UnauthorizedAccessException)
        {
            _logger.Log(AppLogLevel.Warning, "public-history", "Не удалось обновить общую историю изменений.", error);
        }
    }

    private async Task RefreshProductsSafelyAsync(bool force, CancellationToken cancellationToken)
    {
        if (_productCatalogClient is null || _productCatalogStore is null || !_state.PublicHistoryEnabled) return;
        if (!force && _productsCheckedAt is { } checkedAt && TimeProvider.System.GetUtcNow() - checkedAt < TimeSpan.FromDays(1)) return;
        try
        {
            var catalog = await _productCatalogClient.FetchAsync(cancellationToken).ConfigureAwait(false);
            _productsCheckedAt = TimeProvider.System.GetUtcNow();
            if (catalog is null) return;
            var changed = _hasDownloadedProducts && _productCatalog?.Revision != catalog.Revision;
            await _productCatalogStore.SaveAsync(catalog, cancellationToken).ConfigureAwait(false);
            _productCatalog = catalog;
            _hasDownloadedProducts = true;
            _products = new ProductCatalogViewModel(catalog, "ready",
                changed ? "Обновлён перечень: доступна новая версия" : "Получена опубликованная версия справочника");
            await SendStateAsync().ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch (Exception error) when (error is ProductCatalogException or IOException or UnauthorizedAccessException)
        {
            _logger.Log(AppLogLevel.Warning, "products", "Не удалось обновить товарный справочник.", error);
            if (_productCatalog is not null)
            {
                _products = new ProductCatalogViewModel(_productCatalog, "error", "Не удалось проверить обновление. Показана сохранённая версия");
                await SendStateAsync().ConfigureAwait(false);
            }
        }
    }

    private async Task<bool> CompareWithAsync(string id, CancellationToken cancellationToken)
    {
        if (_store is null || _snapshot is null || _summaryFactory is null || _diffEngine is null) return false;
        var baseline = id.Equals("bundled", StringComparison.Ordinal)
            ? _bundledSnapshot
            : await _store.LoadArchiveAsync(id, cancellationToken).ConfigureAwait(false);
        if (baseline is null) return false;
        var selectedGroups = new HashSet<string>(_state.SelectedGroups, StringComparer.OrdinalIgnoreCase);
        var changes = _diffEngine.Compare(baseline.Events, _snapshot.Events);
        var summary = _summaryFactory.Create(
            changes,
            int.MaxValue,
            DateOnly.FromDateTime(TimeProvider.System.GetLocalNow().DateTime),
            selectedGroups,
            UserRoleCategories.For(_state.Roles));
        _comparison = new SnapshotComparison(baseline.RetrievedAt, summary);
        await SendStateAsync().ConfigureAwait(false);
        return true;
    }

    private Task<bool> CopyBatchAsync(string batchId, CancellationToken cancellationToken) =>
        CopyStoredBatchAsync(batchId, cancellationToken);

    private Task<bool> CopyNoticeAsync(string batchId, CancellationToken cancellationToken) =>
        CopyStoredBatchAsync(batchId, cancellationToken);

    private async Task<bool> CopyStoredBatchAsync(string batchId, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (_summaryFactory is null || _clipboardService is null) return false;
        var batch = _history.Batches.FirstOrDefault(item => item.Id.Equals(batchId, StringComparison.Ordinal));
        if (batch is null) return false;
        var selectedGroups = new HashSet<string>(_state.SelectedGroups, StringComparer.OrdinalIgnoreCase);
        var summary = _summaryFactory.Create(
            batch.Changes,
            int.MaxValue,
            DateOnly.FromDateTime(TimeProvider.System.GetLocalNow().DateTime),
            selectedGroups,
            UserRoleCategories.For(_state.Roles));
        _clipboardService.SetText(ChangeSummaryTextFormatter.Format(summary, batch.CheckedAt, selectedGroups));
        await ShowCopiedToastAsync().ConfigureAwait(false);
        return true;
    }

    private async Task<bool> CopyComparisonAsync(CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (_comparison is null || _snapshot is null || _clipboardService is null) return false;
        var selectedGroups = new HashSet<string>(_state.SelectedGroups, StringComparer.OrdinalIgnoreCase);
        _clipboardService.SetText(ChangeSummaryTextFormatter.Format(_comparison.Summary, _snapshot.RetrievedAt, selectedGroups));
        await ShowCopiedToastAsync().ConfigureAwait(false);
        return true;
    }

    private async Task<bool> ExportCalendarAsync(IReadOnlyList<string> eventIds, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var snapshot = _snapshot;
        if (snapshot is null || eventIds.Count == 0) return false;
        var byId = snapshot.Events.ToDictionary(item => item.Id, StringComparer.Ordinal);
        var events = new List<CalendarEvent>(eventIds.Count);
        foreach (var id in eventIds)
        {
            if (!byId.TryGetValue(id, out var item)) return false;
            events.Add(item);
        }

        return await _window.Dispatcher.InvokeAsync(async () =>
        {
            if (_exportInProgress) return false;
            _exportInProgress = true;
            try
            {
                var dialog = new Microsoft.Win32.SaveFileDialog
                {
                    AddExtension = true,
                    DefaultExt = ".ics",
                    Filter = "Календарь iCalendar (*.ics)|*.ics",
                    FileName = $"marking-calendar-{DateOnly.FromDateTime(TimeProvider.System.GetLocalNow().DateTime):yyyy-MM-dd}.ics"
                };
                if (dialog.ShowDialog(_window) != true) return true;
                var writer = new AtomicFileWriter();
                var identities = await new CalendarExportStore(AppPaths.ForCurrentUser(), writer)
                    .ResolveAsync(snapshot.Events, cancellationToken);
                var content = new IcsCalendarWriter(ProductInfo.Name, ProductInfo.Version, TimeProvider.System).Write(events, identities);
                await writer.WriteTextAsync(dialog.FileName, content, cancellationToken);
                return true;
            }
            finally
            {
                _exportInProgress = false;
            }
        }).Task.Unwrap().ConfigureAwait(false);
    }

    private async Task ShowCopiedToastAsync()
    {
        _toast = new ToastViewModel("success", "Сводка скопирована");
        await SendStateAsync().ConfigureAwait(false);
        _toast = null;
    }

    private async Task<IReadOnlyList<SnapshotArchiveInfo>> BuildArchiveListAsync(CancellationToken cancellationToken)
    {
        IReadOnlyList<SnapshotArchiveInfo> stored = _store is null
            ? []
            : await _store.ListArchivesAsync(cancellationToken).ConfigureAwait(false);
        return _bundledSnapshot is null
            ? stored
            : stored.Append(new SnapshotArchiveInfo("bundled", _bundledSnapshot.RetrievedAt)).ToArray();
    }

    private void AppUpdateService_StateChanged(object? sender, AppUpdateState state)
    {
        _ = SendStateAsync();
    }

    private async Task<CalendarSnapshot> LoadBundledAsync(
        IEventNormalizer normalizer,
        CancellationToken cancellationToken)
    {
        await using var stream = Assembly.GetExecutingAssembly()
            .GetManifestResourceStream("MarkingCalendar.Resources.bundled-source.json")
            ?? throw new FileNotFoundException("Встроенный снимок календаря не найден.");
        await using var metadata = Assembly.GetExecutingAssembly()
            .GetManifestResourceStream("MarkingCalendar.Resources.bundled-metadata.json")
            ?? throw new FileNotFoundException("Метаданные встроенного снимка календаря не найдены.");
        return await new BundledSnapshotLoader(normalizer, _logger).LoadAsync(
            stream,
            metadata,
            cancellationToken).ConfigureAwait(false);
    }

    private static async Task<ChangeHistory> LoadBundledHistoryAsync(CancellationToken cancellationToken)
    {
        await using var stream = Assembly.GetExecutingAssembly()
            .GetManifestResourceStream("MarkingCalendar.Resources.bundled-history.json")
            ?? throw new FileNotFoundException("Встроенная история изменений календаря не найдена.");
        return await BundledSnapshotLoader.LoadHistoryAsync(stream, cancellationToken).ConfigureAwait(false);
    }

    private static async Task<GroupMap> LoadBundledGroupsAsync(CancellationToken cancellationToken)
    {
        await using var stream = Assembly.GetExecutingAssembly()
            .GetManifestResourceStream("MarkingCalendar.Resources.bundled-groups.json")
            ?? throw new FileNotFoundException("Встроенная карта товарных групп не найдена.");
        return await BundledSnapshotLoader.LoadGroupsAsync(stream, cancellationToken).ConfigureAwait(false);
    }

    private async Task LoadProductsAsync(CancellationToken cancellationToken)
    {
        var bundled = await LoadBundledProductsAsync(cancellationToken);
        try
        {
            var saved = await _productCatalogStore!.LoadAsync(cancellationToken);
            _productCatalog = saved ?? bundled;
            _hasDownloadedProducts = saved is not null;
        }
        catch (Exception error) when (error is InvalidDataException or IOException or UnauthorizedAccessException)
        {
            _logger.Log(AppLogLevel.Warning, "products", "Сохранённый товарный справочник недоступен, используется встроенный.", error);
            _productCatalog = bundled;
        }
        if (_productCatalog is not null) _products = new ProductCatalogViewModel(_productCatalog, "cached", "Показана сохранённая версия");
    }

    private async Task<ProductCatalog?> LoadBundledProductsAsync(CancellationToken cancellationToken)
    {
        try
        {
            await using var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("MarkingCalendar.Resources.bundled-products.json");
            if (stream is null) return null;
            var catalog = await System.Text.Json.JsonSerializer.DeserializeAsync<ProductCatalog>(stream, JsonDefaults.Options, cancellationToken).ConfigureAwait(false);
            ProductCatalogValidator.EnsureValid(catalog);
            return catalog;
        }
        catch (Exception error) when (error is System.Text.Json.JsonException or ProductCatalogValidationException or IOException)
        {
            _logger.Log(AppLogLevel.Warning, "products", "Встроенный товарный справочник недоступен.", error);
            return null;
        }
    }

    private static string FormatTime(DateTimeOffset time) => time.ToString("dd.MM.yyyy, HH:mm", RussianCulture);

    // A map saved from the public history can be older than the one bundled with a fresh release.
    private static GroupMap NewerGroupMap(GroupMap? saved, GroupMap bundled) =>
        saved is not null && string.CompareOrdinal(saved.UpdatedAt, bundled.UpdatedAt) >= 0 ? saved : bundled;

    private void LogGroupMapConflicts()
    {
        if (_groupMap is null || _snapshot is null) return;
        foreach (var match in GroupMapMatcher.Match(_groupMap, _snapshot.Events).Matches.Where(item => item.NameConflict))
        {
            if (!_loggedGroupConflicts.Add($"{match.SnapshotGroup} → {match.Entry.Name}")) continue;
            _logger.Log(
                AppLogLevel.Warning,
                "groups",
                $"Группа «{match.SnapshotGroup}» сопоставлена по ссылке с записью карты «{match.Entry.Name}».");
        }
    }
}
