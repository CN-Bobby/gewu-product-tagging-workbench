using System.Threading;

namespace GeWuDevControl;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        using var mutex = new Mutex(true, @"Local\GeWuLocalDevConsole", out var firstInstance);
        if (!firstInstance)
        {
            try
            {
                using var existing = EventWaitHandle.OpenExisting(@"Local\GeWuLocalDevConsole.Show");
                existing.Set();
                return;
            }
            catch
            {
                MessageBox.Show("本地工作台已在运行，请查看任务栏通知区域。", "格物本地工作台");
                return;
            }
        }
        using var showEvent = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\GeWuLocalDevConsole.Show");
        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using var form = new LocalDevConsoleForm(new LocalDevClient());
        var registration = ThreadPool.RegisterWaitForSingleObject(showEvent,
            (_, _) => { if (!form.IsDisposed && form.IsHandleCreated) form.BeginInvoke(form.OpenWorkbenchFromShortcut); },
            null, Timeout.Infinite, false);
        try { Application.Run(form); }
        finally { registration.Unregister(null); }
    }
}
