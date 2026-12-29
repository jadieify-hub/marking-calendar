using System.Globalization;

namespace MarkingCalendar.Core.Changes;

public static class ChangeSummaryTextFormatter
{
    public static string Format(
        ChangeSummaryResult summary,
        DateTimeOffset checkedAt,
        IReadOnlySet<string> selectedGroups) =>
        Format(summary, checkedAt, selectedGroups, clipboard: false, mineOnly: false);

    public static string FormatForClipboard(
        ChangeSummaryResult summary,
        DateTimeOffset checkedAt,
        IReadOnlySet<string> selectedGroups,
        bool mineOnly = false) =>
        Format(summary, checkedAt, selectedGroups, clipboard: true, mineOnly);

    private static string Format(
        ChangeSummaryResult summary, DateTimeOffset checkedAt,
        IReadOnlySet<string> selectedGroups, bool clipboard, bool mineOnly)
    {
        ArgumentNullException.ThrowIfNull(summary);
        ArgumentNullException.ThrowIfNull(selectedGroups);
        var date = checkedAt.ToString("dd.MM.yyyy HH:mm", CultureInfo.GetCultureInfo("ru-RU"));
        if (clipboard) date += $" UTC{checkedAt.ToString("zzz", CultureInfo.InvariantCulture)}";
        var lines = new List<string> { $"Календарь маркировки — изменения от {date}" };
        if (!mineOnly)
        {
            lines.Add($"Перенесено {summary.Counts.Moved}, добавлено {summary.Counts.Added}, изменено {summary.Counts.Changed}, удалено {summary.Counts.Removed}");
            if (summary.Counts.GroupsAdded + summary.Counts.GroupsRemoved + summary.Counts.GroupsRenamed > 0)
                lines.Add($"Товарные группы: добавлено {summary.Counts.GroupsAdded}, удалено {summary.Counts.GroupsRemoved}, переименовано {summary.Counts.GroupsRenamed}");
        }
        if (!mineOnly && selectedGroups.Count == 0)
        {
            lines.Add($"Изменения ({summary.Counts.Total}):");
            AppendItems(lines, summary.Items, clipboard);
        }
        else
        {
            lines.Add($"По вашим группам ({summary.MineCount}):");
            AppendItems(lines, summary.Items.Where(item => item.Mine), clipboard);
            if (!mineOnly)
            {
                lines.Add($"По остальным группам ({summary.OthersCount}):");
                AppendItems(lines, summary.Items.Where(item => !item.Mine), clipboard);
            }
        }

        var omitted = mineOnly ? summary.MineCount - summary.Items.Count(item => item.Mine) : summary.Counts.Total - summary.Items.Count;
        if (omitted > 0) lines.Add($"и ещё {omitted}");
        lines.Add("Источник: честныйзнак.рф, проверено приложением «Календарь маркировки»");
        return string.Join('\n', lines);
    }

    private static void AppendItems(List<string> lines, IEnumerable<ChangeSummary> items, bool clipboard)
    {
        foreach (var item in items)
        {
            lines.Add($"• {item.Title}: {item.Detail.TrimEnd().TrimEnd('.')}.");
            if (!string.IsNullOrWhiteSpace(item.Stage)) lines.Add($"  {item.Stage.Trim()}");
            if (!clipboard) continue;
            foreach (var field in item.ChangedFields)
            {
                var label = field.Field switch { "stage" => "Этап", "description" => "Описание", "period" => "Период", "url" => "Ссылка", _ => field.Field };
                lines.Add($"  {label} · Было: {field.Previous}");
                lines.Add($"  {label} · Стало: {field.Current}");
            }
        }
    }
}
