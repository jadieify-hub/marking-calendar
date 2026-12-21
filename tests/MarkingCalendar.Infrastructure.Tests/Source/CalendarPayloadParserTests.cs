using System.Text;
using MarkingCalendar.Core.Events;
using MarkingCalendar.Core.Snapshots;
using MarkingCalendar.Infrastructure.Diagnostics;
using MarkingCalendar.Infrastructure.Source;

namespace MarkingCalendar.Infrastructure.Tests.Source;

public sealed class CalendarPayloadParserTests
{
    [Fact]
    public async Task ParseAsync_SkipsEntriesWithoutDatesAndLogsWarning()
    {
        const string json = """
            {"data":{"items":[
              {"date_start":"01.09.2026","date_end":"","tg_name":"Игрушки","event":"Маркировка","stage":"Старт"},
              {"date_start":null,"date_end":null,"tg_name":"Игрушки","event":"Маркировка","stage":"Без дат"},
              {"date_start":"","date_end":"   ","tg_name":"Игрушки","event":"Маркировка","stage":"Пустые даты"},
              {"date_start":"","date_end":"01.10.2026","tg_name":"Игрушки","event":"Маркировка","stage":"Только окончание"}
            ]}}
            """;
        var logger = new RecordingLogger();
        var parser = new CalendarPayloadParser(new EventNormalizer(), logger);

        var events = await parser.ParseAsync(Stream(json), CancellationToken.None);

        Assert.Equal(2, events.Count);
        var warning = Assert.Single(logger.Entries);
        Assert.Equal(AppLogLevel.Warning, warning.Level);
        Assert.Equal("calendar-source", warning.Source);
        Assert.Contains("2", warning.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task ParseAsync_RemovesOnlyCompleteDuplicates()
    {
        const string json = """
            {"data":{"items":[
              {"date_start":"01.09.2026","tg_name":"Игрушки","event":"Маркировка","stage":"Старт","description":"Описание"},
              {"date_start":"01.09.2026","tg_name":"Игрушки","event":"Маркировка","stage":"Старт","description":"Описание"},
              {"date_start":"01.09.2026","tg_name":"Игрушки","event":"Маркировка","stage":"Старт","description":"Другое описание"},
              {"date_start":"01.09.2026","tg_name":"Игрушки","event":"Маркировка","stage":"Старт","description":"Описание","tg_link":"/business/projects/children/"}
            ]}}
            """;
        var parser = new CalendarPayloadParser(new EventNormalizer());

        var events = await parser.ParseAsync(Stream(json), CancellationToken.None);

        Assert.Equal(3, events.Count);
        Assert.Single(events, item => item.Description == "Описание" && item.Url is null);
    }

    [Fact]
    public async Task ParseAsync_StillRejectsBrokenDates()
    {
        const string json = """
            {"data":{"items":[{"date_start":"31.02.2026","tg_name":"Игрушки","event":"Маркировка","stage":"Старт"}]}}
            """;
        var parser = new CalendarPayloadParser(new EventNormalizer());

        var error = await Assert.ThrowsAsync<CalendarSourceException>(
            () => parser.ParseAsync(Stream(json), CancellationToken.None));

        Assert.Equal(CalendarSourceError.InvalidPayload, error.Code);
    }

    [Fact]
    public async Task ParseAsync_DoesNotHideIdConflictsFromValidator()
    {
        const string json = """
            {"data":{"items":[
              {"date_start":"01.09.2026","tg_name":"Игрушки","event":"Маркировка","stage":"Старт","description":"А"},
              {"date_start":"01.09.2026","tg_name":"Игрушки","event":"Маркировка","stage":"Старт","description":"Б"}
            ]}}
            """;
        var parser = new CalendarPayloadParser(new CollidingIdNormalizer());

        var events = await parser.ParseAsync(Stream(json), CancellationToken.None);

        var snapshot = CalendarSnapshot.Create(
            new DateTimeOffset(2026, 9, 2, 7, 0, 0, TimeSpan.Zero),
            new Uri("https://example.test/calendar"),
            events);
        var validation = new SnapshotValidator().Validate(snapshot, null);
        Assert.Contains(validation.Errors, error => error.Code == SnapshotValidationErrorCode.DuplicateId);
    }

    private static MemoryStream Stream(string json) => new(Encoding.UTF8.GetBytes(json));

    private sealed class CollidingIdNormalizer : IEventNormalizer
    {
        public CalendarEvent Normalize(SourceEvent source) => new(
            "same-id",
            new DateOnly(2026, 9, 1),
            null,
            "",
            source.Group ?? "",
            source.Type ?? "",
            source.Stage ?? "",
            source.Description ?? "",
            null);
    }

    private sealed class RecordingLogger : IAppLogger
    {
        public List<(AppLogLevel Level, string Source, string Message)> Entries { get; } = [];

        public void Log(AppLogLevel level, string source, string message, Exception? exception = null) =>
            Entries.Add((level, source, message));

        public Task SaveRejectedJsonAsync(string source, string json, CancellationToken cancellationToken) =>
            Task.CompletedTask;
    }
}
