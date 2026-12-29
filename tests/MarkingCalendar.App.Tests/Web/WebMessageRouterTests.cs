using MarkingCalendar.App.Hosting;
using MarkingCalendar.App.Web;
using MarkingCalendar.Infrastructure.Diagnostics;

namespace MarkingCalendar.App.Tests.Web;

public sealed class WebMessageRouterTests
{
    [Theory]
    [InlineData("printCalendar", false)]
    [InlineData("saveCalendarPdf", true)]
    public async Task HandleAsync_RoutesPrintAndPdfCommands(string command, bool expectedPdf)
    {
        bool? actualPdf = null;
        var router = new WebMessageRouter(new RecordingLauncher(), new RecordingClipboard(),
            _ => Task.CompletedTask, _ => Task.CompletedTask, (_, _) => Task.CompletedTask,
            printCalendar: (pdf, _) =>
            {
                actualPdf = pdf;
                return Task.FromResult(pdf ? WebCommandResult.Saved(@"C:\private\отчёт.pdf") : WebCommandResult.Handled);
            });
        var result = await router.HandleAsync($$"""{"type":"{{command}}"}""", CancellationToken.None);
        Assert.Equal(WebCommandKind.Handled, result.Kind);
        Assert.Equal(expectedPdf ? "отчёт.pdf" : null, result.Message);
        Assert.Equal(expectedPdf, actualPdf);
    }

    [Fact]
    public async Task PreferenceResult_CorrelatesFailedAndRejectedSavesWithTheRequest()
    {
        var router = new WebMessageRouter(new RecordingLauncher(), new RecordingClipboard(),
            _ => Task.CompletedTask, _ => Task.CompletedTask, (_, _) => Task.CompletedTask,
            preferences: new WebPreferenceHandlers((_, _) => Task.CompletedTask, (_, _) => Task.CompletedTask,
                SaveProfile: (_, _) => throw new IOException("test write failure")));
        var failed = await router.HandleAsync(
            """{"type":"saveProfile","roles":[],"sectors":[],"groups":[],"requestId":42}""", CancellationToken.None);
        Assert.Equal(42, failed.RequestId);
        Assert.Equal(WebCommandKind.Failed, failed.Kind);
        Assert.Equal("Не удалось сохранить настройки.", failed.Message);
        var rejected = await router.HandleAsync("""{"type":"setTheme","theme":"?","requestId":43}""", CancellationToken.None);
        Assert.Equal(43, rejected.RequestId);
        Assert.Equal(WebCommandKind.Rejected, rejected.Kind);
    }

    [Fact]
    public async Task HandleAsync_ReportsPdfFailureInsteadOfSilentlyIgnoringIt()
    {
        var router = new WebMessageRouter(new RecordingLauncher(), new RecordingClipboard(),
            _ => Task.CompletedTask, _ => Task.CompletedTask, (_, _) => Task.CompletedTask,
            printCalendar: (_, _) => throw new IOException("Disk full"));
        var result = await router.HandleAsync("""{"type":"saveCalendarPdf"}""", CancellationToken.None);
        Assert.Contains("Не удалось сохранить PDF", result.Message);
    }

    [Theory]
    [InlineData("https://честныйзнак.рф/business/projects/beer/")]
    [InlineData("https://github.com/jadieify-hub/marking-calendar")]
    [InlineData("https://pay.cloudtips.ru/p/53698013")]
    [InlineData("https://eec.eaeunion.org/comission/department/catr/ett/")]
    public async Task HandleAsync_OpensOnlyTrustedHttpsTargets(string url)
    {
        var launcher = new RecordingLauncher();
        var router = Router(launcher, new RecordingClipboard());

        var result = await router.HandleAsync($$"""{"type":"openExternal","url":"{{url}}"}""", CancellationToken.None);

        Assert.Equal(WebCommandResult.Handled, result);
        Assert.Equal(url.TrimEnd('/'), Assert.Single(launcher.Opened).AbsoluteUri.TrimEnd('/'));
    }

    [Theory]
    [InlineData("javascript:alert(1)")]
    [InlineData("file:///C:/Windows/System32/calc.exe")]
    [InlineData("https://evil.example/phishing")]
    public async Task HandleAsync_RejectsUnsafeExternalTargets(string url)
    {
        var launcher = new RecordingLauncher();
        var router = Router(launcher, new RecordingClipboard());

        var result = await router.HandleAsync($$"""{"type":"openExternal","url":"{{url}}"}""", CancellationToken.None);

        Assert.Equal(WebCommandResult.Rejected, result);
        Assert.Empty(launcher.Opened);
    }

