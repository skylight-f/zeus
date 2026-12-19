using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

namespace Astra.Platform;

/// <summary>普通用户权限下的文件剪贴板、应用发现、故障转储与更新窗口入口；浏览器桥与 Git askpass 由独立 Rust 助手处理。</summary>
internal static class WindowsDesktopBridge
{
    // Windows 标准文件列表剪贴板格式。
    private const uint FileDropFormat = 15;

    /// <summary>只识别明确的桌面入口，其余参数交给安全组件处理。</summary>
    internal static bool TryRun(string[] args, out int exitCode)
    {
        exitCode = 0;
        bool clipboard = args.Length == 1 && args[0] == "--clipboard-files";
        bool discover = args.Length > 1 && args[0] == "--find-application";
        // 更新窗口使用独立入口，避免把原生消息或凭据协议解释成界面命令。
        bool updateProgress = args.Length == 1 && args[0] == "--update-progress";
        // 故障转储由独立守护调用，使用固定参数并保持普通用户权限。
        bool faultDump = args.Length == 3 && args[0] == "--fault-dump";
        if (!clipboard && !discover && !updateProgress && !faultDump) return false;
        try
        {
            if (clipboard) Console.Write(JsonSerializer.Serialize(ReadClipboardFiles()));
            else if (updateProgress) WindowsUpdateProgress.Run();
            else if (faultDump) WriteFaultDump(args[1], args[2]);
            else Console.Write(JsonSerializer.Serialize(FindInstalledApplications(args[1..])));
        }
        catch
        {
            // 不把凭据、剪贴板内容或本机路径写入错误日志。
            Console.Error.WriteLine("Astra Windows desktop operation failed.");
            exitCode = 1;
        }
        return true;
    }

