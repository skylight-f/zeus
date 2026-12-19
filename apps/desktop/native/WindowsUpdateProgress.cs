using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Windows.Forms;

namespace Zeus.Platform;

/// <summary>承载既有更新协议的 Windows 原生窗口；不下载、不安装，也不决定重试策略。</summary>
internal sealed class WindowsUpdateProgress : Form
{
    /// <summary>置顶保持在主窗口之上，避免后台辅助进程被前景窗口遮挡。</summary>
    private const uint SwpNoMove = 0x0002;
    private const uint SwpNoSize = 0x0001;
    private const uint SwpNoZOrder = 0x0004;
    private const uint SwpNoActivate = 0x0010;
    private const uint SwpFrameChanged = 0x0020;
    private const uint SwpShowWindow = 0x0040;
    private static readonly IntPtr TopmostWindow = new(-1);

    /// <summary>原生窗口覆盖层需要显式置顶和激活，不能依赖另一个进程的前台状态。</summary>
    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetWindowPos(IntPtr window, IntPtr insertAfter, int x, int y, int width, int height, uint flags);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetForegroundWindow(IntPtr window);

    /// <summary>Windows 11 与较新 Windows 10 支持通过 DWM 调整标题栏配色和窗口圆角。</summary>
    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

    private readonly Font baseFont;
    private readonly Font headingFont;
    private readonly Font smallFont;
    private readonly Font monoFont;
    private UiPalette palette;

    // 所有显示内容和动作都来自主进程的既有状态机。
    private readonly Panel surface = new() { Dock = DockStyle.Fill, AutoScroll = true, TabStop = false };
    private readonly StatusBadge badge;
    private readonly Label heading = new() { AutoSize = false, UseMnemonic = false, AutoEllipsis = false };
    private readonly Label detail = new() { AutoSize = false, UseMnemonic = false, AutoEllipsis = false };
    private readonly Label releaseNotes = new() { AutoSize = false, UseMnemonic = false, AutoEllipsis = false };
    private readonly Label progressCaption = new() { AutoSize = false, UseMnemonic = false, AutoEllipsis = true };
    private readonly Label progressText = new() { AutoSize = false, UseMnemonic = false, AutoEllipsis = false, TextAlign = ContentAlignment.MiddleRight };
    private readonly ModernProgressBar progressBar;
    private readonly TextBox technicalInput = new()
    {
        BorderStyle = BorderStyle.None,
        Multiline = true,
        ReadOnly = true,
        WordWrap = true,
        // 原生滚动条会破坏圆角输入区的观感；多行文本仍可用滚轮和键盘滚动。
        ScrollBars = ScrollBars.None,
        ShortcutsEnabled = true,
        TabStop = true,
    };
    private readonly FieldBox technicalField;
    // 用户主动补充复现步骤；故障界面中的草稿和正文不会自动填入此处。
    private readonly Label reproductionLabel = new() { AutoSize = false, UseMnemonic = false, AutoEllipsis = false, Visible = false };
    // 文本材料有界，原始故障现场和重试身份保持不变。
    private readonly TextBox reproductionInput = new()
    {
        BorderStyle = BorderStyle.None,
        Multiline = true,
        AcceptsReturn = true,
        WordWrap = true,
        ScrollBars = ScrollBars.None,
        MaxLength = 4000,
        TabStop = true,
    };
    private readonly FieldBox reproductionField;
    private readonly ModernButton primary;
    private readonly ModernButton secondary;
    private readonly LinkButton detailsToggle;
    private readonly LinkButton copyDetails;
    // 可见性与语言只影响显示，不能产生新的业务操作。
    private bool english;
    private bool quitting;
    private bool expanded;
    private bool fitting;
    private bool chromeApplied;
    private bool chromeDark;
    private bool chromeHighContrast;
    private string currentState = "checking";
    private string primaryAction = "close";
    private string secondaryAction = "later";
    // 窗口未显示时子控件的 Visible 读取值恒为 false，布局改用显式分区开关。
    private bool progressVisible;
    private bool progressLabelsVisible;
    private bool releaseNotesVisible;
    private bool detailsRowVisible;
    private bool technicalVisible;
    private bool reproductionVisible;
    private bool primaryVisible;
    private bool secondaryVisible;

    /// <summary>后台状态刷新显示窗口时不抢焦点；用户显式 show 才调用 Activate。</summary>
    protected override bool ShowWithoutActivation => true;

