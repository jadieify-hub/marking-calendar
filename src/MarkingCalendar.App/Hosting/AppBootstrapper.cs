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
    private volatile AppState _state = AppState.Initial;
    private readonly SemaphoreSlim _stateGate = new(1, 1);
    private AppStatusViewModel _status = new("ready", "Сохранённые данные");
    private ChangeBatch? _notice;
    private IReadOnlyList<string> _noticeRelatedBatchIds = [];
    private ToastViewModel? _toast;
    private volatile bool _checkingProducts;
    private readonly HashSet<string> _notifiedBatchIds = new(StringComparer.Ordinal);
    private readonly CancellationTokenSource _refreshLifetime = new();
    private DispatcherTimer? _refreshTimer;
    private Task _refreshTask = Task.CompletedTask;
    private Task _appUpdateTask = Task.CompletedTask;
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
        _status = _status with
        {
            Source = recovery.Origin switch
            {
                SnapshotOrigin.Archive => "Резервная копия",
                SnapshotOrigin.Bundled => "Встроенная версия",
                _ => "Сохранённая копия"
            }
        };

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
                await UpdateStateAsync(state => state.WithSeen(_history.Batches.Select(batch => batch.Id)), cancellationToken);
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
                SelectionChanged: revision => _requestedSelectionRevision = revision),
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
        }
        _changeNotificationService?.Dispose();
        _ = DisposeRefreshResourcesAsync();
    }

    private async Task DisposeRefreshResourcesAsync()
    {
        // Do not dispose the stores' semaphores while a cancelled check is still releasing them.
        await Task.WhenAll(_refreshTask, _appUpdateTask).ConfigureAwait(false);
        _appUpdateService?.Dispose();
        await FlushStateAsync().ConfigureAwait(false);
        _stateGate.Dispose();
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
            if (_appUpdateService is not null && _appUpdateTask.IsCompleted)
                _appUpdateTask = CheckAppUpdateSafelyAsync(_appUpdateService, cancellationToken);
            return Task.CompletedTask;
        }).ConfigureAwait(false);
        await RefreshAsync(cancellationToken: cancellationToken).ConfigureAwait(false);
    }

    private async Task CheckAppUpdateSafelyAsync(AppUpdateService service, CancellationToken cancellationToken)
    {
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, _refreshLifetime.Token);
        try
        {
            await service.CheckAndDownloadAsync(linked.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (linked.IsCancellationRequested)
        {
            // Закрытие окна отменяет проверку и загрузку.
        }
        catch (Exception error)
        {
            _logger.Log(AppLogLevel.Error, "app-update", "Проверка версии прервана.", error);
        }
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
            _status = _status with { Kind = "checking", Message = "Проверяем календарь…", CheckedAt = null };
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
                "Не удалось завершить проверку",
                FormatTime(DateTimeOffset.Now), _status.Source);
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
                    var changeCount = result.Batch.Changes.TotalIncludingGroups;
                    _changeNotificationService?.Show(changeCount, () => OpenChangeNotification(batchId));
                }
            }, DispatcherPriority.Normal, cancellationToken).Task.ConfigureAwait(false);
            var presentation = _updatePresentationPolicy.Evaluate(result.Batch, CalendarState);
            _notice = presentation.Notice;
            _toast = presentation.Toast ?? _toast;
            _noticeRelatedBatchIds = previousRetrievedAt is null
                ? [result.Batch.Id]
                : _history.Batches
                    .Where(batch => batch.CheckedAt > previousRetrievedAt.Value)
                    .Select(batch => batch.Id)
                    .DefaultIfEmpty(result.Batch.Id)
                    .ToArray();
        }
        var (kind, message) = result.Status switch
        {
            CalendarUpdateStatus.NoChanges => ("ready", "Без изменений"),
            CalendarUpdateStatus.Updated => ("updated", "Календарь обновлён"),
            CalendarUpdateStatus.Rejected => ("error", result.UserMessage),
            _ => ("error", result.DiagnosticError switch
            {
                CalendarSourceException { Code: CalendarSourceError.InvalidPayload } => "Не удалось прочитать ответ ЧЗ",
                CalendarSourceException or HttpRequestException => "Источник недоступен",
                IOException or UnauthorizedAccessException => "Ошибка работы с файлами",
                _ => "Не удалось обновить календарь"
            })
        };
        var source = result.Status is CalendarUpdateStatus.Updated or CalendarUpdateStatus.NoChanges
            ? "Честный ЗНАК" : _status.Source == "Честный ЗНАК" ? "Сохранённая копия" : _status.Source;
        _status = new AppStatusViewModel(kind, message, FormatTime(DateTimeOffset.Now), source);
        await SendStateAsync().ConfigureAwait(false);
        _toast = null;
    }

    private Task OpenChangesAsync(string batchId)
    {
        // The view reports the batches actually displayed, including replacements from public history.
        if (_notice?.Id == batchId) _notice = null;
        return Task.CompletedTask;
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

    private Task DismissNoticeAsync(string batchId, CancellationToken cancellationToken)
    {
        if (_notice is not { } notice || notice.Id != batchId) return Task.CompletedTask;
        _notice = null;
        return notice.Changes.TotalIncludingGroups <= AppViewModelFactory.NoticeLimit
            ? MarkHistorySeenAsync([batchId], cancellationToken)
            : Task.CompletedTask;
    }

    private Task SendStateAsync() => _window.Dispatcher.InvokeAsync(() =>
    {
        if (_disposed || _snapshot is null || _viewModelFactory is null) return Task.CompletedTask;
        var model = _viewModelFactory.Create(
            _snapshot,
            _history,
            _status with { ProductsChecking = _checkingProducts },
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

    private async Task UpdateStateAsync(Func<AppState, AppState> change, CancellationToken cancellationToken, int? revision = null)
    {
        if (_stateStore is null || _disposed) return;
        await _stateGate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            var next = change(_state);
            if (!ReferenceEquals(next, _state))
            {
                await _stateStore.SaveAsync(next, cancellationToken).ConfigureAwait(false);
                _state = next;
            }
            if (revision.HasValue) _selectionRevision = revision.Value;
        }
        finally
        {
            _stateGate.Release();
        }
    }

    public async Task FlushStateAsync()
    {
        await _stateGate.WaitAsync().ConfigureAwait(false);
        _stateGate.Release();
    }

    private async Task MarkHistorySeenAsync(IReadOnlyList<string> batchIds, CancellationToken cancellationToken)
    {
        var known = _history.Batches.Select(batch => batch.Id).Intersect(batchIds, StringComparer.Ordinal).ToArray();
        if (known.Length == 0) return;
        await UpdateStateAsync(state => state.WithSeen(known), cancellationToken).ConfigureAwait(false);
        await SendStateAsync().ConfigureAwait(false);
    }

    private int _requestedSelectionRevision;
    private volatile int _selectionRevision;

    private GroupSelection? Selection => _groupMap is null || _snapshot is null ? null : new GroupSelection(_groupMap, _snapshot.Events);
    private AppState CalendarState => Selection?.ForCalendar(_state) ?? _state;

    private async Task SetGroupsAsync(IReadOnlyList<string> groups, CancellationToken cancellationToken)
    {
        var before = _state;
        await UpdateStateAsync(current =>
        {
            var selection = Selection;
            var state = selection?.ForCalendar(current) ?? current;
            var visible = (_snapshot?.Events ?? []).Select(item => GroupKey.Normalize(item.Group)).ToHashSet(StringComparer.Ordinal);
            var requested = ApplyQueuedRenames(before.WithGroups(groups), current);
            var desired = requested.SelectedGroups.Concat(state.SelectedGroups.Where(key => !visible.Contains(key))).ToArray();
            return selection is null
                ? state.WithGroups(desired)
                : selection.ForProfile(state.WithGroupPreferences(desired,
                    GroupSelectionCalculator.CaptureOverrides(selection.Map, state.SelectedSectors, desired, state.ManualGroups)));
        }, cancellationToken, _requestedSelectionRevision).ConfigureAwait(false);
        await SendStateAsync().ConfigureAwait(false);
    }

    private AppState ApplyQueuedRenames(AppState request, AppState current)
    {
        if (request.ProcessedGroupRenameBatchIds.Count == current.ProcessedGroupRenameBatchIds.Count) return request;
        return GroupSubscriptionUpdater.Apply(request, _history.Batches).State;
    }

    private async Task SaveProfileAsync(WebProfileSelection profile, CancellationToken cancellationToken)
    {
        var before = _state;
        await UpdateStateAsync(current =>
        {
            var selection = Selection ?? throw new InvalidOperationException("Не загружена карта товарных групп.");
            var map = selection.Map;
            var knownSectors = map.Sectors.Select(sector => sector.Id).ToHashSet(StringComparer.Ordinal);
            var sectors = profile.Sectors.Where(knownSectors.Contains).ToArray();
            var state = selection.ForCalendar(current);
            var requested = ApplyQueuedRenames(before.WithGroupPreferences(profile.Groups, profile.ManualGroups ?? before.ManualGroups), current);
            var manual = profile.ManualGroups is null
                ? GroupSelectionCalculator.CaptureOverrides(map, sectors, requested.SelectedGroups, state.ManualGroups)
                : selection.ForCalendar(requested).ManualGroups;
            var selected = GroupSelectionCalculator.Calculate(map, sectors, manual);
            var known = map.Groups.Select(group => GroupKey.Normalize(group.Name)).ToHashSet(StringComparer.Ordinal);
            var absent = state.SelectedGroups.Where(key => !known.Contains(key) && !manual.ContainsKey(key));
            return selection.ForProfile(state.WithProfile(profile.Roles, sectors, manual, selected.Concat(absent)));
        }, cancellationToken, _requestedSelectionRevision).ConfigureAwait(false);
        await SendStateAsync().ConfigureAwait(false);
    }

    private async Task SkipProfileAsync(CancellationToken cancellationToken)
    {
        await UpdateStateAsync(state => state.CompleteOnboarding(), cancellationToken).ConfigureAwait(false);
        await SendStateAsync().ConfigureAwait(false);
    }

    private async Task SetThemeAsync(string theme, CancellationToken cancellationToken)
    {
        await UpdateStateAsync(state => state.WithTheme(theme), cancellationToken).ConfigureAwait(false);
        _window.ApplyTitleBarTheme(_state.Theme);
        await SendStateAsync().ConfigureAwait(false);
    }

    private async Task SetPublicHistoryAsync(bool enabled, CancellationToken cancellationToken)
    {
        await UpdateStateAsync(state => state.WithPublicHistory(enabled), cancellationToken).ConfigureAwait(false);
        await SendStateAsync().ConfigureAwait(false);
    }

    private async Task SetChangeNotificationsAsync(bool enabled, CancellationToken cancellationToken)
    {
        await UpdateStateAsync(state => state.WithChangeNotifications(enabled), cancellationToken).ConfigureAwait(false);
        await SendStateAsync().ConfigureAwait(false);
    }

    private async Task HideGroupSuggestionAsync(string key, CancellationToken cancellationToken)
    {
        await UpdateStateAsync(state => state.WithHiddenGroupSuggestions((state.HiddenGroupSuggestions ?? []).Append(key)),
            cancellationToken).ConfigureAwait(false);
        await SendStateAsync().ConfigureAwait(false);
    }

    private async Task ApplyGroupRenamesAsync(CancellationToken cancellationToken)
    {
        GroupSubscriptionUpdateResult? update = null;
        await UpdateStateAsync(state =>
        {
            update = GroupSubscriptionUpdater.Apply(state, _history.Batches);
            return update.StateChanged ? update.State : state;
        }, cancellationToken).ConfigureAwait(false);
        if (update is null || update.AppliedRenames.Count == 0) return;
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
            if (_groupMapStore is not null && ReferenceEquals(NewerGroupMap(_groupMap, result.Groups), result.Groups))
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
            await UpdateStateAsync(state => PublicHistorySyncPolicy.Apply(state, _publicHistory, _snapshot.RetrievedAt, syncedAt),
                cancellationToken).ConfigureAwait(false);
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
        _checkingProducts = true;
        try
        {
            var catalog = await _productCatalogClient.FetchAsync(cancellationToken).ConfigureAwait(false);
            if (catalog is null)
            {
                if (_productCatalog is not null)
                    _products = new ProductCatalogViewModel(_productCatalog, "error", $"Перечни не опубликованы. {ProductSource}");
                return;
            }
            var changed = _hasDownloadedProducts && _productCatalog?.Revision != catalog.Revision;
            await _productCatalogStore.SaveAsync(catalog, cancellationToken).ConfigureAwait(false);
            _productsCheckedAt = TimeProvider.System.GetUtcNow();
            _productCatalog = catalog;
            _hasDownloadedProducts = true;
            _products = new ProductCatalogViewModel(catalog, "ready",
                changed ? "Перечни обновлены" : "Получена опубликованная версия справочника");
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch (Exception error) when (error is ProductCatalogException or IOException or UnauthorizedAccessException)
        {
            _logger.Log(AppLogLevel.Warning, "products", "Не удалось обновить товарный справочник.", error);
            if (_productCatalog is not null)
                _products = new ProductCatalogViewModel(_productCatalog, "error", $"Не удалось обновить перечни. {ProductSource}");
        }
        finally
        {
            _checkingProducts = false;
            if (!cancellationToken.IsCancellationRequested)
                await SendStateAsync().ConfigureAwait(false);
        }
    }

    private string ProductSource => _hasDownloadedProducts ? "Показана сохранённая версия" : "Показана встроенная версия";

    private async Task<bool> CompareWithAsync(string id, CancellationToken cancellationToken)
    {
        if (_store is null || _snapshot is null || _summaryFactory is null || _diffEngine is null) return false;
        var baseline = id.Equals("bundled", StringComparison.Ordinal)
            ? _bundledSnapshot
            : await _store.LoadArchiveAsync(id, cancellationToken).ConfigureAwait(false);
        if (baseline is null) return false;
        var selectedGroups = new HashSet<string>(CalendarState.SelectedGroups, StringComparer.OrdinalIgnoreCase);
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

    private Task<bool> CopyBatchAsync(string batchId, bool mineOnly, CancellationToken cancellationToken) =>
        CopySummaryAsync(_history.Batches.FirstOrDefault(item => item.Id == batchId), cancellationToken, mineOnly);

    private Task<bool> CopyNoticeAsync(string batchId, CancellationToken cancellationToken) =>
        _notice is { } notice && notice.Id == batchId
            ? CopySummaryAsync(notice, cancellationToken)
            : CopyBatchAsync(batchId, false, cancellationToken);

    private Task<bool> CopySummaryAsync(ChangeBatch? batch, CancellationToken cancellationToken, bool mineOnly = false)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (batch is null || _viewModelFactory is null || _clipboardService is null) return Task.FromResult(false);
        var selectedGroups = CalendarState.SelectedGroups.ToHashSet(StringComparer.Ordinal);
        var summary = _viewModelFactory.HistorySummary(_history, batch, selectedGroups, UserRoleCategories.For(_state.Roles));
        if (mineOnly && summary.MineCount == 0) return Task.FromResult(false);
        _clipboardService.SetText(ChangeSummaryTextFormatter.FormatForClipboard(summary, _viewModelFactory.LocalTime(batch.CheckedAt), selectedGroups, mineOnly));
        return Task.FromResult(true);
    }

    private Task<bool> CopyComparisonAsync(CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (_comparison is null || _snapshot is null || _clipboardService is null || _viewModelFactory is null) return Task.FromResult(false);
        var selectedGroups = new HashSet<string>(CalendarState.SelectedGroups, StringComparer.OrdinalIgnoreCase);
        _clipboardService.SetText(ChangeSummaryTextFormatter.FormatForClipboard(_comparison.Summary, _viewModelFactory.LocalTime(_snapshot.RetrievedAt), selectedGroups));
        return Task.FromResult(true);
    }

    private async Task<WebCommandResult> ExportCalendarAsync(IReadOnlyList<string> eventIds, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var snapshot = _snapshot;
        if (snapshot is null || eventIds.Count == 0) return WebCommandResult.Rejected;
        var byId = snapshot.Events.ToDictionary(item => item.Id, StringComparer.Ordinal);
        var events = new List<CalendarEvent>(eventIds.Count);
        foreach (var id in eventIds)
        {
            if (!byId.TryGetValue(id, out var item)) return WebCommandResult.Rejected;
            events.Add(item);
        }

        return await _window.Dispatcher.InvokeAsync(async () =>
        {
            if (_exportInProgress) return WebCommandResult.Rejected;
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
                if (dialog.ShowDialog(_window) != true) return WebCommandResult.Handled;
                var writer = new AtomicFileWriter();
                var identities = await new CalendarExportStore(AppPaths.ForCurrentUser(), writer)
                    .ResolveAsync(snapshot.Events, cancellationToken);
                var content = new IcsCalendarWriter(ProductInfo.Name, ProductInfo.Version, TimeProvider.System).Write(events, identities);
                await writer.WriteTextAsync(dialog.FileName, content, cancellationToken);
                return WebCommandResult.Saved(dialog.FileName);
            }
            finally
            {
                _exportInProgress = false;
            }
        }).Task.Unwrap().ConfigureAwait(false);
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
        if (_productCatalog is not null) _products = new ProductCatalogViewModel(_productCatalog, "cached", ProductSource);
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
