using System.Globalization;

namespace MarkingCalendar.Core.Events;

public sealed record CalendarEvent(
    string Id,
    DateOnly? Start,
    DateOnly? End,
    string Period,
    string Group,
    string Type,
    string Stage,
    string Description,
    Uri? Url)
{
    public string ComputeId() => EventId.FromCanonicalContent(string.Join('|',
        Start?.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) ?? "",
        End?.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) ?? "",
        Period, Group, Type, Stage, Description, Url?.AbsoluteUri ?? ""));
}

public sealed class CalendarEventValidationException(string message) : Exception(message);