    /// <summary>为系统控件建立单独 STA 消息线程，不改变安全程序的控制台入口。</summary>
    internal static void Run()
    {
        // 保留线程失败，避免界面崩溃仍向主进程报告正常退出。
        Exception? failure = null;
        Thread thread = new(() =>
        {
            try
            {
                Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                using WindowsUpdateProgress window = new();
                _ = window.Handle;
                _ = Task.Run(window.ReadCommands);
                // 消息循环实际处理回调后才确认就绪，主进程不会把进程创建当作窗口可用。
                window.BeginInvoke(() => Emit("ready"));
                // 无主窗口启动消息循环，避免 Application.Run(form) 自动激活窗口。
                Application.Run();
            }
            catch (Exception error) { failure = error; }
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        thread.Join();
        if (failure is not null) throw new InvalidOperationException("Windows update window failed.", failure);
    }

    /// <summary>手动布局保证各平台统一层级，并为键盘、屏幕阅读器保留标准控件语义。</summary>
    private WindowsUpdateProgress()
    {
        palette = BuildPalette(false);
        baseFont = new Font("Segoe UI", 9.75f, FontStyle.Regular, GraphicsUnit.Point);
        smallFont = new Font("Segoe UI", 9f, FontStyle.Regular, GraphicsUnit.Point);
        monoFont = new Font("Consolas", 9f, FontStyle.Regular, GraphicsUnit.Point);
        headingFont = HasFontFamily("Segoe UI Semibold")
            ? new Font("Segoe UI Semibold", 13f, FontStyle.Regular, GraphicsUnit.Point)
            : new Font("Segoe UI", 13f, FontStyle.Bold, GraphicsUnit.Point);

        heading.Font = headingFont;
        detail.Font = baseFont;
        releaseNotes.Font = baseFont;
        progressCaption.Font = smallFont;
        progressText.Font = smallFont;
        reproductionLabel.Font = smallFont;
        technicalInput.Font = monoFont;
        reproductionInput.Font = baseFont;

        badge = new StatusBadge(palette);
        progressBar = new ModernProgressBar(palette);
        technicalField = new FieldBox(technicalInput, palette);
        reproductionField = new FieldBox(reproductionInput, palette);
        primary = new ModernButton(palette) { Primary = true, Font = baseFont };
        secondary = new ModernButton(palette) { Font = baseFont };
        detailsToggle = new LinkButton(palette) { HasChevron = true, Font = smallFont };
        copyDetails = new LinkButton(palette) { Font = smallFont };

        Text = "Astra";
        AutoScaleMode = AutoScaleMode.None;
        DoubleBuffered = true;
        TopMost = true;
        ShowIcon = false;
        ClientSize = new Size(S(520), S(240));
        MinimumSize = new Size(S(440), S(140));
        StartPosition = FormStartPosition.CenterScreen;
        MaximizeBox = false;

        surface.Controls.AddRange([
            badge, heading, detail, releaseNotes,
            progressCaption, progressText, progressBar,
            detailsToggle, copyDetails, technicalField,
            reproductionLabel, reproductionField,
            secondary, primary,
        ]);
        Controls.Add(surface);
        detailsToggle.TabIndex = 0;
        copyDetails.TabIndex = 1;
        technicalInput.TabIndex = 2;
        reproductionInput.TabIndex = 3;
        primary.TabIndex = 4;
        secondary.TabIndex = 5;

        primary.Click += (_, _) => PerformAction(primaryAction);
        secondary.Click += (_, _) => PerformAction(secondaryAction);
        detailsToggle.Click += (_, _) => { expanded = !expanded; RefreshDetails(); FitContent(); };
        copyDetails.Click += (_, _) =>
        {
            // 只在用户点击时写剪贴板；剪贴板被其他程序占用时保留可选中文本。
            try { if (technicalInput.TextLength > 0) Clipboard.SetText(technicalInput.Text); }
            catch (ExternalException) { technicalInput.Focus(); technicalInput.SelectAll(); }
        };
        FormClosing += (_, eventArgs) =>
        {
            if (quitting) return;
            eventArgs.Cancel = true;
            Hide();
            Emit("closed");
        };
        progressBar.Visible = progressCaption.Visible = progressText.Visible = false;
        releaseNotes.Visible = false;
        detailsToggle.Visible = copyDetails.Visible = technicalField.Visible = false;
        reproductionLabel.Visible = reproductionField.Visible = false;
        primary.Visible = secondary.Visible = false;
        ApplyAppearance(false);
        RefreshDetails();
    }

    /// <summary>Esc 与关闭按钮都只隐藏窗口，下载和安装状态仍由主进程维护。</summary>
    protected override bool ProcessCmdKey(ref Message message, Keys keyData)
    {
        if (keyData != Keys.Escape) return base.ProcessCmdKey(ref message, keyData);
        Hide();
        Emit("closed");
        return true;
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        ApplyWindowChrome();
    }

    protected override void OnResize(EventArgs e)
    {
        base.OnResize(e);
        if (fitting || !IsHandleCreated) return;
        int required = LayoutContent(ClientSize.Width, true);
        surface.AutoScrollMinSize = required > ClientSize.Height ? new Size(0, required) : Size.Empty;
    }

    protected override void OnDpiChanged(DpiChangedEventArgs e)
    {
        base.OnDpiChanged(e);
        if (IsHandleCreated) FitContent();
    }

    /// <summary>标准输入关闭时释放窗口与程序，防止旧安装目录的 exe 被进度窗口占用。</summary>
    private async Task ReadCommands()
    {
        try
        {
            // 主进程协议按行传输；逐字符限制避免无界行输入占满辅助程序内存。
            using StreamReader input = new(Console.OpenStandardInput(), Encoding.UTF8);
            StringBuilder line = new();
            char[] character = new char[1];
            while (await input.ReadAsync(character, 0, 1) > 0)
            {
                if (character[0] != '\n')
                {
                    if (line.Length >= 128 * 1024) throw new InvalidDataException();
                    line.Append(character[0]);
                    continue;
                }
                using JsonDocument document = JsonDocument.Parse(line.ToString());
                JsonElement command = document.RootElement.Clone();
                line.Clear();
                BeginInvoke(() => HandleCommand(command));
            }
        }
        catch (Exception error) when (error is IOException or JsonException or InvalidDataException or InvalidOperationException)
        {
            Console.Error.WriteLine("Windows update window input closed or invalid.");
        }
        finally
        {
            if (!IsDisposed) try { BeginInvoke(Quit); } catch (InvalidOperationException) { /* 窗口已结束。 */ }
        }
    }

    /// <summary>严格按既有协议分派显示命令；Windows 重启由独立 NSIS 安装器负责。</summary>
    private void HandleCommand(JsonElement command)
    {
        if (command.ValueKind != JsonValueKind.Object) return;
        english = GetText(command, "language") == "en-US";
        ApplyAppearance(GetText(command, "appearance") == "dark");
        switch (GetText(command, "type"))
        {
            case "show":
                RevealWindow(activate: true);
                break;
            case "hide": Hide(); break;
            case "quit": Quit(); break;
            case "state": ApplyState(command); break;
            // 不接受路径或 PID 启动程序：Windows 安装接力不经过界面助手。
            case "relaunch": Console.Error.WriteLine("Windows update relaunch requires the installer."); break;
        }
    }

    /// <summary>将状态映射到系统控件；失败是否允许重试只能使用主进程明确授权。</summary>
    private void ApplyState(JsonElement command)
    {
        currentState = GetText(command, "state");
        bool editable = IsTrue(command, "reproductionEnabled");
        reproductionInput.Text = GetText(command, "reproduction");
        reproductionInput.ReadOnly = !editable;
        reproductionLabel.Text = english ? "Reproduction steps or minimal example (optional, up to 4000 characters)" : "复现步骤或最小示例（可选，最多4000字符）";
        reproductionInput.AccessibleName = reproductionLabel.Text;
        bool showReproduction = (currentState is "fault-saved" or "fault-pending") && (editable || reproductionInput.TextLength > 0);
        reproductionVisible = showReproduction;
        reproductionLabel.Visible = reproductionField.Visible = showReproduction;
        Text = english ? "Astra Software Update" : "Astra 软件更新";
        heading.Text = GetText(command, "title");
        detail.Text = GetText(command, "detail");
        releaseNotes.Text = GetText(command, "releaseNotes");
        releaseNotesVisible = releaseNotes.Text.Length > 0;
        releaseNotes.Visible = releaseNotesVisible;
        progressCaption.Text = GetText(command, "progressCaption");
        progressText.Text = GetText(command, "progressText");
        technicalInput.AccessibleName = english ? "Technical details" : "技术详情";
        if (technicalInput.Text != GetText(command, "technicalDetail")) expanded = false;
        technicalInput.Text = GetText(command, "technicalDetail");
        bool showProgress = currentState is "checking" or "updating" or "downloading" or "verifying" or "installing" or "fault-restarting" or "fault-capturing" or "fault-uploading";
        double fraction = 0;
        bool hasProgress = command.TryGetProperty("progress", out JsonElement value) && value.ValueKind == JsonValueKind.Number && value.TryGetDouble(out fraction) && double.IsFinite(fraction);
        if (hasProgress)
        {
            progressBar.IsMarquee = false;
            progressBar.ProgressValue = (float)Math.Clamp(fraction, 0, 1);
        }
        else progressBar.IsMarquee = true;
        bool hasProgressLabels = progressCaption.Text.Length > 0 || progressText.Text.Length > 0;
        progressVisible = showProgress;
        progressLabelsVisible = showProgress && hasProgressLabels;
        progressBar.Visible = progressVisible;
        progressCaption.Visible = progressText.Visible = progressLabelsVisible;
        progressBar.AccessibleName = progressCaption.Text.Length > 0 ? progressCaption.Text : heading.Text;
        badge.Kind = BadgeForState(currentState);
        (primaryAction, secondaryAction) = currentState switch
        {
            "fault-pending" => ("fault_report", "close"),
            "fault-uploading" => ("", "close"),
            "fault-reported" => ("close", ""),
            "fault-saved" => ("fault_report", "fault_restart"),
            "fault-capture-failed" => ("fault_retry_capture", "fault_restart"),
            "fault-restarting" => ("", "fault_restart"),
            "available" => ("download", "later"),
            "manual" => ("open_download_page", "later"),
            "downloaded" => ("open_installer", "later"),
            "ready" => ("restart", "later"),
            "upToDate" => ("close", ""),
            "failed" => (IsTrue(command, "canRetry") ? "retry" : "check", "close"),
            "downloading" => ("", IsTrue(command, "canReconnect") ? "reconnect" : "later"),
            _ => ("", ""),
        };
        primaryVisible = primaryAction.Length > 0;
        secondaryVisible = secondaryAction.Length > 0;
        primary.Visible = primaryVisible;
        secondary.Visible = secondaryVisible;
        primary.Enabled = secondary.Enabled = true;
        primary.Text = Localized(primaryAction);
        secondary.Text = Localized(secondaryAction);
        AcceptButton = primaryVisible ? primary : null;
        RefreshDetails();
        FitContent();
        if ((!command.TryGetProperty("present", out JsonElement present) || present.ValueKind != JsonValueKind.False) && !Visible && WindowState != FormWindowState.Minimized) RevealWindow(activate: false);
    }

    /// <summary>显示并置顶进度窗口；只有用户主动打开时才同时激活到前台。</summary>
    private void RevealWindow(bool activate)
    {
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        if (!Visible) Show();
        SetWindowPos(Handle, TopmostWindow, 0, 0, 0, 0, SwpNoMove | SwpNoSize | SwpShowWindow | (activate ? 0u : SwpNoActivate));
        if (!activate) return;
        Activate();
        SetForegroundWindow(Handle);
    }

    /// <summary>详情只在失败状态出现，文本可选择复制，按钮提供键盘访问。</summary>
    private void RefreshDetails()
    {
        bool canShowDetails = currentState == "failed" && technicalInput.TextLength > 0;
        detailsRowVisible = canShowDetails;
        technicalVisible = canShowDetails && expanded;
        detailsToggle.Visible = detailsRowVisible;
        copyDetails.Visible = detailsRowVisible && expanded;
        technicalField.Visible = technicalVisible;
        detailsToggle.Expanded = expanded;
        detailsToggle.Text = english ? expanded ? "Hide Details" : "Show Details" : expanded ? "收起详情" : "查看详情";
        copyDetails.Text = english ? "Copy Details" : "复制详情";
    }

    /// <summary>保持用户当前宽度；高度随换行和详情变化，超过屏幕时由滚动容器承载。</summary>
    private void FitContent()
    {
        int minWidth = S(460);
        int width = Math.Max(minWidth, ClientSize.Width);
        int required = LayoutContent(width, applyBounds: false);
        int maxHeight = Math.Max(S(160), Screen.FromControl(this).WorkingArea.Height - S(96));
        int height = Math.Clamp(required, S(150), maxHeight);
        fitting = true;
        try
        {
            if (ClientSize.Width != width || ClientSize.Height != height) ClientSize = new Size(width, height);
            surface.AutoScrollPosition = Point.Empty;
            surface.AutoScrollMinSize = required > height ? new Size(0, required) : Size.Empty;
        }
        finally { fitting = false; }
        LayoutContent(width, applyBounds: true);
    }

    /// <summary>按可见分区逐行排布内容，避免隐藏控件仍占用行高。</summary>
    private int LayoutContent(int width, bool applyBounds)
    {
        int padX = S(24), padTop = S(22), padBottom = S(20);
        int contentWidth = Math.Max(S(120), width - padX * 2);
        int x = padX;
        int y = padTop;
        int right = x + contentWidth;

        int badgeSize = S(34);
        int headingX = x + badgeSize + S(14);
        int headingWidth = Math.Max(S(120), width - headingX - padX);
        int headingHeight = Math.Max(headingFont.Height, WrapHeight(heading.Text, headingFont, headingWidth) + S(2));
        int headerHeight = Math.Max(badgeSize, headingHeight);
        if (applyBounds)
        {
            badge.Bounds = new Rectangle(x, y + (headerHeight - badgeSize) / 2, badgeSize, badgeSize);
            heading.Bounds = new Rectangle(headingX, y + (headerHeight - headingHeight) / 2, headingWidth, headingHeight);
        }
        y += headerHeight;

        if (releaseNotesVisible)
        {
            y += S(10);
            int notesHeight = Math.Max(baseFont.Height, WrapHeight(releaseNotes.Text, baseFont, contentWidth) + S(2));
            if (applyBounds) releaseNotes.Bounds = new Rectangle(x, y, contentWidth, notesHeight);
            y += notesHeight;
        }

        if (detail.Text.Length > 0)
        {
            y += S(10);
            int detailHeight = Math.Max(baseFont.Height, WrapHeight(detail.Text, baseFont, contentWidth) + S(2));
            if (applyBounds) detail.Bounds = new Rectangle(x, y, contentWidth, detailHeight);
            y += detailHeight;
        }

        if (progressVisible)
        {
            y += S(16);
            int barHeight = S(6);
            if (progressLabelsVisible)
            {
                int lineHeight = smallFont.Height + S(2);
                int valueWidth = 0;
                if (progressText.Text.Length > 0)
                    valueWidth = Math.Max(S(44), TextRenderer.MeasureText(progressText.Text, smallFont, new Size(int.MaxValue, int.MaxValue), TextFormatFlags.NoPadding).Width);
                int captionWidth = progressCaption.Text.Length > 0 ? Math.Max(S(60), contentWidth - valueWidth - (valueWidth > 0 ? S(16) : 0)) : 0;
                int captionHeight = Math.Max(lineHeight, WrapHeight(progressCaption.Text, smallFont, Math.Max(1, captionWidth)) + S(2));
                if (applyBounds)
                {
                    progressCaption.Bounds = new Rectangle(x, y, captionWidth, captionHeight);
                    progressText.Bounds = new Rectangle(right - valueWidth, y, valueWidth, lineHeight);
                    progressBar.Bounds = new Rectangle(x, y + captionHeight + S(8), contentWidth, barHeight);
                }
                y += captionHeight + S(8) + barHeight;
            }
            else
            {
                if (applyBounds) progressBar.Bounds = new Rectangle(x, y, contentWidth, barHeight);
                y += barHeight;
            }
        }

        if (detailsRowVisible)
        {
            y += S(16);
            int rowHeight = S(26);
            int toggleWidth = LinkWidth(detailsToggle);
            bool showCopy = detailsRowVisible && expanded;
            int copyWidth = showCopy ? LinkWidth(copyDetails) : 0;
            if (applyBounds)
            {
                // 左侧留出箭头与点击区域，文字起点与正文左边缘对齐。
                detailsToggle.Bounds = new Rectangle(x - S(16), y, toggleWidth, rowHeight);
                // 复制操作向右多留半侧内边距，文字右缘与底部按钮右缘对齐。
                if (showCopy) copyDetails.Bounds = new Rectangle(right - copyWidth + S(6), y, copyWidth, rowHeight);
            }
            y += rowHeight;
        }

        if (technicalVisible)
        {
            y += detailsRowVisible ? S(8) : S(16);
            int fieldHeight = S(112);
            if (applyBounds) technicalField.Bounds = new Rectangle(x, y, contentWidth, fieldHeight);
            y += fieldHeight;
        }

        if (reproductionVisible)
        {
            y += S(16);
            int labelHeight = Math.Max(smallFont.Height, WrapHeight(reproductionLabel.Text, smallFont, contentWidth) + S(2));
            if (applyBounds) reproductionLabel.Bounds = new Rectangle(x, y, contentWidth, labelHeight);
            y += labelHeight + S(6);
            int fieldHeight = S(78);
            if (applyBounds) reproductionField.Bounds = new Rectangle(x, y, contentWidth, fieldHeight);
            y += fieldHeight;
        }

        if (primaryVisible || secondaryVisible)
        {
            y += S(20);
            int buttonHeight = S(36);
            int cursor = right;
            if (primaryVisible)
            {
                int primaryWidth = ButtonWidth(primary);
                cursor -= primaryWidth;
                if (applyBounds) primary.Bounds = new Rectangle(cursor, y, primaryWidth, buttonHeight);
                cursor -= S(10);
            }
            if (secondaryVisible)
            {
                int secondaryWidth = ButtonWidth(secondary);
                cursor -= secondaryWidth;
                if (applyBounds) secondary.Bounds = new Rectangle(cursor, y, secondaryWidth, buttonHeight);
            }
            y += buttonHeight;
        }
        return y + padBottom;
    }

    /// <summary>高对比度始终使用系统颜色；普通主题使用与主应用一致的浅色和深色表面。</summary>
    private void ApplyAppearance(bool darkMode)
    {
        palette = BuildPalette(darkMode);
        BackColor = palette.Background;
        surface.BackColor = palette.Background;
        ForeColor = palette.Text;
        heading.ForeColor = palette.Text;
        detail.ForeColor = palette.Muted;
        releaseNotes.ForeColor = palette.Text;
        progressCaption.ForeColor = palette.Muted;
        progressText.ForeColor = palette.Muted;
        reproductionLabel.ForeColor = palette.Muted;
        badge.SetPalette(palette);
        progressBar.SetPalette(palette);
        technicalField.SetPalette(palette);
        reproductionField.SetPalette(palette);
        technicalInput.ForeColor = palette.HighContrast ? SystemColors.WindowText : palette.Muted;
        primary.SetPalette(palette);
        secondary.SetPalette(palette);
        detailsToggle.SetPalette(palette);
        copyDetails.SetPalette(palette);
        Invalidate(true);
        ApplyWindowChrome();
    }

    /// <summary>同步标题栏配色与圆角窗口；不支持的旧版 Windows 保持系统默认标题栏。</summary>
    private void ApplyWindowChrome()
    {
        if (!IsHandleCreated) return;
        if (chromeApplied && chromeDark == palette.Dark && chromeHighContrast == palette.HighContrast) return;
        chromeApplied = true;
        chromeDark = palette.Dark;
        chromeHighContrast = palette.HighContrast;
        int useDark = palette.Dark && !palette.HighContrast ? 1 : 0;
        if (DwmSetWindowAttribute(Handle, 20, ref useDark, sizeof(int)) != 0)
            DwmSetWindowAttribute(Handle, 19, ref useDark, sizeof(int));
        if (!palette.HighContrast)
        {
            int round = 2;
            DwmSetWindowAttribute(Handle, 33, ref round, sizeof(int));
            int caption = ColorTranslator.ToWin32(palette.Background);
            DwmSetWindowAttribute(Handle, 35, ref caption, sizeof(int));
            int captionText = ColorTranslator.ToWin32(palette.Text);
            DwmSetWindowAttribute(Handle, 36, ref captionText, sizeof(int));
        }
        SetWindowPos(Handle, IntPtr.Zero, 0, 0, 0, 0, SwpNoMove | SwpNoSize | SwpNoZOrder | SwpNoActivate | SwpFrameChanged);
    }

    /// <summary>发送用户动作；隐藏类动作先隐藏窗口，业务按钮等待主进程返回状态。</summary>
    private void PerformAction(string action)
    {
        if (action.Length == 0) return;
        if (action is "later" or "close") Hide();
        else primary.Enabled = secondary.Enabled = false;
        Emit(action, action is "fault_report" or "fault_restart" ? reproductionInput.Text : null);
    }

    /// <summary>退出消息循环以释放安装目录文件；不会在此处执行应用重启。</summary>
    private void Quit()
    {
        quitting = true;
        Close();
        Application.ExitThread();
    }

    /// <summary>动作名保持与 AppKit 辅助程序相同，按钮文字不参与业务分派。</summary>
    private string Localized(string action) => action switch
    {
        "fault_report" => english ? "Report Fault" : "故障上报",
        "fault_restart" => english ? "Restart Now" : "仅重启",
        "fault_retry_capture" => english ? "Retry Capture" : "重试保存现场",
        "download" => english ? "Download Update" : "下载更新",
        "check" => english ? "Check for Updates" : "重新检查更新",
        "open_download_page" => english ? "Download New Version" : "下载新版",
        "open_installer" => english ? "Show Installer in Folder" : "定位安装包",
        "restart" => english ? "Restart Now" : "立即重启",
        "retry" => english ? "Try Again" : "重试",
        "reconnect" => english ? "Reconnect" : "重新连接",
        "later" => english ? "Later" : "稍后",
        "close" => english ? "Close" : "关闭",
        _ => "",
    };

    /// <summary>失败和待处理使用警示色，完成状态使用成功色，常规更新使用品牌色。</summary>
    private static BadgeKind BadgeForState(string state) => state switch
    {
        "failed" or "fault-saved" or "fault-capture-failed" or "fault-pending" => BadgeKind.Warning,
        "fault-reported" or "upToDate" => BadgeKind.Success,
        _ => BadgeKind.Update,
    };

    /// <summary>逻辑像素按窗口 DPI 缩放，避免高 DPI 下文字与控件尺寸错位。</summary>
    private int S(int value) => (int)Math.Round(value * DeviceDpi / 96.0);

    private int WrapHeight(string text, Font font, int width)
    {
        if (string.IsNullOrEmpty(text)) return 0;
        Size measured = TextRenderer.MeasureText(text, font, new Size(Math.Max(1, width), int.MaxValue), TextFormatFlags.WordBreak | TextFormatFlags.NoPadding);
        return measured.Height;
    }

    private int ButtonWidth(Button button)
    {
        Size textSize = TextRenderer.MeasureText(button.Text, button.Font, new Size(int.MaxValue, int.MaxValue), TextFormatFlags.NoPadding);
        return Math.Max(S(88), textSize.Width + S(36));
    }

    private int LinkWidth(Button button)
    {
        Size textSize = TextRenderer.MeasureText(button.Text, button.Font, new Size(int.MaxValue, int.MaxValue), TextFormatFlags.NoPadding);
        return detailsToggle == button ? S(16) + textSize.Width + S(10) : textSize.Width + S(12);
    }

    private static bool HasFontFamily(string name)
    {
        try
        {
            using FontFamily family = new(name);
            return string.Equals(family.Name, name, StringComparison.OrdinalIgnoreCase);
        }
        catch (ArgumentException) { return false; }
    }

    private static Color Mix(Color first, Color second, float amount)
    {
        float t = Math.Clamp(amount, 0f, 1f);
        return Color.FromArgb(
            255,
            (int)Math.Round(first.R + (second.R - first.R) * t),
            (int)Math.Round(first.G + (second.G - first.G) * t),
            (int)Math.Round(first.B + (second.B - first.B) * t));
    }

    private static UiPalette BuildPalette(bool darkMode)
    {
        if (SystemInformation.HighContrast)
            return new UiPalette(
                Dark: false,
                HighContrast: true,
                Background: SystemColors.Window,
                Field: SystemColors.Window,
                Border: SystemColors.WindowText,
                Text: SystemColors.WindowText,
                Muted: SystemColors.WindowText,
                Accent: SystemColors.Highlight,
                AccentHover: SystemColors.Highlight,
                AccentPressed: SystemColors.Highlight,
                AccentText: SystemColors.HighlightText,
                FocusBorder: SystemColors.Highlight,
                AccentSoft: SystemColors.Window,
                SecondaryBg: SystemColors.Control,
                SecondaryHover: SystemColors.Control,
                SecondaryPressed: SystemColors.Control,
                SecondaryBorder: SystemColors.WindowText,
                Track: SystemColors.ControlDark,
                SuccessBg: SystemColors.Window,
                SuccessGlyph: SystemColors.WindowText,
                WarningBg: SystemColors.Window,
                WarningGlyph: SystemColors.WindowText,
                DisabledBg: SystemColors.Control,
                DisabledText: SystemColors.GrayText,
                DisabledOnAccent: SystemColors.GrayText);
        if (darkMode)
        {
            Color background = Color.FromArgb(36, 36, 36);
            Color accent = Color.FromArgb(37, 99, 235);
            return new UiPalette(
                Dark: true,
                HighContrast: false,
                Background: background,
                Field: Color.FromArgb(27, 27, 27),
                Border: Color.FromArgb(56, 56, 56),
                Text: Color.FromArgb(235, 235, 235),
                Muted: Color.FromArgb(171, 171, 171),
                Accent: accent,
                AccentHover: Color.FromArgb(29, 78, 216),
                AccentPressed: Color.FromArgb(30, 64, 175),
                AccentText: Color.White,
                FocusBorder: Color.FromArgb(96, 165, 250),
                AccentSoft: Color.FromArgb(36, 50, 74),
                SecondaryBg: Color.FromArgb(44, 44, 44),
                SecondaryHover: Color.FromArgb(52, 52, 52),
                SecondaryPressed: Color.FromArgb(61, 61, 61),
                SecondaryBorder: Color.FromArgb(74, 74, 74),
                Track: Color.FromArgb(58, 58, 58),
                SuccessBg: Color.FromArgb(23, 53, 31),
                SuccessGlyph: Color.FromArgb(74, 222, 128),
                WarningBg: Color.FromArgb(58, 46, 23),
                WarningGlyph: Color.FromArgb(251, 191, 36),
                DisabledBg: Mix(accent, background, 0.55f),
                DisabledText: Color.FromArgb(142, 142, 142),
                DisabledOnAccent: Mix(Color.White, background, 0.25f));
        }
        Color lightBackground = Color.White;
        Color lightAccent = Color.FromArgb(37, 99, 235);
        return new UiPalette(
            Dark: false,
            HighContrast: false,
            Background: lightBackground,
            Field: Color.FromArgb(250, 250, 251),
            Border: Color.FromArgb(214, 218, 224),
            Text: Color.FromArgb(17, 24, 39),
            Muted: Color.FromArgb(100, 108, 122),
            Accent: lightAccent,
            AccentHover: Color.FromArgb(29, 78, 216),
            AccentPressed: Color.FromArgb(30, 64, 175),
            AccentText: Color.White,
            FocusBorder: lightAccent,
            AccentSoft: Color.FromArgb(234, 241, 255),
            SecondaryBg: Color.White,
            SecondaryHover: Color.FromArgb(245, 246, 248),
            SecondaryPressed: Color.FromArgb(236, 238, 242),
            SecondaryBorder: Color.FromArgb(209, 213, 220),
            Track: Color.FromArgb(229, 231, 235),
            SuccessBg: Color.FromArgb(220, 252, 231),
            SuccessGlyph: Color.FromArgb(22, 163, 74),
            WarningBg: Color.FromArgb(254, 243, 199),
            WarningGlyph: Color.FromArgb(217, 119, 6),
            DisabledBg: Mix(lightAccent, lightBackground, 0.5f),
            DisabledText: Color.FromArgb(160, 167, 178),
            DisabledOnAccent: Mix(Color.White, lightBackground, 0.2f));
    }

    /// <summary>限制协议字段类型，缺失字段使用空文本。</summary>
    private static string GetText(JsonElement command, string name) => command.TryGetProperty(name, out JsonElement value) && value.ValueKind == JsonValueKind.String ? value.GetString() ?? "" : "";

    /// <summary>仅 JSON true 表示允许可选操作，不把字符串转换为授权。</summary>
    private static bool IsTrue(JsonElement command, string name) => command.TryGetProperty(name, out JsonElement value) && value.ValueKind == JsonValueKind.True;

    /// <summary>标准输出只包含逐行 JSON 动作，错误信息使用标准错误。</summary>
    private static void Emit(string action, string? reproduction = null)
    {
        Console.WriteLine(JsonSerializer.Serialize(new { action, reproduction }));
        Console.Out.Flush();
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        if (!disposing) return;
        baseFont.Dispose();
        headingFont.Dispose();
        smallFont.Dispose();
        monoFont.Dispose();
    }
}

internal enum BadgeKind
{
    Update,
    Warning,
    Success,
}

internal readonly record struct UiPalette(
    bool Dark,
    bool HighContrast,
    Color Background,
    Color Field,
    Color Border,
    Color Text,
    Color Muted,
    Color Accent,
    Color AccentHover,
    Color AccentPressed,
    Color AccentText,
    Color FocusBorder,
    Color AccentSoft,
    Color SecondaryBg,
    Color SecondaryHover,
    Color SecondaryPressed,
    Color SecondaryBorder,
    Color Track,
    Color SuccessBg,
    Color SuccessGlyph,
    Color WarningBg,
    Color WarningGlyph,
    Color DisabledBg,
    Color DisabledText,
    Color DisabledOnAccent);

internal static class UiShapes
{
    internal static GraphicsPath RoundedRectangle(RectangleF bounds, float radius)
    {
        GraphicsPath path = new();
        float limit = Math.Min(bounds.Width, bounds.Height) / 2f;
        float r = Math.Min(Math.Max(0f, radius), limit);
        if (r <= 0f)
        {
            path.AddRectangle(bounds);
            return path;
        }
        float diameter = r * 2f;
        path.AddArc(bounds.X, bounds.Y, diameter, diameter, 180f, 90f);
        path.AddArc(bounds.Right - diameter, bounds.Y, diameter, diameter, 270f, 90f);
        path.AddArc(bounds.Right - diameter, bounds.Bottom - diameter, diameter, diameter, 0f, 90f);
        path.AddArc(bounds.X, bounds.Bottom - diameter, diameter, diameter, 90f, 90f);
        path.CloseFigure();
        return path;
    }
}

internal static class UiMetrics
{
    internal static int Px(this Control control, int value) => (int)Math.Round(value * control.DeviceDpi / 96.0);
}

/// <summary>圆角实心按钮；主操作使用品牌色，次操作使用描边表面。</summary>
internal sealed class ModernButton : Button
{
    private UiPalette palette;
    private bool hover;
    private bool pressed;

    public bool Primary { get; init; }

    public ModernButton(UiPalette palette)
    {
        this.palette = palette;
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        FlatStyle = FlatStyle.Flat;
        FlatAppearance.BorderSize = 0;
        UseVisualStyleBackColor = false;
        BackColor = palette.Background;
        ForeColor = palette.Text;
        Text = "";
        AutoSize = false;
    }

    public void SetPalette(UiPalette next)
    {
        palette = next;
        BackColor = palette.Background;
        ForeColor = palette.Text;
        Invalidate();
    }

    protected override void OnMouseEnter(EventArgs e) { hover = true; Invalidate(); base.OnMouseEnter(e); }
    protected override void OnMouseLeave(EventArgs e) { hover = false; pressed = false; Invalidate(); base.OnMouseLeave(e); }
    protected override void OnMouseDown(MouseEventArgs e) { if (e.Button == MouseButtons.Left) { pressed = true; Invalidate(); } base.OnMouseDown(e); }
    protected override void OnMouseUp(MouseEventArgs e) { pressed = false; Invalidate(); base.OnMouseUp(e); }
    protected override void OnEnabledChanged(EventArgs e) { Invalidate(); base.OnEnabledChanged(e); }
    protected override void OnGotFocus(EventArgs e) { Invalidate(); base.OnGotFocus(e); }
    protected override void OnLostFocus(EventArgs e) { Invalidate(); base.OnLostFocus(e); }

    protected override void OnPaint(PaintEventArgs e)
    {
        Graphics graphics = e.Graphics;
        graphics.SmoothingMode = SmoothingMode.AntiAlias;
        graphics.Clear(palette.Background);
        float scale = DeviceDpi / 96f;
        RectangleF bounds = new(0.5f, 0.5f, Math.Max(0f, Width - 1f), Math.Max(0f, Height - 1f));
        float radius = palette.HighContrast ? 0f : 8f * scale;
        Color fill, border, text;
        if (palette.HighContrast)
        {
            fill = Primary ? palette.Accent : palette.SecondaryBg;
            border = palette.SecondaryBorder;
            text = Primary ? palette.AccentText : SystemColors.ControlText;
        }
        else if (Primary)
        {
            fill = !Enabled ? palette.DisabledBg : pressed ? palette.AccentPressed : hover ? palette.AccentHover : palette.Accent;
            border = fill;
            text = !Enabled ? palette.DisabledOnAccent : palette.AccentText;
        }
        else
        {
            fill = !Enabled ? palette.SecondaryBg : pressed ? palette.SecondaryPressed : hover ? palette.SecondaryHover : palette.SecondaryBg;
            border = palette.SecondaryBorder;
            text = !Enabled ? palette.DisabledText : palette.Text;
        }
        using (GraphicsPath path = UiShapes.RoundedRectangle(bounds, radius))
        {
            using SolidBrush brush = new(fill);
            graphics.FillPath(brush, path);
            if (!Primary || palette.HighContrast)
            {
                using Pen pen = new(border, 1f);
                graphics.DrawPath(pen, path);
            }
        }
        TextRenderer.DrawText(
            graphics,
            Text,
            Font,
            ClientRectangle,
            text,
            TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding);
        if (!Focused || !ShowFocusCues) return;
        if (palette.HighContrast)
        {
            ControlPaint.DrawFocusRectangle(graphics, Rectangle.Inflate(ClientRectangle, -2, -2));
            return;
        }
        RectangleF ring = new(3f * scale, 3f * scale, Math.Max(0f, Width - 6f * scale), Math.Max(0f, Height - 6f * scale));
        using GraphicsPath ringPath = UiShapes.RoundedRectangle(ring, Math.Max(0f, radius - 2f * scale));
        using Pen ringPen = new(Primary ? Color.FromArgb(210, 255, 255, 255) : palette.FocusBorder, 1.5f * scale);
        graphics.DrawPath(ringPen, ringPath);
    }

}

/// <summary>无底色文字操作，用于查看详情和复制详情。</summary>
internal sealed class LinkButton : Button
{
    private UiPalette palette;
    private bool hover;
    private bool pressed;

    public bool HasChevron { get; init; }
    public bool Expanded { get; set; }

    public LinkButton(UiPalette palette)
    {
        this.palette = palette;
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        FlatStyle = FlatStyle.Flat;
        FlatAppearance.BorderSize = 0;
        UseVisualStyleBackColor = false;
        BackColor = palette.Background;
        ForeColor = palette.Muted;
        Text = "";
        AutoSize = false;
        Cursor = Cursors.Hand;
    }

    public void SetPalette(UiPalette next)
    {
        palette = next;
        BackColor = palette.Background;
        ForeColor = palette.Muted;
        Invalidate();
    }

    protected override void OnMouseEnter(EventArgs e) { hover = true; Invalidate(); base.OnMouseEnter(e); }
    protected override void OnMouseLeave(EventArgs e) { hover = false; pressed = false; Invalidate(); base.OnMouseLeave(e); }
    protected override void OnMouseDown(MouseEventArgs e) { if (e.Button == MouseButtons.Left) { pressed = true; Invalidate(); } base.OnMouseDown(e); }
    protected override void OnMouseUp(MouseEventArgs e) { pressed = false; Invalidate(); base.OnMouseUp(e); }
    protected override void OnEnabledChanged(EventArgs e) { Invalidate(); base.OnEnabledChanged(e); }
    protected override void OnGotFocus(EventArgs e) { Invalidate(); base.OnGotFocus(e); }
    protected override void OnLostFocus(EventArgs e) { Invalidate(); base.OnLostFocus(e); }

    protected override void OnPaint(PaintEventArgs e)
    {
        Graphics graphics = e.Graphics;
        graphics.SmoothingMode = SmoothingMode.AntiAlias;
        graphics.Clear(palette.Background);
        Color textColor = !Enabled
            ? palette.DisabledText
            : palette.HighContrast
                ? SystemColors.HotTrack
                : pressed
                    ? palette.Accent
                    : hover
                        ? palette.Text
                        : palette.Muted;
        int offset = 0;
        if (HasChevron)
        {
            offset = this.Px(16);
            float centerX = this.Px(8);
            float centerY = Height / 2f;
            float size = this.Px(3);
            PointF[] points = Expanded
                ? [new PointF(centerX - size, centerY - size * 0.5f), new PointF(centerX + size, centerY - size * 0.5f), new PointF(centerX, centerY + size * 0.9f)]
                : [new PointF(centerX - size * 0.5f, centerY - size), new PointF(centerX + size * 0.9f, centerY), new PointF(centerX - size * 0.5f, centerY + size)];
            using SolidBrush chevron = new(textColor);
            graphics.FillPolygon(chevron, points);
        }
        Rectangle textBounds = new(offset, 0, Math.Max(0, Width - offset), Height);
        TextFormatFlags flags = (HasChevron ? TextFormatFlags.Left : TextFormatFlags.HorizontalCenter)
            | TextFormatFlags.VerticalCenter
            | TextFormatFlags.NoPrefix
            | TextFormatFlags.NoPadding;
        TextRenderer.DrawText(graphics, Text, Font, textBounds, textColor, flags);
        if (Focused && ShowFocusCues) ControlPaint.DrawFocusRectangle(graphics, Rectangle.Inflate(textBounds, -2, -3), textColor, palette.Background);
    }
}

/// <summary>圆角边框文本区，子控件保持普通 TextBox 的输入、选择和剪贴板行为。</summary>
internal sealed class FieldBox : Panel
{
    private UiPalette palette;
    private bool focused;

    public TextBox Input { get; }

    public FieldBox(TextBox input, UiPalette palette)
    {
        this.palette = palette;
        Input = input;
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        BackColor = palette.Background;
        Controls.Add(input);
        input.Enter += (_, _) => { focused = true; Invalidate(); };
        input.Leave += (_, _) => { focused = false; Invalidate(); };
        Click += (_, _) => Input.Focus();
        SetPalette(palette);
        LayoutInput();
    }

    public void SetPalette(UiPalette next)
    {
        palette = next;
        BackColor = palette.Background;
        Input.BackColor = palette.HighContrast ? SystemColors.Window : palette.Field;
        Input.ForeColor = palette.HighContrast ? SystemColors.WindowText : palette.Text;
        Invalidate();
    }

    protected override void OnLayout(LayoutEventArgs levent)
    {
        base.OnLayout(levent);
        LayoutInput();
    }

    private void LayoutInput()
    {
        int padX = this.Px(11);
        int padY = this.Px(9);
        Input.SetBounds(padX, padY, Math.Max(0, Width - padX * 2), Math.Max(0, Height - padY * 2));
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        Graphics graphics = e.Graphics;
        graphics.SmoothingMode = SmoothingMode.AntiAlias;
        graphics.Clear(palette.Background);
        float scale = DeviceDpi / 96f;
        RectangleF bounds = new(0.5f, 0.5f, Math.Max(0f, Width - 1f), Math.Max(0f, Height - 1f));
        float radius = palette.HighContrast ? 0f : 8f * scale;
        Color fill = palette.HighContrast ? SystemColors.Window : palette.Field;
        Color border = palette.HighContrast ? SystemColors.WindowText : focused ? palette.FocusBorder : palette.Border;
        float borderWidth = !palette.HighContrast && focused ? 1.5f * scale : 1f;
        using GraphicsPath path = UiShapes.RoundedRectangle(bounds, radius);
        using (SolidBrush brush = new(fill)) graphics.FillPath(brush, path);
        using Pen pen = new(border, borderWidth);
        graphics.DrawPath(pen, path);
    }
}

/// <summary>圆角状态图标，用品牌色、警示色和成功色提示当前阶段。</summary>
internal sealed class StatusBadge : Control
{
    private UiPalette palette;
    private BadgeKind kind = BadgeKind.Update;

    public BadgeKind Kind
    {
        get => kind;
        set { if (kind == value) return; kind = value; Invalidate(); }
    }

    public StatusBadge(UiPalette palette)
    {
        this.palette = palette;
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        BackColor = palette.Background;
        AccessibleRole = AccessibleRole.Graphic;
        TabStop = false;
    }

    public void SetPalette(UiPalette next)
    {
        palette = next;
        BackColor = palette.Background;
        Invalidate();
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        Graphics graphics = e.Graphics;
        graphics.SmoothingMode = SmoothingMode.AntiAlias;
        graphics.Clear(palette.Background);
        float side = Math.Min(Width, Height);
        if (side <= 0f) return;
        RectangleF bounds = new((Width - side) / 2f, (Height - side) / 2f, side, side);
        Color background, foreground;
        if (palette.HighContrast)
        {
            background = palette.Accent;
            foreground = palette.AccentText;
        }
        else
        {
            switch (kind)
            {
                case BadgeKind.Warning:
                    background = palette.WarningBg;
                    foreground = palette.WarningGlyph;
                    break;
                case BadgeKind.Success:
                    background = palette.SuccessBg;
                    foreground = palette.SuccessGlyph;
                    break;
                default:
                    background = palette.AccentSoft;
                    foreground = palette.FocusBorder;
                    break;
            }
        }
        using (GraphicsPath path = UiShapes.RoundedRectangle(bounds, side * (palette.HighContrast ? 0f : 0.28f)))
        using (SolidBrush brush = new(background))
            graphics.FillPath(brush, path);
        float unit = side / 34f;
        float originX = bounds.X;
        float originY = bounds.Y;
        PointF Point(float px, float py) => new(originX + px * unit, originY + py * unit);
        using Pen pen = new(foreground, 2.1f * unit) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round };
        switch (kind)
        {
            case BadgeKind.Warning:
                graphics.DrawLine(pen, Point(17f, 10f), Point(17f, 19f));
                using (SolidBrush dot = new(foreground))
                    graphics.FillEllipse(dot, originX + 15.3f * unit, originY + 21.6f * unit, 3.4f * unit, 3.4f * unit);
                break;
            case BadgeKind.Success:
                graphics.DrawLines(pen, [Point(10.5f, 17.2f), Point(15f, 21.7f), Point(23.5f, 12.6f)]);
                break;
            default:
                graphics.DrawLine(pen, Point(17f, 9.8f), Point(17f, 20.4f));
                graphics.DrawLines(pen, [Point(12.2f, 15.8f), Point(17f, 20.4f), Point(21.8f, 15.8f)]);
                graphics.DrawLine(pen, Point(11.2f, 24.4f), Point(22.8f, 24.4f));
                break;
        }
    }
}

/// <summary>圆角进度条；不确定进度使用平滑往返的短滑块。</summary>
internal sealed class ModernProgressBar : Control
{
    private readonly System.Windows.Forms.Timer timer = new() { Interval = 33 };
    private UiPalette palette;
    private bool marquee;
    private float progressValue;

