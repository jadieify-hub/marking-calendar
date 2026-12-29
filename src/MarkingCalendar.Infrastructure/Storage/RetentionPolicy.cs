namespace MarkingCalendar.Infrastructure.Storage;

public sealed class RetentionPolicy(int maxArchives = 20, int maxLogs = 30)
{
    private readonly int _maxArchives = Positive(maxArchives, nameof(maxArchives));
    private readonly int _maxLogs = Positive(maxLogs, nameof(maxLogs));

    public void Enforce(AppPaths paths)
    {
        ArgumentNullException.ThrowIfNull(paths);
        Trim(paths.ArchiveDirectory, _maxArchives);
        EnforceLogs(paths);
    }

    internal void EnforceLogs(AppPaths paths, string? newest = null) => Trim(paths.LogDirectory, _maxLogs, newest);

    private static void Trim(string directory, int keep, string? newest = null)
    {
        if (!Directory.Exists(directory))
        {
            return;
        }

        var staleFiles = new DirectoryInfo(directory)
            .EnumerateFiles()
            .OrderByDescending(file => file.FullName == newest)
            .ThenByDescending(file => file.LastWriteTimeUtc)
            .ThenByDescending(file => file.Name, StringComparer.Ordinal)
            .Skip(keep)
            .ToArray();
        foreach (var file in staleFiles)
        {
            file.Delete();
        }
    }

    private static int Positive(int value, string parameterName) => value > 0
        ? value
        : throw new ArgumentOutOfRangeException(parameterName, "Лимит хранения должен быть больше нуля.");
}

