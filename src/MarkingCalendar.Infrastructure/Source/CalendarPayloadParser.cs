using System.Text.Json;
using MarkingCalendar.Core.Events;
using MarkingCalendar.Infrastructure.Diagnostics;
using MarkingCalendar.Infrastructure.Storage;

namespace MarkingCalendar.Infrastructure.Source;

public sealed class CalendarPayloadParser(IEventNormalizer normalizer, IAppLogger? logger = null)
{
    private readonly IEventNormalizer _normalizer = normalizer ?? throw new ArgumentNullException(nameof(normalizer));
    private readonly IAppLogger? _logger = logger;

    public async Task<IReadOnlyList<CalendarEvent>> ParseAsync(Stream json, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(json);
        SourceResponse? payload;
        try
        {
            payload = await JsonSerializer.DeserializeAsync<SourceResponse>(json, JsonDefaults.Options, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception error) when (error is JsonException or NotSupportedException)
        {
            throw new CalendarSourceException(CalendarSourceError.InvalidPayload, "Источник вернул повреждённый JSON.", error);
        }

        if (payload?.Data?.Items is null)
        {
            throw new CalendarSourceException(CalendarSourceError.InvalidPayload, "В ответе источника отсутствует data.items.");
        }

        var events = new List<CalendarEvent>(payload.Data.Items.Count);
        var seen = new HashSet<CalendarEvent>();
        var skippedWithoutDates = 0;
        foreach (var item in payload.Data.Items)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (item is null) throw new CalendarSourceException(CalendarSourceError.InvalidPayload, "Источник вернул пустое событие.");
            if (string.IsNullOrWhiteSpace(item.DateStart) && string.IsNullOrWhiteSpace(item.DateEnd))
            {
                skippedWithoutDates++;
                continue;
            }

            CalendarEvent normalized;
            try
            {
                normalized = _normalizer.Normalize(new SourceEvent(
                    item.DateStart,
                    item.DateEnd,
                    item.Period,
                    item.Group,
                    item.Type,
                    item.Stage,
                    item.Description,
                    item.Url));
            }
            catch (CalendarEventValidationException error)
            {
                throw new CalendarSourceException(CalendarSourceError.InvalidPayload, "Источник вернул некорректное событие.", error);
            }

            if (seen.Add(normalized))
            {
                events.Add(normalized);
            }
        }

        if (skippedWithoutDates > 0)
        {
            _logger?.Log(AppLogLevel.Warning, "calendar-source", $"Пропущено записей без дат: {skippedWithoutDates}.");
        }

        return events;
    }
}
