using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace GeWuDevControl;

public sealed record LocalDevResult(int ExitCode, string Output, string Error)
{
    public bool Success => ExitCode == 0;
    public string DisplayText
    {
        get
        {
            var value = string.Join(Environment.NewLine,
                new[] { Output.Trim(), Error.Trim() }.Where(item => item.Length > 0));
            value = Regex.Replace(value,
                "(?i)(api[_-]?key|secret|password|authorization|bearer|token)\\s*[:=]\\s*[^\\s,;]+",
                "$1=[已隐藏]");
            return value.Length > 5000 ? value[..5000] + "…" : value;
        }
    }
}

public sealed class LocalDevClient
{
    public const string ProjectRoot = @"D:\数据打标项目";
    public const string WebUrl = "http://127.0.0.1:8896/";
    public string Root => ProjectRoot;
    public string ScriptPath => Path.Combine(Root, "scripts", "local-dev.ps1");
    public string ConfigPath
    {
        get
        {
            var overridePath = Environment.GetEnvironmentVariable("GEWU_WORKBENCH_CONFIG");
            if (!string.IsNullOrWhiteSpace(overridePath)) return overridePath;
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "GeWuWorkbench", "workbench.json");
        }
    }
    public string DataRoot
    {
        get
        {
            try
            {
                if (File.Exists(ConfigPath))
                {
                    using var doc = JsonDocument.Parse(File.ReadAllText(ConfigPath));
                    if (doc.RootElement.TryGetProperty("data_dir", out var value) &&
                        value.GetString() is { Length: > 0 } configured)
                        return configured;
                }
            }
            catch { }
            return Path.Combine(Root, "local-dev-data");
        }
    }
    public string LogRoot => Path.Combine(DataRoot, "logs");

    public static IReadOnlyList<string> BuildArguments(string scriptPath, string action)
    {
        if (action is not ("Status" or "Start" or "Stop" or "Restart"))
            throw new ArgumentException("不支持的控制台操作。", nameof(action));
        var arguments = new List<string>
        {
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-Command", $"& {QuotePowerShellLiteral(scriptPath)} -Action '{action}'",
        };
        arguments[^1] += " *> $env:GEWU_LOCAL_DEV_CAPTURE";
        return arguments;
    }

    private static string QuotePowerShellLiteral(string value) => "'" + value.Replace("'", "''") + "'";

    public async Task<LocalDevResult> InvokeAsync(string action)
    {
        if (!File.Exists(ScriptPath))
            return new LocalDevResult(2, "", $"找不到本地工作台控制脚本：{ScriptPath}");

        var executable = Path.Combine(Environment.SystemDirectory,
            "WindowsPowerShell", "v1.0", "powershell.exe");
        var capturePath = Path.Combine(Path.GetTempPath(), $"gewu-local-dev-{Guid.NewGuid():N}.txt");
        var start = new ProcessStartInfo(executable)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            WorkingDirectory = Root,
        };
        start.Environment["PSModulePath"] = Path.Combine(Environment.SystemDirectory,
            "WindowsPowerShell", "v1.0", "Modules");
        start.Environment["GEWU_LOCAL_DEV_CAPTURE"] = capturePath;
        foreach (var argument in BuildArguments(ScriptPath, action))
            start.ArgumentList.Add(argument);

        Process? process = null;
        var cleanupAfterExit = false;
        try
        {
            process = new Process { StartInfo = start };
            process.Start();
            using var timeout = new CancellationTokenSource(action == "Status"
                ? TimeSpan.FromSeconds(30)
                : action == "Start" ? TimeSpan.FromMinutes(4) : TimeSpan.FromMinutes(2));
            try
            {
                await process.WaitForExitAsync(timeout.Token);
            }
            catch (OperationCanceledException)
            {
                if (!process.HasExited)
                {
                    cleanupAfterExit = true;
                    _ = CleanupCaptureAfterExitAsync(process, capturePath);
                    return new LocalDevResult(124, ReadCapture(capturePath),
                        "操作等待超时；没有强行结束启动或停止进程，请先刷新状态。");
                }
            }
            return new LocalDevResult(process.ExitCode, ReadCapture(capturePath), "");
        }
        catch (Exception exception)
        {
            return new LocalDevResult(3, "", exception.Message);
        }
        finally
        {
            if (!cleanupAfterExit)
            {
                process?.Dispose();
                TryDeleteCapture(capturePath);
            }
        }
    }

    private static string ReadCapture(string path)
    {
        try { return File.Exists(path) ? File.ReadAllText(path, Encoding.UTF8) : ""; }
        catch (IOException) { return ""; }
        catch (UnauthorizedAccessException) { return ""; }
    }

    private static async Task CleanupCaptureAfterExitAsync(Process process, string path)
    {
        try { await process.WaitForExitAsync(); }
        catch { }
        finally
        {
            process.Dispose();
            TryDeleteCapture(path);
        }
    }

    private static void TryDeleteCapture(string path)
    {
        try { File.Delete(path); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }
}
