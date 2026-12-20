using System.Diagnostics;
using System.Drawing;

namespace GeWuDevControl;

public sealed class LocalDevConsoleForm : Form
{
    private static readonly Color Canvas = Color.FromArgb(243, 247, 244);
    private static readonly Color Ink = Color.FromArgb(32, 54, 45);
    private static readonly Color Muted = Color.FromArgb(91, 111, 101);
    private static readonly Color Green = Color.FromArgb(38, 105, 73);

    private readonly LocalDevClient _client;
    private readonly Label _state = new();
    private readonly TextBox _details = new();
    private readonly Label _message = new();
    private readonly Button _refresh = MakeButton("刷新状态", 108);
    private readonly Button _start = MakeButton("启动工作台", 120);
    private readonly Button _open = MakeButton("打开工作台", 120);
    private readonly Button _stop = MakeButton("停止工作台", 120);
    private readonly Button _openProject = MakeButton("打开项目文件夹", 142);
    private readonly Button _openData = MakeButton("打开数据目录", 128);
    private readonly Button _openLogs = MakeButton("查看运行日志", 128);
    private readonly NotifyIcon _tray;
    private readonly System.Windows.Forms.Timer _timer;
    private readonly Icon _appIcon = LoadAppIcon();
    private bool _busy;
    private bool _exitRequested;

    public LocalDevConsoleForm(LocalDevClient client)
    {
        _client = client;
        Text = "格物 · 本地工作台控制台";
        Font = new Font("Microsoft YaHei UI", 10f);
        BackColor = Canvas;
        ForeColor = Ink;
        Size = new Size(790, 680);
        MinimumSize = new Size(660, 570);
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.Dpi;
        Icon = _appIcon;

        var page = new TableLayoutPanel
        {
            Dock = DockStyle.Fill, Padding = new Padding(24), ColumnCount = 1, RowCount = 6,
            BackColor = Canvas,
        };
        page.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        page.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        page.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        page.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        page.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        page.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        page.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        Controls.Add(page);

        var heading = Stack();
        heading.Controls.Add(MakeLabel("格物 · 本地工作台控制台", 19, true, Ink));
        heading.Controls.Add(MakeLabel("在这里查看、启动、打开或停止 D 盘这一份工作台。", 10, false, Muted));
        page.Controls.Add(heading, 0, 0);

        var statusCard = Card();
        statusCard.Controls.Add(MakeLabel("运行状态", 11, true, Muted));
        _state.AutoSize = true;
        _state.Font = new Font("Microsoft YaHei UI", 16, FontStyle.Bold);
        _state.ForeColor = Muted;
        _state.Margin = new Padding(0, 7, 0, 11);
        statusCard.Controls.Add(_state);
        statusCard.Controls.Add(MakeLabel("源码：" + _client.Root, 9.5f, false, Muted));
        statusCard.Controls.Add(MakeLabel("数据：" + _client.DataRoot, 9.5f, false, Muted));
        page.Controls.Add(statusCard, 0, 1);

        var controls = Card();
        controls.Controls.Add(MakeLabel("工作台控制", 11, true, Muted));
        var primary = ButtonRow();
        _start.BackColor = Green;
        _start.ForeColor = Color.White;
        _start.Click += async (_, _) => await StartAndOpenAsync();
        _refresh.Click += async (_, _) => await RunActionAsync("Status", "状态已刷新。");
        _open.Click += (_, _) => OpenTarget(LocalDevClient.WebUrl, "浏览器未能打开工作台。");
        _stop.Click += async (_, _) => await StopAsync();
        primary.Controls.AddRange([_refresh, _start, _open, _stop]);
        controls.Controls.Add(primary);

        var folders = ButtonRow();
        _openProject.Click += (_, _) => OpenFolder(_client.Root);
        _openData.Click += (_, _) => OpenFolder(_client.DataRoot);
        _openLogs.Click += (_, _) => OpenFolder(_client.LogRoot);
        folders.Controls.AddRange([_openProject, _openData, _openLogs]);
        controls.Controls.Add(folders);
        page.Controls.Add(controls, 0, 2);

        var detailCard = new Panel
        {
            Dock = DockStyle.Fill,
            BackColor = Color.White,
            Padding = new Padding(16),
            Margin = new Padding(0, 13, 0, 0),
        };
        var detailTitle = MakeLabel("最近一次检查或操作", 11, true, Muted);
        detailTitle.Dock = DockStyle.Top;
        _details.Dock = DockStyle.Fill;
        _details.Multiline = true;
        _details.ReadOnly = true;
        _details.ScrollBars = ScrollBars.Vertical;
        _details.WordWrap = true;
        _details.BackColor = Color.FromArgb(250, 251, 250);
        _details.BorderStyle = BorderStyle.FixedSingle;
        _details.Font = new Font("Microsoft YaHei UI", 9.5f);
        _details.Margin = new Padding(0, 10, 0, 0);
        detailCard.Controls.Add(_details);
        detailCard.Controls.Add(detailTitle);
        page.Controls.Add(detailCard, 0, 3);

        _message.AutoSize = true;
        _message.ForeColor = Muted;
        _message.MaximumSize = new Size(700, 0);
        _message.Margin = new Padding(2, 10, 2, 8);
        page.Controls.Add(_message, 0, 4);
        page.Controls.Add(MakeLabel("关闭窗口会收起到任务栏通知区域；退出控制台不会停止工作台。再次双击入口会直接打开页面。", 9, false, Muted), 0, 5);

        var menu = new ContextMenuStrip();
        menu.Items.Add("显示控制台", null, (_, _) => RestoreFromTray());
        menu.Items.Add("退出控制台", null, (_, _) => ExitPanel());
        _tray = new NotifyIcon
        {
            Icon = _appIcon,
            Text = "格物本地工作台控制台",
            ContextMenuStrip = menu,
            Visible = true,
        };
        _tray.DoubleClick += (_, _) => RestoreFromTray();
        _timer = new System.Windows.Forms.Timer { Interval = 20000 };
        _timer.Tick += async (_, _) => await RunActionAsync("Status", "状态已刷新。");
        _timer.Start();
        Shown += async (_, _) => await OpenWorkbenchAsync();
        FormClosing += (_, args) =>
        {
            if (!_exitRequested && args.CloseReason != CloseReason.WindowsShutDown)
            {
                args.Cancel = true;
                Hide();
            }
        };
        FormClosed += (_, _) =>
        {
            _timer.Dispose();
            _tray.Visible = false;
            _tray.Dispose();
            menu.Dispose();
        };
    }