    [Fact]
    public async Task HandleAsync_CopiesSingleConfiguredSupportUrl()
    {
        var clipboard = new RecordingClipboard();
        var router = Router(new RecordingLauncher(), clipboard);

        var result = await router.HandleAsync("{\"type\":\"copySupportUrl\"}", CancellationToken.None);

        Assert.Equal(WebCommandResult.Handled, result);
        Assert.Equal("https://pay.cloudtips.ru/p/53698013", Assert.Single(clipboard.Values));
    }

    [Fact]
    public async Task HandleAsync_RejectsUnknownCommand()
    {
        var result = await Router(new RecordingLauncher(), new RecordingClipboard())
            .HandleAsync("{\"type\":\"runPowerShell\"}", CancellationToken.None);

        Assert.Equal(WebCommandResult.Rejected, result);
    }

    [Fact]
    public async Task HandleAsync_RestartsOnlyThroughConfiguredUpdateAction()
    {
        var called = false;
        var router = new WebMessageRouter(
            new RecordingLauncher(),
            new RecordingClipboard(),
            _ => Task.CompletedTask,
            _ => Task.CompletedTask,
            (_, _) => Task.CompletedTask,
            restartForUpdate: () =>
            {
                called = true;
                return true;
            });

        var result = await router.HandleAsync("{\"type\":\"restartForUpdate\"}", CancellationToken.None);

        Assert.Equal(WebCommandResult.Handled, result);
        Assert.True(called);
    }

    [Fact]
    public async Task HandleAsync_OpensLocalLogDirectoryOnlyThroughConfiguredAction()
    {
        var called = false;
        var router = new WebMessageRouter(
            new RecordingLauncher(),
            new RecordingClipboard(),
            _ => Task.CompletedTask,
            _ => Task.CompletedTask,
            (_, _) => Task.CompletedTask,
            openLogs: () => called = true);

        var result = await router.HandleAsync("{\"type\":\"openLogs\"}", CancellationToken.None);

        Assert.Equal(WebCommandResult.Handled, result);
        Assert.True(called);
    }

    [Fact]
    public async Task HandleAsync_ReturnsFailedAndLogsWhenCommandThrows()
    {
        var logger = new RecordingLogger();
        var router = new WebMessageRouter(
            new RecordingLauncher(),
            new ThrowingClipboard(),
            _ => Task.CompletedTask,
            _ => Task.CompletedTask,
            (_, _) => Task.CompletedTask,
            logger: logger);

        var result = await router.HandleAsync("{\"type\":\"copySupportUrl\"}", CancellationToken.None);

        Assert.Equal(WebCommandKind.Failed, result.Kind);
        Assert.Equal("Не удалось скопировать ссылку.", result.Message);
        var logged = Assert.Single(logger.Entries);
        Assert.Equal("web-command", logged.Source);
        Assert.IsType<ClipboardUnavailableException>(logged.Exception);
    }

    [Fact]
    public async Task HandleAsync_MarksHistorySeenThroughConfiguredAction()
    {
        IReadOnlyList<string>? requested = null;
        var router = new WebMessageRouter(new RecordingLauncher(), new RecordingClipboard(),
            _ => Task.CompletedTask, _ => Task.CompletedTask, (_, _) => Task.CompletedTask,
            markHistorySeen: (ids, _) => { requested = ids; return Task.CompletedTask; });

        var result = await router.HandleAsync("""{"type":"markHistorySeen","batchIds":["Mine-1"]}""", CancellationToken.None);

        Assert.Equal(WebCommandResult.Handled, result);
        Assert.Equal(["Mine-1"], requested);
        Assert.Equal(WebCommandResult.Rejected, await router.HandleAsync("""{"type":"markHistorySeen"}""", CancellationToken.None));
    }

