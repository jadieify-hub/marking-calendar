using System.Globalization;
using System.Text;
using System.Xml;

namespace MarkingCalendar.Core.Changes;

public static class AtomFeedWriter
{
    private const string AtomNamespace = "http://www.w3.org/2005/Atom";
    private static readonly TimeSpan MoscowOffset = TimeSpan.FromHours(3);

    public static string Write(ChangeHistory history, Uri changelogUrl, DateOnly today)
    {
        ArgumentNullException.ThrowIfNull(history);
        ArgumentNullException.ThrowIfNull(changelogUrl);
        var batches = history.Batches
            .OrderByDescending(batch => batch.CheckedAt)
            .Take(50)
            .ToArray();
        var output = new StringBuilder();
        using var text = new Utf8StringWriter(output);
        using var writer = XmlWriter.Create(text, new XmlWriterSettings
        {
            Indent = true,
            NewLineChars = "\n",
            OmitXmlDeclaration = false
        });

        writer.WriteStartDocument();
        writer.WriteStartElement("feed", AtomNamespace);
        writer.WriteElementString("title", AtomNamespace, "История изменений календаря маркировки");
        writer.WriteElementString("id", AtomNamespace, changelogUrl.AbsoluteUri);
        writer.WriteStartElement("author", AtomNamespace);
        writer.WriteElementString("name", AtomNamespace, "Руслан Керусов");
        writer.WriteEndElement();
        writer.WriteStartElement("link", AtomNamespace);
        writer.WriteAttributeString("href", changelogUrl.AbsoluteUri);
        writer.WriteEndElement();
        var feedUpdated = (batches.FirstOrDefault()?.CheckedAt ?? DateTimeOffset.UnixEpoch).ToOffset(MoscowOffset);
        writer.WriteElementString("updated", AtomNamespace, feedUpdated.ToString("O", CultureInfo.InvariantCulture));

        var summaryFactory = new ChangeSummaryFactory();
        foreach (var batch in batches)
        {
            var checkedAt = batch.CheckedAt.ToOffset(MoscowOffset);
            var summary = summaryFactory.Create(batch.Changes, 30, today, new HashSet<string>());
            writer.WriteStartElement("entry", AtomNamespace);
            writer.WriteElementString("title", AtomNamespace, ChangeMarkdownFormatter.BatchTitle(batch));
            var entryId = new Uri(changelogUrl, "#change-" + Uri.EscapeDataString(batch.Id));
            writer.WriteElementString("id", AtomNamespace, entryId.AbsoluteUri);
            writer.WriteElementString("updated", AtomNamespace, checkedAt.ToString("O", CultureInfo.InvariantCulture));
            writer.WriteStartElement("link", AtomNamespace);
            writer.WriteAttributeString("href", changelogUrl.AbsoluteUri);
            writer.WriteEndElement();
            writer.WriteStartElement("content", AtomNamespace);
            writer.WriteAttributeString("type", "text");
            writer.WriteString(ChangeSummaryTextFormatter.Format(summary, checkedAt, new HashSet<string>()));
            writer.WriteEndElement();
            writer.WriteEndElement();
        }

        writer.WriteEndElement();
        writer.WriteEndDocument();
        writer.Flush();
        return output.ToString();
    }

    private sealed class Utf8StringWriter(StringBuilder builder) : StringWriter(builder, CultureInfo.InvariantCulture)
    {
        public override Encoding Encoding => Encoding.UTF8;
    }
}
