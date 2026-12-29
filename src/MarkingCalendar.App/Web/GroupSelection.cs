using MarkingCalendar.Core.Events;
using MarkingCalendar.Core.Groups;
using MarkingCalendar.Infrastructure.Storage;

namespace MarkingCalendar.App.Web;

// Профиль хранит ключи карты, а фильтры и сводки работают с именами текущего снимка.
internal sealed class GroupSelection
{
    private readonly Dictionary<string, string> _toCalendar = new(StringComparer.Ordinal);
    private readonly Dictionary<string, string> _toProfile = new(StringComparer.Ordinal);

    public GroupSelection(GroupMap map, IReadOnlyList<CalendarEvent> events)
    {
        Matches = GroupMapMatcher.Match(map, events).Matches;
        foreach (var group in Matches.GroupBy(item => item.Entry))
        {
            var match = group.First();
            if (!match.NameConflict || group.Count() != 1) continue;
            var from = GroupKey.Normalize(group.Key.Name);
            var to = GroupKey.Normalize(match.SnapshotGroup);
            _toCalendar.Add(from, to);
            _toProfile.Add(to, from);
        }

        Map = _toCalendar.Count == 0 ? map : map with
        {
            Groups = map.Groups.Select(group => _toCalendar.TryGetValue(GroupKey.Normalize(group.Name), out var key)
                ? group with { Name = key, Status = group.IsCompleted ? GroupMapStatuses.Completed : group.Status }
                : group).ToArray()
        };
    }

    public GroupMap Map { get; }
    public IReadOnlyList<GroupMapMatch> Matches { get; }

    public AppState ForCalendar(AppState state) => Translate(state, _toCalendar);
    public AppState ForProfile(AppState state) => Translate(state, _toProfile);

    private static AppState Translate(AppState state, Dictionary<string, string> aliases)
    {
        if (aliases.Count == 0) return state;
        var manual = new Dictionary<string, bool>(state.ManualGroups, StringComparer.Ordinal);
        var selected = state.SelectedGroups.ToHashSet(StringComparer.Ordinal);
        foreach (var (from, to) in aliases)
        {
            if (selected.Remove(from)) selected.Add(to);
            if (manual.Remove(from, out var included)) manual.TryAdd(to, included);
            if (manual.TryGetValue(to, out var value) ? !value : GroupMapStatuses.IsCompletedName(to)) selected.Remove(to);
        }
        return state.WithGroupPreferences(selected, manual);
    }
}