    private static Icon LoadAppIcon()
    {
        using var stream = typeof(LocalDevConsoleForm).Assembly.GetManifestResourceStream("GeWuDevControl.app.ico");
        return stream is null ? SystemIcons.Application : new Icon(stream);
    }

    private static Button MakeButton(string text, int width) => new()
    {
        Text = text, Width = width, Height = 40, FlatStyle = FlatStyle.Flat,
        BackColor = Color.White, ForeColor = Ink, UseVisualStyleBackColor = false,
        Margin = new Padding(0, 0, 9, 9),
    };

    private static Label MakeLabel(string text, float size, bool bold, Color color) => new()
    {
        Text = text, AutoSize = true, ForeColor = color,
        Font = new Font("Microsoft YaHei UI", size, bold ? FontStyle.Bold : FontStyle.Regular),
        Margin = new Padding(0, 0, 0, 6),
    };

    private static FlowLayoutPanel Stack() => new()
    {
        AutoSize = true, Dock = DockStyle.Top, FlowDirection = FlowDirection.TopDown,
        WrapContents = false, Margin = Padding.Empty,
    };

    private static FlowLayoutPanel Card()
    {
        var card = Stack();
        card.BackColor = Color.White;
        card.Padding = new Padding(16);
        card.Margin = new Padding(0, 13, 0, 0);
        return card;
    }

    private static FlowLayoutPanel ButtonRow() => new()
    {
        AutoSize = true, Dock = DockStyle.Top, FlowDirection = FlowDirection.LeftToRight,
        WrapContents = true, Margin = new Padding(0, 10, 0, 0),
    };

    private async Task StartAndOpenAsync()
    {
        if (_busy) return;
        _busy = true;
        SetButtonsEnabled(false);
        try
        {
            _message.Text = "正在启动本地服务并打开页面…";
            var result = await _client.InvokeAsync("Start");
            _details.Text = result.DisplayText.Length == 0 ? "脚本没有返回文字。" : result.DisplayText;
            if (result.Success)
            {
                _message.Text = "工作台已启动，页面已在浏览器打开。关闭此窗口会收起到任务栏通知区域。";
                Hide();
            }
            else
            {
                _message.Text = $"启动没有完成（代码 {result.ExitCode}）。请查看上方原因。";
                SetStatus(false, result.Output);
                Show();
                WindowState = FormWindowState.Normal;
                Activate();
            }
        }
        catch (Exception exception)
        {
            _state.Text = "状态不可用";
            _state.ForeColor = Color.FromArgb(166, 103, 28);
            _details.Text = exception.Message;
            _message.Text = "工作台启动失败；详细原因见上方。";
        }
        finally
        {
            _busy = false;
            SetButtonsEnabled(true);
        }
    }

