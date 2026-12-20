using GeWuDevControl;

static void Check(bool value, string name)
{
    if (!value) throw new Exception("FAILED: " + name);
    Console.WriteLine("PASS " + name);
}

var status = LocalDevClient.BuildArguments(@"D:\数据打标项目\scripts\local-dev.ps1", "Status");
Check(status[^1].Contains("-Action 'Status'"), "status action is passed to local script");
Check(status.Contains("-Command"), "script runs through the output-capturing wrapper");
Check(status[^1].Contains("*> $env:GEWU_LOCAL_DEV_CAPTURE"), "script output is captured outside process pipes");

var start = LocalDevClient.BuildArguments(@"D:\数据打标项目\scripts\local-dev.ps1", "Start");
Check(start[^1].Contains("-Action 'Start'"), "start action is passed to local script");
Check(!start[^1].Contains("-NoOpen"), "start opens the page in the browser by default");

var restart = LocalDevClient.BuildArguments(@"D:\数据打标项目\scripts\local-dev.ps1", "Restart");
Check(restart[^1].Contains("-Action 'Restart'"), "restart action is supported");

var stop = LocalDevClient.BuildArguments(@"D:\数据打标项目\scripts\local-dev.ps1", "Stop");
Check(stop[^1].Contains("-Action 'Stop'"), "stop action is passed");

var refused = false;
try { LocalDevClient.BuildArguments("runner.ps1", "PROD"); }
catch (ArgumentException) { refused = true; }
Check(refused, "legacy environment actions are not supported");

Check(!new LocalDevResult(1, "", "api_key=abcd password:secret").DisplayText.Contains("abcd"),
    "diagnostics hide credential-shaped values");

Check(LocalDevClient.WebUrl == "http://127.0.0.1:8896/", "single web entry uses port 8896");