    [Fact]
    public async Task HandleAsync_SavesGroupsAndThemeThroughPreferenceHandlers()
    {
        IReadOnlyList<string>? groups = null;
        string? theme = null;
        bool? publicHistoryEnabled = null;
        bool? changeNotificationsEnabled = null;
        string? hiddenGroup = null;
        var router = new WebMessageRouter(
            new RecordingLauncher(),
            new RecordingClipboard(),
            _ => Task.CompletedTask,
            _ => Task.CompletedTask,
            (_, _) => Task.CompletedTask,
            preferences: new WebPreferenceHandlers(
                (value, _) => { groups = value; return Task.CompletedTask; },
                (value, _) => { theme = value; return Task.CompletedTask; },
                (value, _) => { publicHistoryEnabled = value; return Task.CompletedTask; },
                (value, _) => { hiddenGroup = value; return Task.CompletedTask; },
                SetChangeNotifications: (value, _) => { changeNotificationsEnabled = value; return Task.CompletedTask; }));

        var groupsResult = await router.HandleAsync("{\"type\":\"setGroups\",\"groups\":[\" Обувь \",\"Игрушки\",\"Обувь\"]}", CancellationToken.None);
        var themeResult = await router.HandleAsync("{\"type\":\"setTheme\",\"theme\":\"dark\"}", CancellationToken.None);
        var historyResult = await router.HandleAsync("{\"type\":\"setPublicHistory\",\"enabled\":false}", CancellationToken.None);
        var notificationsResult = await router.HandleAsync("{\"type\":\"setChangeNotifications\",\"enabled\":false}", CancellationToken.None);
        var hideResult = await router.HandleAsync("{\"type\":\"hideGroupSuggestion\",\"key\":\" Игрушки \"}", CancellationToken.None);

        Assert.Equal(WebCommandResult.Handled, groupsResult);
        Assert.Equal(["обувь", "игрушки"], groups);
        Assert.Equal(WebCommandResult.Handled, themeResult);
        Assert.Equal("dark", theme);
        Assert.Equal(WebCommandResult.Handled, historyResult);
        Assert.False(publicHistoryEnabled);
        Assert.Equal(WebCommandResult.Handled, notificationsResult);
        Assert.False(changeNotificationsEnabled);
        Assert.Equal(WebCommandResult.Handled, hideResult);
        Assert.Equal("игрушки", hiddenGroup);
    }

    [Fact]
    public async Task HandleAsync_SavesOrSkipsProfileThroughPreferenceHandlers()
    {
        WebProfileSelection? profile = null;
        var skipped = false;
        var router = new WebMessageRouter(
            new RecordingLauncher(),
            new RecordingClipboard(),
            _ => Task.CompletedTask,
            _ => Task.CompletedTask,
            (_, _) => Task.CompletedTask,
            preferences: new WebPreferenceHandlers(
                (_, _) => Task.CompletedTask,
                (_, _) => Task.CompletedTask,
                SaveProfile: (value, _) => { profile = value; return Task.CompletedTask; },
                SkipProfile: _ => { skipped = true; return Task.CompletedTask; }));

        var saved = await router.HandleAsync(
            "{\"type\":\"saveProfile\",\"roles\":[\"retail\",\"producer\"],\"sectors\":[\"food\",\"pharma\"],\"groups\":[\" БАД \"]}",
            CancellationToken.None);
        var skippedResult = await router.HandleAsync("{\"type\":\"skipProfile\"}", CancellationToken.None);

        Assert.Equal(WebCommandResult.Handled, saved);
        Assert.Equal(["retail", "producer"], profile?.Roles);
        Assert.Equal(["food", "pharma"], profile?.Sectors);
        Assert.Equal(["бад"], profile?.Groups);
        Assert.Equal(WebCommandResult.Handled, skippedResult);
        Assert.True(skipped);
    }

    [Fact]
    public async Task HandleAsync_PreservesExplicitProfileOverridesAndSelectionRevision()
    {
        WebProfileSelection? profile = null;
        var revision = 0;
        var router = new WebMessageRouter(new RecordingLauncher(), new RecordingClipboard(),
            _ => Task.CompletedTask, _ => Task.CompletedTask, (_, _) => Task.CompletedTask,
            preferences: new WebPreferenceHandlers((_, _) => Task.CompletedTask, (_, _) => Task.CompletedTask,
                SaveProfile: (value, _) => { profile = value; return Task.CompletedTask; },
                SelectionChanged: value => revision = value));
        var result = await router.HandleAsync(
            """{"type":"saveProfile","roles":[],"sectors":[],"groups":["БАД"],"manualGroups":{" БАД ":true,"обувь":false},"selectionRevision":4}""",
            CancellationToken.None);
        Assert.Equal(WebCommandResult.Handled, result);
        Assert.True(profile!.ManualGroups!["бад"]);
        Assert.False(profile.ManualGroups["обувь"]);
        Assert.Equal(4, revision);
        var invalid = await router.HandleAsync(
            """{"type":"saveProfile","roles":[],"sectors":[],"groups":[],"manualGroups":{"бад":"yes"}}""",
            CancellationToken.None);
        Assert.Equal(WebCommandResult.Rejected, invalid);
    }

    [Theory]
    [InlineData("{\"type\":\"setGroups\",\"groups\":\"Обувь\"}")]
    [InlineData("{\"type\":\"setTheme\",\"theme\":\"neon\"}")]
    [InlineData("{\"type\":\"setPublicHistory\",\"enabled\":\"no\"}")]
    [InlineData("{\"type\":\"setChangeNotifications\",\"enabled\":\"no\"}")]
    [InlineData("{\"type\":\"saveProfile\",\"roles\":\"retail\",\"sectors\":[],\"groups\":[]}")]
    public async Task HandleAsync_RejectsInvalidPreferences(string json)
    {
        var router = Router(new RecordingLauncher(), new RecordingClipboard());

        var result = await router.HandleAsync(json, CancellationToken.None);

        Assert.Equal(WebCommandResult.Rejected, result);
    }