    /// <summary>保存指定进程的线程栈转储及内存占用，不启用完整内存或权限提升。</summary>
    private static void WriteFaultDump(string processId, string target)
    {
        if (!int.TryParse(processId, out int pid) || pid <= 1 || pid == Environment.ProcessId || !Path.IsPathFullyQualified(target) || !target.EndsWith(".dmp", StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException();
        using Process process = Process.GetProcessById(pid);
        using FileStream dump = new(target, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        // MiniDumpNormal 包含各线程栈，不请求完整堆或其他进程的内存。
        if (!MiniDumpWriteDump(process.Handle, (uint)pid, dump.SafeFileHandle, 0, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        Console.Write(JsonSerializer.Serialize(new { pid, memoryKiB = process.WorkingSet64 / 1024 }));
    }

    /// <summary>Windows 自带 DbgHelp 提供线程栈转储，不引入外部崩溃 SDK。</summary>
    [DllImport("dbghelp.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool MiniDumpWriteDump(IntPtr process, uint pid, SafeFileHandle file, uint type, IntPtr exception, IntPtr userStreams, IntPtr callback);

    /// <summary>只读取标准应用注册位置，不执行注册表中的任何命令。</summary>
    private static string[] FindInstalledApplications(string[] names)
    {
        if (names.Length > 16 || names.Any(name => name.Length > 120 || name != Path.GetFileName(name) || name.Contains(':') || !name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))) throw new InvalidDataException();
        HashSet<string> paths = new(StringComparer.OrdinalIgnoreCase);
        foreach (RegistryHive hive in new[] { RegistryHive.CurrentUser, RegistryHive.LocalMachine })
        {
            foreach (RegistryView view in new[] { RegistryView.Registry64, RegistryView.Registry32 })
            {
                using RegistryKey root = RegistryKey.OpenBaseKey(hive, view);
                foreach (string name in names)
                {
                    using RegistryKey? entry = root.OpenSubKey($"Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\{name}");
                    if (entry?.GetValue(null) is not string value) continue;
                    string path = Environment.ExpandEnvironmentVariables(value).Trim().Trim('"');
                    if (Path.IsPathFullyQualified(path) && File.Exists(path)) paths.Add(Path.GetFullPath(path));
                }
            }
        }
        return paths.ToArray();
    }

    /// <summary>只打开签名属于腾讯的固定微信开发者工具；调用方不能提交命令、参数或环境。</summary>
    internal static object OpenWechatApplication(JsonElement request)
    {
        // 提示只用于发现同一安装目录；绝不执行提示中的批处理文件。
        HashSet<string> candidates = new(StringComparer.OrdinalIgnoreCase);
        if (request.TryGetProperty("cliPathHint", out JsonElement hint))
        {
            string cli = hint.GetString() ?? throw new ArgumentException("微信 CLI 路径提示无效。");
            cli = WindowsSecurityHelper.CanonicalPath(cli);
            if (!string.Equals(Path.GetFileName(cli), "cli.bat", StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("微信 CLI 路径提示必须指向 cli.bat。");
            candidates.Add(Path.Combine(Path.GetDirectoryName(cli)!, "wechatdevtools.exe"));
        }
        foreach (string application in FindInstalledApplications(["wechatdevtools.exe"])) candidates.Add(application);
        foreach (Environment.SpecialFolder location in new[] { Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86, Environment.SpecialFolder.LocalApplicationData })
        {
            string root = Environment.GetFolderPath(location);
            if (string.IsNullOrEmpty(root)) continue;
            foreach (string installation in new[] { "Tencent\\微信web开发者工具", "Tencent\\微信开发者工具", "Tencent\\WeChat DevTools", "微信web开发者工具", "WeChat DevTools", "Programs\\WeChat DevTools" })
                candidates.Add(Path.Combine(root, installation, "wechatdevtools.exe"));
        }

        // 所有验证失败均发生在启动前；只有确定产品身份的第一个候选可以产生一次启动。
        foreach (string candidate in candidates)
        {
            if (!File.Exists(candidate)) continue;
            string applicationPath = WindowsSecurityHelper.CanonicalPath(candidate);
            if (!string.Equals(Path.GetFileName(applicationPath), "wechatdevtools.exe", StringComparison.OrdinalIgnoreCase)) continue;
            string directory = Path.GetDirectoryName(applicationPath)!;
            string cliPath = WindowsSecurityHelper.CanonicalPath(Path.Combine(directory, "cli.bat"));
            if (!File.Exists(cliPath)) continue;
            using FileStream applicationLock = new(applicationPath, FileMode.Open, FileAccess.Read, FileShare.Read);
            using FileStream cliLock = new(cliPath, FileMode.Open, FileAccess.Read, FileShare.Read);
            JsonElement signature = JsonSerializer.SerializeToElement(WindowsSecurityHelper.VerifyAuthenticode(applicationPath));
            if (!signature.GetProperty("valid").GetBoolean() || !IsWechatProduct(signature.GetProperty("productName").GetString()) || !IsTencentPublisher(signature.GetProperty("subject").GetString())) continue;
            if (HasRunningWechatApplication(applicationPath)) return new { applicationPath, cliPath };

            // 原生进程启动不解释 shell，不继承 Astra 的授权令牌或运行时配置变量。
            ProcessStartInfo start = new(applicationPath) { UseShellExecute = false, WorkingDirectory = directory };
            start.Environment.Clear();
            foreach (string name in new[] { "SystemRoot", "WINDIR", "TEMP", "TMP", "APPDATA", "LOCALAPPDATA", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "COMSPEC", "USERNAME", "USERDOMAIN" })
                if (Environment.GetEnvironmentVariable(name) is string value) start.Environment[name] = value;
            start.Environment["PATH"] = Environment.GetFolderPath(Environment.SpecialFolder.System);
            using Process launched = Process.Start(start) ?? throw new InvalidOperationException("微信开发者工具启动结果未知，请核对应用后再操作。");
            // 真实进程句柄和映像文件锁保留到启动确认结束，拒绝把 PID 复用当成同一程序。
            _ = launched.SafeHandle;
            if (!SameProcessImage(launched, applicationPath) || !launched.WaitForInputIdle(10_000) || launched.HasExited)
                throw new InvalidOperationException("微信开发者工具已收到启动请求，但未能确认就绪；结果未知，不自动重试。");
            return new { applicationPath, cliPath };
        }
        throw new FileNotFoundException("未找到签名及产品身份可验证的微信开发者工具安装，请检查安装位置和签名。");
    }

    /// <summary>产品名来自通过签名校验的 PE 资源，只接纳明确的微信开发者工具名称。</summary>
    private static bool IsWechatProduct(string? product) => new[] { "微信开发者工具", "微信web开发者工具", "wechatdevtools", "WeChat DevTools" }.Contains(product?.Trim(), StringComparer.OrdinalIgnoreCase);

    /// <summary>签名主体的 CN 或 O 必须使用明确腾讯公司名，不能只匹配任意子串。</summary>
    private static bool IsTencentPublisher(string? subject) => subject is not null && Regex.IsMatch(subject, "(?:^|,\\s*)(?:CN|O)=\"?(?:Tencent Technology ?\\(Shenzhen\\) Company Limited|Tencent Technology ?\\(Shenzhen\\) Co\\.,? Ltd\\.?|腾讯科技[（(]深圳[）)]有限公司)\"?(?:,|$)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    /// <summary>只复用有 GUI 窗口且真实句柄仍对应同一签名映像的进程，不激活其他窗口。</summary>
    private static bool HasRunningWechatApplication(string applicationPath)
    {
        foreach (Process process in Process.GetProcessesByName("wechatdevtools"))
        {
            using (process)
            {
                try { if (SameProcessImage(process, applicationPath) && !process.HasExited && process.MainWindowHandle != IntPtr.Zero) return true; }
                catch (System.ComponentModel.Win32Exception) { /* 其他用户的进程不可查询，不把它当成可复用窗口。 */ }
                catch (InvalidOperationException) { /* 查询期间退出的进程不能证明应用已就绪。 */ }
            }
        }
        return false;
    }

    /// <summary>通过已持有的真实进程句柄读取完整映像路径，避免仅按进程名或 PID 判断身份。</summary>
    private static bool SameProcessImage(Process process, string applicationPath)
    {
        StringBuilder imagePath = new(32768);
        int characters = imagePath.Capacity;
        if (!QueryFullProcessImageNameW(process.SafeHandle, 0, imagePath, ref characters)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        return string.Equals(WindowsSecurityHelper.CanonicalPath(imagePath.ToString()), applicationPath, StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>Windows 提供的句柄级进程映像查询，不依赖 WMI 或可复用的 PID 快照。</summary>
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool QueryFullProcessImageNameW(SafeProcessHandle process, uint flags, StringBuilder path, ref int characters);

    /// <summary>从 Windows 文件列表读取路径，不把文件图标误当成图片附件。</summary>
    private static string[] ReadClipboardFiles()
    {
        if (!OpenClipboard(IntPtr.Zero)) throw new InvalidOperationException();
        try
        {
            IntPtr handle = GetClipboardData(FileDropFormat);
            if (handle == IntPtr.Zero) return [];
            uint count = DragQueryFileW(handle, uint.MaxValue, null, 0);
            if (count > 128) throw new InvalidDataException();
            List<string> paths = new();
            for (uint index = 0; index < count; index++)
            {
                uint length = DragQueryFileW(handle, index, null, 0);
                if (length is 0 or > 32767) throw new InvalidDataException();
                StringBuilder path = new((int)length + 1);
                if (DragQueryFileW(handle, index, path, (uint)path.Capacity) != length) throw new InvalidDataException();
                string value = path.ToString();
                if (!Path.IsPathFullyQualified(value)) throw new InvalidDataException();
                paths.Add(value);
            }
            return paths.ToArray();
        }
        finally { CloseClipboard(); }
    }

    /// <summary>在当前用户会话中读取剪贴板。</summary>
    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool OpenClipboard(IntPtr owner);
    /// <summary>释放剪贴板，避免影响用户后续复制操作。</summary>
    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseClipboard();
    /// <summary>取得系统托管的文件列表句柄。</summary>
    [DllImport("user32.dll")]
    private static extern IntPtr GetClipboardData(uint format);
    /// <summary>按索引读取 Unicode 文件路径。</summary>
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern uint DragQueryFileW(IntPtr drop, uint index, StringBuilder? file, uint characters);
}
