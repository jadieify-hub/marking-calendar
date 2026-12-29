using MarkingCalendar.Infrastructure.Storage;
using Velopack;

namespace MarkingCalendar.App;

public static class Program
{
    [STAThread]
    public static void Main()
    {
        VelopackApp.Build().Run();
        using var profile = AppPaths.ForCurrentUser().TryAcquireProfile();
        if (profile is null)
        {
            System.Windows.MessageBox.Show("Календарь уже открыт. Перейдите в запущенное окно.", "Календарь маркировки");
            return;
        }

        var application = new App();
        application.Run();
    }
}