    [Fact]
    public async Task HandleAsync_RejectsUnknownArchiveComparisonId()
    {
        var requested = string.Empty;
        var router = new WebMessageRouter(
            new RecordingLauncher(),
            new RecordingClipboard(),
            _ => Task.CompletedTask,
            _ => Task.CompletedTask,
            (_, _) => Task.CompletedTask,
            compareWith: (id, _) =>
            {
                requested = id;
                return Task.FromResult(false);
            });

        var result = await router.HandleAsync("{\"type\":\"compareWith\",\"id\":\"unknown\"}", CancellationToken.None);

        Assert.Equal("unknown", requested);
        Assert.Equal(WebCommandResult.Rejected, result);
    }

    [Fact]
    public async Task HandleAsync_RejectsUnknownBatchWhenCopyingSummary()
    {
        var requested = string.Empty;
        var router = new WebMessageRouter(
            new RecordingLauncher(),
            new RecordingClipboard(),
            _ => Task.CompletedTask,
            _ => Task.CompletedTask,
            (_, _) => Task.CompletedTask,
            copyBatch: (id, _, _) =>
            {
                requested = id;
                return Task.FromResult(false);
            });

        var result = await router.HandleAsync("{\"type\":\"copyBatch\",\"batchId\":\"missing\"}", CancellationToken.None);

        Assert.Equal("missing", requested);
        Assert.Equal(WebCommandResult.Rejected, result);
    }

    [Fact]
    public async Task HandleAsync_ExportsValidatedEventIdsInTheirOriginalOrder()
    {
        IReadOnlyList<string>? requested = null;
        var router = new WebMessageRouter(
            new RecordingLauncher(),
            new RecordingClipboard(),
            _ => Task.CompletedTask,
            _ => Task.CompletedTask,
            (_, _) => Task.CompletedTask,
            exportCalendar: (ids, _) =>
            {
                requested = ids;
                return Task.FromResult(WebCommandResult.Saved(@"C:\private\выборка.ics"));
            });

        var result = await router.HandleAsync(
            "{\"type\":\"exportCalendar\",\"eventIds\":[\"event-2\",\"event-1\"]}",
            CancellationToken.None);

        Assert.Equal(WebCommandKind.Handled, result.Kind);
        Assert.Equal("выборка.ics", result.Message);
        Assert.Equal(["event-2", "event-1"], requested);
    }

    [Theory]
    [InlineData("{\"type\":\"exportCalendar\",\"eventIds\":\"event-1\"}")]
    [InlineData("{\"type\":\"exportCalendar\",\"eventIds\":[\"\"]}")]
    public async Task HandleAsync_RejectsInvalidExportCommands(string json)
    {
        var router = new WebMessageRouter(
            new RecordingLauncher(),
            new RecordingClipboard(),
            _ => Task.CompletedTask,
            _ => Task.CompletedTask,
            (_, _) => Task.CompletedTask,
            exportCalendar: (_, _) => Task.FromResult(WebCommandResult.Handled));

        var result = await router.HandleAsync(json, CancellationToken.None);

        Assert.Equal(WebCommandResult.Rejected, result);
    }

    private static WebMessageRouter Router(IExternalLauncher launcher, IClipboardService clipboard) =>
        new(launcher, clipboard, _ => Task.CompletedTask, _ => Task.CompletedTask, (_, _) => Task.CompletedTask);

    private sealed class RecordingLauncher : IExternalLauncher
    {
        public List<Uri> Opened { get; } = [];
        public void Open(Uri uri) => Opened.Add(uri);
    }

    private sealed class RecordingClipboard : IClipboardService
    {
        public List<string> Values { get; } = [];
        public void SetText(string value) => Values.Add(value);
    }

    private sealed class ThrowingClipboard : IClipboardService
    {
        public void SetText(string value) => throw new ClipboardUnavailableException("Буфер обмена недоступен.");
    }

    private sealed class RecordingLogger : IAppLogger
    {
        public List<(string Source, Exception? Exception)> Entries { get; } = [];

        public void Log(AppLogLevel level, string source, string message, Exception? exception = null) =>
            Entries.Add((source, exception));

        public Task SaveRejectedJsonAsync(string source, string json, CancellationToken cancellationToken) => Task.CompletedTask;
    }
}