    /// <summary>Double-clicking the shortcut (or the first launch) ensures the service is up and the page is open.</summary>
    public async Task OpenWorkbenchAsync()
    {
        if (_busy) return;
        _busy = true;
        SetButtonsEnabled(false);
        try
        {
            var status = await _client.InvokeAsync("Status");
            if (status.Success)
            {
                _details.Text = status.DisplayText;
                SetStatus(true, status.Output);
                _message.Text = "工作台已在运行，已在浏览器打开。";
                OpenTarget(LocalDevClient.WebUrl, "浏览器未能打开工作台。");
                Hide();
                return;
            }
            _details.Text = status.DisplayText.Length == 0 ? "正在启动本地服务…" : status.DisplayText;
            var started = await _client.InvokeAsync("Start");
            if (started.Success)
            {
                _details.Text = started.DisplayText;
                var refreshed = await _client.InvokeAsync("Status");
                SetStatus(refreshed.Success, refreshed.Output);
                _message.Text = "工作台已启动，页面已在浏览器打开。关闭此窗口会收起到任务栏通知区域。";
                Hide();
            }
            else
            {
                _details.Text = started.DisplayText.Length == 0 ? "启动失败。" : started.DisplayText;
                _message.Text = $"启动没有完成（代码 {started.ExitCode}）。请查看上方原因。";
                SetStatus(false, started.Output);
                Show();
                WindowState = FormWindowState.Normal;
                Activate();
            }
        }
        catch (Exception exception)
        {
            _state.Text = "状态不可用";
            _state.ForeColor = Color.FromArgb(166, 103, 28);
            _details.Text = exception.Message;
            _message.Text = "工作台启动失败；详细原因见上方。";
        }
        finally
        {
            _busy = false;
            SetButtonsEnabled(true);
        }
    }

    private async Task RunActionAsync(string action, string successMessage)
    {
        if (_busy) return;
        _busy = true;
        SetButtonsEnabled(false);
        try
        {
            _message.Text = action switch
            {
                "Start" => "正在启动本地服务并检查就绪状态…",
                "Stop" => "正在停止由本入口记录的本地服务…",
                _ => "正在检查本地服务状态…",
            };
            var result = await _client.InvokeAsync(action);
            _details.Text = result.DisplayText.Length == 0 ? "脚本没有返回文字。" : result.DisplayText;
            if (action == "Status")
            {
                SetStatus(result.Success, result.Output);
                _message.Text = result.Success ? successMessage
                    : result.Output.Contains("已停止") ? "工作台当前已停止。可以点“启动工作台”启动。"
                    : "工作台未完整就绪；可以查看上方信息或尝试启动。";
            }
            else
            {
                var actionDetails = result.DisplayText;
                _message.Text = result.Success ? successMessage : $"操作没有完成（代码 {result.ExitCode}）。请查看上方原因。";
                var status = await _client.InvokeAsync("Status");
                var statusDetails = status.DisplayText.Length == 0 ? "脚本没有返回文字。" : status.DisplayText;
                _details.Text = string.Join(Environment.NewLine + Environment.NewLine + "—— 状态复核 ——" + Environment.NewLine,
                    new[] { actionDetails, statusDetails }.Where(value => value.Length > 0));
                SetStatus(status.Success, status.Output);
            }
        }
        catch (Exception exception)
        {
            _state.Text = "状态不可用";
            _state.ForeColor = Color.FromArgb(166, 103, 28);
            _details.Text = exception.Message;
            _message.Text = "控制台操作失败；详细原因见上方。";
        }
        finally
        {
            _busy = false;
            SetButtonsEnabled(true);
        }
    }

    private void SetStatus(bool success, string output)
    {
        _state.Text = success ? "运行中 · 页面与数据身份匹配"
            : output.Contains("已停止") ? "已停止"
            : output.Contains("未完整就绪") ? "服务未完整就绪 · 请查看检查结果"
            : "未运行或状态检查失败";
        _state.ForeColor = success ? Green : output.Contains("未完整就绪")
            ? Color.FromArgb(166, 103, 28) : Muted;
    }

    private void SetButtonsEnabled(bool enabled)
    {
        foreach (var button in new[] { _refresh, _start, _open, _stop, _openProject, _openData, _openLogs })
            button.Enabled = enabled;
        _start.BackColor = enabled ? Green : Color.FromArgb(221, 229, 222);
        _start.ForeColor = enabled ? Color.White : Muted;
    }

    private async Task StopAsync()
    {
        if (_busy) return;
        var answer = MessageBox.Show(this,
            "确定停止本地工作台吗？当前页面中的任务可能中断。控制脚本只会停止记录为本工作区启动、且路径和端口核对匹配的进程。",
            "停止本地工作台", MessageBoxButtons.YesNo, MessageBoxIcon.Warning,
            MessageBoxDefaultButton.Button2);
        if (answer == DialogResult.Yes)
            await RunActionAsync("Stop", "停止操作已结束；请核对当前状态。");
    }

    private void OpenFolder(string path)
    {
        if (!Directory.Exists(path))
        {
            _message.Text = "这个目录尚未创建：" + path;
            return;
        }
        OpenTarget(path, "文件夹未能打开。");
    }

    private void OpenTarget(string path, string errorMessage)
    {
        try
        {
            Process.Start(new ProcessStartInfo(path) { UseShellExecute = true });
            _message.Text = "已打开：" + path;
        }
        catch (Exception exception)
        {
            _message.Text = errorMessage + " " + exception.Message;
        }
    }

    public void RestoreFromTray()
    {
        Show();
        WindowState = FormWindowState.Normal;
        Activate();
    }

    public async void OpenWorkbenchFromShortcut()
    {
        if (IsDisposed) return;
        await OpenWorkbenchAsync();
    }

    private void ExitPanel()
    {
        _exitRequested = true;
        Close();
    }
}
