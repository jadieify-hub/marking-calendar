using System.Reflection;
using MarkingCalendar.Core.Changes;
using MarkingCalendar.Core.Events;
using MarkingCalendar.Core.Snapshots;
using MarkingCalendar.Infrastructure.Diagnostics;
using MarkingCalendar.Infrastructure.Source;
using MarkingCalendar.Infrastructure.Storage;

namespace MarkingCalendar.Runner;

public static class Program
{
    public static async Task<int> Main(string[] args)
    {
        RunnerCommand command;
        try
        {
            command = RunnerCommandLine.Parse(args);
        }
        catch (RunnerCommandLineException error)
        {
            await Console.Error.WriteLineAsync(error.Message).ConfigureAwait(false);
            return 1;
        }

        if (command is PrepareBundledCommand prepare)
        {
            try
            {
                await PrepareBundledAsync(prepare).ConfigureAwait(false);
                return 0;
            }
            catch (Exception error) when (error is IOException or InvalidDataException or UnauthorizedAccessException or CalendarSourceException)
            {
                await Console.Error.WriteLineAsync($"Ошибка подготовки снимка: {error.Message} {error.InnerException?.Message}").ConfigureAwait(false);
                return 1;
            }
        }

        if (command is RenderTelegramCommand telegram)
        {
            try
            {
                var text = await TelegramAnnouncementRenderer.LoadAndRenderAsync(
                    telegram.DataDirectory,
                    telegram.BatchId,
                    CancellationToken.None).ConfigureAwait(false);
                await Console.Out.WriteAsync(text).ConfigureAwait(false);
                return 0;
            }
            catch (Exception error) when (error is InvalidDataException or InvalidOperationException or IOException or UnauthorizedAccessException)
            {
                await Console.Error.WriteLineAsync($"Не удалось сформировать сообщение Telegram: {error.Message}").ConfigureAwait(false);
                return 1;
            }
        }

        if (command is ValidateGroupsCommand validateGroups)
        {
            try
            {
                var result = await GroupMapCommandHandler.ExecuteAsync(validateGroups.DataDirectory, CancellationToken.None).ConfigureAwait(false);
                await Console.Out.WriteLineAsync(result.Output).ConfigureAwait(false);
                return (int)result.ExitCode;
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                await Console.Error.WriteLineAsync($"Не удалось проверить карту товарных групп: {error.Message}").ConfigureAwait(false);
                return (int)HistoryRunnerExitCode.WriteError;
            }
        }

        var check = (CheckCommand)command;

        try
        {
            var assembly = typeof(Program).Assembly;
            IAppLogger? logger = check.DryRun
                ? null
                : new RunnerLogger(new AppPaths(check.DataDirectory, AppStorageLayout.Flat));
            await using var source = OpenResource(assembly, "MarkingCalendar.Resources.bundled-source.json");
            await using var metadata = OpenResource(assembly, "MarkingCalendar.Resources.bundled-metadata.json");
            var bundled = await new BundledSnapshotLoader(new EventNormalizer(), logger)
                .LoadAsync(source, metadata, CancellationToken.None)
                .ConfigureAwait(false);
            using var httpClient = new HttpClient();
            var version = assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion ?? "0.1.6";
            var runner = new HistoryRunner(
                new MarkingCalendarClient(httpClient, new EventNormalizer(), TimeProvider.System, version, check.SourceUrl, logger),
                bundled,
                new SnapshotValidator(),
                new EventDiffEngine(),
                new AtomicFileWriter(),
                TimeProvider.System);
            var result = await runner.CheckAsync(
                new HistoryCheckOptions(check.DataDirectory, check.DryRun, check.AcceptAnomaly),
                CancellationToken.None).ConfigureAwait(false);
            await Console.Out.WriteLineAsync(result.Output).ConfigureAwait(false);
            return (int)result.ExitCode;
        }
        catch (Exception error) when (error is InvalidDataException or InvalidOperationException)
        {
            await Console.Error.WriteLineAsync($"Ошибка встроенного снимка: {error.Message}").ConfigureAwait(false);
            return (int)HistoryRunnerExitCode.WriteError;
        }
    }

    private static async Task PrepareBundledAsync(PrepareBundledCommand command)
    {
        var normalizer = new EventNormalizer();
        var directory = command.DataDirectory;
        await using var source = File.OpenRead(Path.Combine(directory, "source.json"));
        var events = await new CalendarPayloadParser(normalizer).ParseAsync(source, CancellationToken.None).ConfigureAwait(false);
        var snapshot = CalendarSnapshot.Create(command.RetrievedAt, command.SourceUrl, events);
        var metadata = new { snapshot.RetrievedAt, snapshot.SourceUrl, ItemCount = events.Count, SnapshotId = snapshot.Id };
        var metadataPath = Path.Combine(directory, "metadata.json");
        await new AtomicFileWriter().WriteJsonAsync(metadataPath, metadata, CancellationToken.None).ConfigureAwait(false);

        source.Position = 0;
        await using var metadataStream = File.OpenRead(metadataPath);
        await new BundledSnapshotLoader(normalizer).LoadAsync(source, metadataStream, CancellationToken.None).ConfigureAwait(false);
        await using var groups = File.OpenRead(Path.Combine(directory, "groups.json"));
        await BundledSnapshotLoader.LoadGroupsAsync(groups, CancellationToken.None).ConfigureAwait(false);
        var historyPath = Path.Combine(directory, "history.json");
        if (File.Exists(historyPath))
        {
            await using var history = File.OpenRead(historyPath);
            await BundledSnapshotLoader.LoadHistoryAsync(history, CancellationToken.None).ConfigureAwait(false);
        }
    }

    private sealed class RunnerLogger(AppPaths paths) : IAppLogger
    {
        public void Log(AppLogLevel level, string source, string message, Exception? exception = null) =>
            Console.Error.WriteLine($"[{level}] {source}: {message}{exception?.Message}");

        public Task SaveRejectedJsonAsync(string source, string json, CancellationToken cancellationToken) =>
            new FileAppLogger(paths, TimeProvider.System).SaveRejectedJsonAsync(source, json, cancellationToken);
    }

    private static Stream OpenResource(Assembly assembly, string name) =>
        assembly.GetManifestResourceStream(name)
        ?? throw new InvalidOperationException($"Ресурс {name} не найден.");
}