    public ModernProgressBar(UiPalette palette)
    {
        this.palette = palette;
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        BackColor = palette.Background;
        AccessibleRole = AccessibleRole.ProgressBar;
        TabStop = false;
        timer.Tick += (_, _) => Invalidate();
    }

    public bool IsMarquee
    {
        get => marquee;
        set
        {
            if (marquee == value) return;
            marquee = value;
            SyncTimer();
            Invalidate();
        }
    }

    public float ProgressValue
    {
        get => progressValue;
        set
        {
            progressValue = Math.Clamp(value, 0f, 1f);
            Invalidate();
        }
    }

    public void SetPalette(UiPalette next)
    {
        palette = next;
        BackColor = palette.Background;
        Invalidate();
    }

    private void SyncTimer()
    {
        if (IsHandleCreated && !IsDisposed && Visible && marquee)
        {
            if (!timer.Enabled) timer.Start();
        }
        else timer.Stop();
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        SyncTimer();
    }

    protected override void OnVisibleChanged(EventArgs e)
    {
        base.OnVisibleChanged(e);
        SyncTimer();
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        Graphics graphics = e.Graphics;
        graphics.SmoothingMode = SmoothingMode.AntiAlias;
        graphics.Clear(palette.Background);
        float height = Height;
        if (height <= 0f || Width <= 0f) return;
        float radius = height / 2f;
        Color trackColor = palette.HighContrast ? palette.Track : palette.Track;
        Color fillColor = palette.HighContrast ? palette.Accent : palette.FocusBorder;
        using (GraphicsPath trackPath = UiShapes.RoundedRectangle(new RectangleF(0f, 0f, Width, height), radius))
        using (SolidBrush trackBrush = new(trackColor))
            graphics.FillPath(trackBrush, trackPath);
        if (marquee)
        {
            double phase = (Environment.TickCount64 % 1800) / 1800.0;
            double wave = phase < 0.5 ? phase * 2 : 2 - phase * 2;
            double eased = wave < 0.5 ? 2 * wave * wave : 1 - Math.Pow(-2 * wave + 2, 2) / 2;
            float barWidth = Math.Max(height, Width * 0.34f);
            float travel = Math.Max(0f, Width - barWidth);
            float x = (float)(travel * eased);
            using GraphicsPath fillPath = UiShapes.RoundedRectangle(new RectangleF(x, 0f, barWidth, height), radius);
            using SolidBrush fillBrush = new(fillColor);
            graphics.FillPath(fillBrush, fillPath);
            return;
        }
        if (progressValue <= 0f) return;
        float fillWidth = Math.Min(Width, Math.Max(height, Width * progressValue));
        using GraphicsPath valuePath = UiShapes.RoundedRectangle(new RectangleF(0f, 0f, fillWidth, height), radius);
        using SolidBrush valueBrush = new(fillColor);
        graphics.FillPath(valueBrush, valuePath);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) timer.Dispose();
        base.Dispose(disposing);
    }
}
