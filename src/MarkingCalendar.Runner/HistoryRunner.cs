using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using MarkingCalendar.Core.Changes;
using MarkingCalendar.Core.Snapshots;
using MarkingCalendar.Infrastructure.Source;
using MarkingCalendar.Infrastructure.Storage;

namespace MarkingCalendar.Runner;

public enum HistoryRunnerExitCode
{
    Success = 0,
    Rejected = 2,
    NetworkError = 3,
    WriteError = 4
}

public sealed record HistoryCheckOptions(string DataDirectory, bool DryRun = false, bool AcceptAnomaly = false);

public sealed record HistoryRunResult(HistoryRunnerExitCode ExitCode, string Output);

public sealed class HistoryRunner(
    IRawCalendarSource source,
    CalendarSnapshot bundledSnapshot,
    ISnapshotValidator validator,
    IEventDiffEngine diffEngine,
    IAtomicFileWriter writer,
    TimeProvider timeProvider)
{
    private static readonly Uri ChangelogUrl = new("https://github.com/jadieify-hub/marking-calendar/blob/data/CHANGELOG.md");
    private static readonly TimeSpan MoscowOffset = TimeSpan.FromHours(3);
    private readonly IRawCalendarSource _source = source ?? throw new ArgumentNullException(nameof(source));
    private readonly CalendarSnapshot _bundledSnapshot = bundledSnapshot ?? throw new ArgumentNullException(nameof(bundledSnapshot));
    private readonly ISnapshotValidator _validator = validator ?? throw new ArgumentNullException(nameof(validator));
    private readonly IEventDiffEngine _diffEngine = diffEngine ?? throw new ArgumentNullException(nameof(diffEngine));
    private readonly IAtomicFileWriter _writer = writer ?? throw new ArgumentNullException(nameof(writer));
    private readonly TimeProvider _timeProvider = timeProvider ?? throw new ArgumentNullException(nameof(timeProvider));

    public async Task<HistoryRunResult> CheckAsync(HistoryCheckOptions options, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(options);
        ArgumentException.ThrowIfNullOrWhiteSpace(options.DataDirectory);
        var paths = new AppPaths(options.DataDirectory, AppStorageLayout.Flat);

        try
        {
            using var store = CreateStore(paths, _validator);
            var storedBaseline = await store.LoadCurrentAsync(cancellationToken, readOnly: true).ConfigureAwait(false);
            var baseline = storedBaseline ?? _bundledSnapshot;
            var history = await store.LoadHistoryAsync(cancellationToken, readOnly: true).ConfigureAwait(false);
            var manifest = await ReadManifestAsync(paths, cancellationToken).ConfigureAwait(false);
            if (!File.Exists(paths.ChangeHistoryFile) && manifest.Value?.BatchCount > 0)
                throw new InvalidDataException("Отсутствует непустая история из манифеста.");
            if (storedBaseline is null && !options.DryRun)
            {
                var seeded = await store.SaveValidatedAsync(_bundledSnapshot, cancellationToken).ConfigureAwait(false);
                if (!seeded.Saved)
                {
                    return new HistoryRunResult(HistoryRunnerExitCode.Rejected, FormatRejected(seeded.Validation));
                }
            }

            var payload = await _source.FetchWithRawAsync(cancellationToken).ConfigureAwait(false);
            var validation = _validator.Validate(payload.Snapshot, baseline);
            var anomalyAccepted = options.AcceptAnomaly
                && validation.Errors.Count > 0
                && validation.Errors.All(error => error.Code == SnapshotValidationErrorCode.AnomalousCount);

            if (!validation.IsValid && !anomalyAccepted)
            {
                if (!options.DryRun)
                {
                    await WriteRejectedAsync(paths, payload.RawJson, cancellationToken).ConfigureAwait(false);
                }

                return new HistoryRunResult(HistoryRunnerExitCode.Rejected, FormatRejected(validation));
            }

            var changes = baseline.Id == payload.Snapshot.Id
                ? ChangeSet.Empty
                : _diffEngine.Compare(baseline.Events, payload.Snapshot.Events);
            var batchId = changes.HasChanges
                ? ChangeBatchIdFactory.FromSnapshots(baseline.Id, payload.Snapshot.Id, history)
                : null;
            var batch = batchId is null
                ? null
                : new ChangeBatch(
                    batchId,
                    _timeProvider.GetUtcNow(),
                    changes,
                    baseline.Id,
                    payload.Snapshot.Id,
                    ChangeBatchSources.Public);

            if (options.DryRun)
            {
                return new HistoryRunResult(
                    HistoryRunnerExitCode.Success,
                    batchId is null ? "DRY_RUN UNCHANGED" : $"DRY_RUN CHANGED={batchId}");
            }

            if (baseline.Id != payload.Snapshot.Id)
            {
                using var acceptingStore = anomalyAccepted
                    ? CreateStore(paths, new CountAnomalyAcceptingValidator(_validator))
                    : null;
                var targetStore = acceptingStore ?? store;
                var saved = await targetStore.SaveUpdateAsync(
                    payload.Snapshot,
                    batch,
                    cancellationToken).ConfigureAwait(false);
                if (!saved.Saved)
                {
                    await WriteRejectedAsync(paths, payload.RawJson, cancellationToken).ConfigureAwait(false);
                    return new HistoryRunResult(HistoryRunnerExitCode.Rejected, FormatRejected(saved.Validation));
                }
            }

            if (batch is not null)
                history = await store.LoadHistoryAsync(cancellationToken, readOnly: true).ConfigureAwait(false);
            await PublishAsync(paths, payload, history, manifest, cancellationToken).ConfigureAwait(false);

            var output = batchId is null
                ? "UNCHANGED"
                : $"CHANGED={batchId}{Environment.NewLine}CHANGES={changes.TotalIncludingGroups.ToString(CultureInfo.InvariantCulture)}";
            if (anomalyAccepted) output += Environment.NewLine + "ACCEPTED_ANOMALY";
            return new HistoryRunResult(HistoryRunnerExitCode.Success, output);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (CalendarSourceException error) when (error.Code is CalendarSourceError.NetworkFailure or CalendarSourceError.HttpFailure)
        {
            var hint = error.Code == CalendarSourceError.HttpFailure
                && error.Message.Contains("HTTP 403", StringComparison.Ordinal)
                    ? " источник блокирует запросы не из РФ, запускайте runner с российского адреса."
                    : string.Empty;
            return new HistoryRunResult(HistoryRunnerExitCode.NetworkError, $"NETWORK_ERROR: {error.Message}{hint}");
        }
        catch (CalendarSourceException error) when (error.Code == CalendarSourceError.InvalidPayload)
        {
            try
            {
                if (!options.DryRun && error.RawJson is not null)
                {
                    await WriteRejectedAsync(paths, error.RawJson, cancellationToken).ConfigureAwait(false);
                }

                return new HistoryRunResult(HistoryRunnerExitCode.Rejected, $"REJECTED: {error.Message}");
            }
            catch (Exception writeError) when (writeError is IOException or UnauthorizedAccessException)
            {
                return new HistoryRunResult(HistoryRunnerExitCode.WriteError, $"WRITE_ERROR: {writeError.Message}");
            }
        }
        catch (InvalidDataException error)
        {
            return new HistoryRunResult(HistoryRunnerExitCode.Rejected, $"REJECTED: {error.Message}");
        }
        catch (HttpRequestException error)
        {
            return new HistoryRunResult(HistoryRunnerExitCode.NetworkError, $"NETWORK_ERROR: {error.Message}");
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            return new HistoryRunResult(HistoryRunnerExitCode.WriteError, $"WRITE_ERROR: {error.Message}");
        }
    }

    private static async Task<(PublicHistoryManifest? Value, JsonNode? Json)> ReadManifestAsync(
        AppPaths paths, CancellationToken cancellationToken)
    {
        var path = Path.Combine(paths.RootDirectory, "manifest.json");
        if (!File.Exists(path)) return default;
        try
        {
            await using var stream = File.OpenRead(path);
            var json = await JsonNode.ParseAsync(stream, cancellationToken: cancellationToken).ConfigureAwait(false);
            return (json?.Deserialize<PublicHistoryManifest>(JsonDefaults.Options), json);
        }
        catch (JsonException)
        {
            // Манифест можно восстановить по проверенным снимку и истории.
            return default;
        }
    }

    private async Task PublishAsync(AppPaths paths, CalendarSourcePayload payload, ChangeHistory history,
        (PublicHistoryManifest? Value, JsonNode? Json) previous, CancellationToken cancellationToken)
    {
        var snapshot = payload.Snapshot;
        var generatedAt = previous.Value?.SnapshotId == snapshot.Id && previous.Value.GeneratedAt != default
            ? previous.Value.GeneratedAt : _timeProvider.GetUtcNow();
        var manifest = new PublicHistoryManifest(1, generatedAt, snapshot.Id, snapshot.Events.Count,
            history.Batches.Count, new PublicHistoryFiles());
        if (!File.Exists(paths.ChangeHistoryFile))
            await _writer.WriteJsonAsync(paths.ChangeHistoryFile, history, cancellationToken).ConfigureAwait(false);
        if (!File.Exists(paths.GroupMapFile))
        {
            await using var stream = typeof(HistoryRunner).Assembly.GetManifestResourceStream("MarkingCalendar.Resources.groups.json")
                ?? throw new InvalidDataException("Не найдена встроенная карта групп.");
            using var reader = new StreamReader(stream);
            await _writer.WriteTextAsync(paths.GroupMapFile, await reader.ReadToEndAsync(cancellationToken).ConfigureAwait(false),
                cancellationToken).ConfigureAwait(false);
        }

        await WriteIfChangedAsync(manifest.Files.Source, payload.RawJson).ConfigureAwait(false);
        await WriteIfChangedAsync(manifest.Files.Changelog, ChangeMarkdownFormatter.Format(history)).ConfigureAwait(false);
        var today = DateOnly.FromDateTime(generatedAt.ToOffset(MoscowOffset).DateTime);
        await WriteIfChangedAsync(manifest.Files.Feed, AtomFeedWriter.Write(history, ChangelogUrl, today)).ConfigureAwait(false);
        // Значения по умолчанию в .NET скрывают пропущенные ссылки от клиентов других платформ.
        if (!JsonNode.DeepEquals(previous.Json, JsonSerializer.SerializeToNode(manifest, JsonDefaults.Options)))
            await _writer.WriteJsonAsync(Path.Combine(paths.RootDirectory, "manifest.json"), manifest, cancellationToken).ConfigureAwait(false);

        async Task WriteIfChangedAsync(string name, string content)
        {
            var path = Path.Combine(paths.RootDirectory, name);
            if (File.Exists(path))
            {
                var previousText = await File.ReadAllTextAsync(path, cancellationToken).ConfigureAwait(false);
                if (previousText == content || previousText.ReplaceLineEndings("\n") == content) return;
            }
            await _writer.WriteTextAsync(path, content, cancellationToken).ConfigureAwait(false);
        }
    }

    private CalendarStore CreateStore(AppPaths paths, ISnapshotValidator validator) =>
        new(paths, validator, _writer, maxHistoryBatches: 500);

    private async Task WriteRejectedAsync(AppPaths paths, string rawJson, CancellationToken cancellationToken)
    {
        var stamp = _timeProvider.GetUtcNow().UtcDateTime.ToString("yyyyMMdd-HHmmss", CultureInfo.InvariantCulture);
        var path = Path.Combine(paths.RootDirectory, "rejected", $"rejected-{stamp}.json");
        await _writer.WriteTextAsync(path, rawJson, cancellationToken).ConfigureAwait(false);
    }

    private static string FormatRejected(SnapshotValidationResult validation) =>
        "REJECTED: " + string.Join(' ', validation.Errors.Select(error => error.Message));

    private sealed class CountAnomalyAcceptingValidator(ISnapshotValidator inner) : ISnapshotValidator
    {
        public SnapshotValidationResult Validate(CalendarSnapshot candidate, CalendarSnapshot? baseline)
        {
            var result = inner.Validate(candidate, baseline);
            var remaining = result.Errors.Where(error => error.Code != SnapshotValidationErrorCode.AnomalousCount).ToArray();
            return remaining.Length == 0 ? SnapshotValidationResult.Valid : new SnapshotValidationResult(remaining);
        }
    }
}
