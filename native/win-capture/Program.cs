using System;
using System.Collections.Generic;
using System.Net;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Windows.Graphics.Capture;
using Windows.Graphics.DirectX;
using Windows.Graphics.DirectX.Direct3D11;

namespace XFreeDeskCapture;

internal static class Program
{
    private const uint D3D11_SDK_VERSION = 7;
    private const uint D3D11_CREATE_DEVICE_BGRA_SUPPORT = 0x20;
    private const int D3D_DRIVER_TYPE_HARDWARE = 1;

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT { public int x; public int y; }

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT { public int left, top, right, bottom; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct MONITORINFOEX
    {
        public int cbSize;
        public RECT rcMonitor;
        public RECT rcWork;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)]
        public string szDevice;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct CURSORINFO
    {
        public int cbSize;
        public int flags;
        public IntPtr hCursor;
        public POINT ptScreenPos;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct D3D11_TEXTURE2D_DESC
    {
        public uint Width;
        public uint Height;
        public uint MipLevels;
        public uint ArraySize;
        public uint Format;
        public uint SampleCount;
        public uint SampleQuality;
        public uint Usage;
        public uint BindFlags;
        public uint CPUAccessFlags;
        public uint MiscFlags;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct D3D11_MAPPED_SUBRESOURCE
    {
        public IntPtr pData;
        public uint RowPitch;
        public uint DepthPitch;
    }

    [ComImport, Guid("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IGraphicsCaptureItemInterop
    {
        IntPtr CreateForWindow(IntPtr window, [In] ref Guid iid);
        IntPtr CreateForMonitor(IntPtr monitor, [In] ref Guid iid);
    }

    [ComImport, Guid("A9B3D012-3DF2-4EE3-B8D1-8695F457D3C1"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IDirect3DDxgiInterfaceAccess
    {
        IntPtr GetInterface([In] ref Guid iid);
    }

    [DllImport("d3d11.dll", CallingConvention = CallingConvention.StdCall)]
    private static extern int D3D11CreateDevice(
        IntPtr pAdapter, int DriverType, IntPtr Software, uint Flags,
        IntPtr pFeatureLevels, uint FeatureLevels, uint SDKVersion,
        out IntPtr ppDevice, out int pFeatureLevel, out IntPtr ppImmediateContext);

    [DllImport("d3d11.dll", EntryPoint = "CreateDirect3D11DeviceFromDXGIDevice", CallingConvention = CallingConvention.StdCall)]
    private static extern int CreateDirect3D11DeviceFromDXGIDevice(IntPtr dxgiDevice, out IntPtr graphicsDevice);

    [DllImport("api-ms-win-core-winrt-string-l1-1-0.dll", PreserveSig = true)]
    private static extern int WindowsCreateString([MarshalAs(UnmanagedType.LPWStr)] string sourceString, int length, out IntPtr hstring);

    [DllImport("api-ms-win-core-winrt-string-l1-1-0.dll", PreserveSig = true)]
    private static extern int WindowsDeleteString(IntPtr hstring);

    [DllImport("combase.dll", PreserveSig = true)]
    private static extern int RoGetActivationFactory(
        IntPtr activatableClassId,
        [In] ref Guid iid,
        [Out, MarshalAs(UnmanagedType.IUnknown)] out object factory);

    [DllImport("user32.dll")]
    private static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr lprcClip, MonitorEnumProc lpfnEnum, IntPtr dwData);

    private delegate bool MonitorEnumProc(IntPtr hMonitor, IntPtr hdcMonitor, ref RECT lprcMonitor, IntPtr dwData);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFOEX lpmi);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    private static extern bool GetCursorInfo(ref CURSORINFO pci);

    [DllImport("user32.dll")]
    private static extern IntPtr LoadCursor(IntPtr hInstance, IntPtr lpCursorName);

    // COM vtable helpers for ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D
    private delegate int GetInterfaceDelegate(IntPtr access, ref Guid iid, out IntPtr iface);
    private delegate int CreateTexture2DDelegate(IntPtr device, ref D3D11_TEXTURE2D_DESC desc, IntPtr initialData, out IntPtr texture);
    private delegate void GetDescDelegate(IntPtr texture, out D3D11_TEXTURE2D_DESC desc);
    private delegate void CopyResourceDelegate(IntPtr ctx, IntPtr dst, IntPtr src);
    private delegate int MapDelegate(IntPtr ctx, IntPtr res, uint subresource, uint mapType, uint mapFlags, out D3D11_MAPPED_SUBRESOURCE mapped);
    private delegate void UnmapDelegate(IntPtr ctx, IntPtr res, uint subresource);

    private static T GetVTableDelegate<T>(IntPtr comPtr, int index) where T : Delegate
    {
        IntPtr vtable = Marshal.ReadIntPtr(comPtr);
        IntPtr fnPtr = Marshal.ReadIntPtr(vtable, index * IntPtr.Size);
        return Marshal.GetDelegateForFunctionPointer<T>(fnPtr);
    }

    private static IntPtr FindMonitorByBounds(int targetX, int targetY)
    {
        IntPtr matched = IntPtr.Zero;
        IntPtr primary = IntPtr.Zero;
        EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (IntPtr hMon, IntPtr _, ref RECT rc, IntPtr _) =>
        {
            if (primary == IntPtr.Zero) primary = hMon;
            if (rc.left == targetX && rc.top == targetY)
            {
                matched = hMon;
                return false;
            }
            return true;
        }, IntPtr.Zero);
        return matched != IntPtr.Zero ? matched : primary;
    }

    private static Dictionary<IntPtr, string> BuildCursorMap()
    {
        var map = new Dictionary<IntPtr, string>();
        void Add(int id, string css)
        {
            IntPtr h = LoadCursor(IntPtr.Zero, new IntPtr(id));
            if (h != IntPtr.Zero) map[h] = css;
        }
        Add(32512, "default");      // IDC_ARROW
        Add(32513, "text");         // IDC_IBEAM
        Add(32514, "wait");         // IDC_WAIT
        Add(32515, "crosshair");    // IDC_CROSS
        Add(32642, "nwse-resize");  // IDC_SIZENWSE
        Add(32643, "nesw-resize");  // IDC_SIZENESW
        Add(32644, "ew-resize");    // IDC_SIZEWE
        Add(32645, "ns-resize");    // IDC_SIZENS
        Add(32646, "move");         // IDC_SIZEALL
        Add(32648, "not-allowed");  // IDC_NO
        Add(32649, "pointer");      // IDC_HAND
        Add(32650, "progress");     // IDC_APPSTARTING
        return map;
    }

    public static async Task<int> Main(string[] args)
    {
        SetProcessDPIAware();
        if (!GraphicsCaptureSession.IsSupported())
        {
            Console.Error.WriteLine("WGC not supported");
            return 2;
        }

        int port = 19421;
        int monX = 0, monY = 0, maxFps = 60;
        for (int i = 0; i < args.Length - 1; i++)
        {
            if (args[i] == "--port" && int.TryParse(args[i + 1], out int p)) port = p;
            if (args[i] == "--x" && int.TryParse(args[i + 1], out int x)) monX = x;
            if (args[i] == "--y" && int.TryParse(args[i + 1], out int y)) monY = y;
            if (args[i] == "--fps" && int.TryParse(args[i + 1], out int f)) maxFps = Math.Clamp(f, 15, 60);
        }

        IntPtr hMonitor = FindMonitorByBounds(monX, monY);
        if (hMonitor == IntPtr.Zero)
        {
            Console.Error.WriteLine("No monitor found");
            return 3;
        }

        int hr = D3D11CreateDevice(
            IntPtr.Zero, D3D_DRIVER_TYPE_HARDWARE, IntPtr.Zero, D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            IntPtr.Zero, 0, D3D11_SDK_VERSION,
            out IntPtr d3dDevicePtr, out _, out IntPtr d3dContextPtr);
        if (hr != 0)
        {
            Console.Error.WriteLine($"D3D11CreateDevice failed: 0x{hr:X}");
            return 4;
        }

        Guid iidDxgiDevice = new("54ec77fa-1377-44e6-8c32-88fd5f44c84c");
        Marshal.QueryInterface(d3dDevicePtr, ref iidDxgiDevice, out IntPtr dxgiDevicePtr);
        CreateDirect3D11DeviceFromDXGIDevice(dxgiDevicePtr, out IntPtr winrtDevicePtr);
        var d3dDevice = WinRT.MarshalInspectable<IDirect3DDevice>.FromAbi(winrtDevicePtr);

        Guid interopGuid = typeof(IGraphicsCaptureItemInterop).GUID;
        string classId = "Windows.Graphics.Capture.GraphicsCaptureItem";
        WindowsCreateString(classId, classId.Length, out IntPtr hClassId);
        RoGetActivationFactory(hClassId, ref interopGuid, out object factoryObj);
        WindowsDeleteString(hClassId);
        var interop = (IGraphicsCaptureItemInterop)factoryObj;
        Guid itemGuid = new("79C3F95B-31F7-4EC2-A464-632EF5D30760");
        IntPtr itemAbi = interop.CreateForMonitor(hMonitor, ref itemGuid);
        var captureItem = WinRT.MarshalInspectable<GraphicsCaptureItem>.FromAbi(itemAbi);

        var listener = new HttpListener();
        listener.Prefixes.Add($"http://127.0.0.1:{port}/");
        listener.Start();
        Console.WriteLine($"READY:{port}:{captureItem.Size.Width}:{captureItem.Size.Height}");
        Console.Out.Flush();

        using var cts = new CancellationTokenSource();
        _ = Task.Run(async () =>
        {
            try
            {
                while (await Console.In.ReadLineAsync() != null) { }
            }
            catch { }
            cts.Cancel();
        });

        // Cursor shape monitor thread
        var cursorMap = BuildCursorMap();
        WebSocket? activeWs = null;
        var wsSendLock = new SemaphoreSlim(1, 1);

        _ = Task.Run(async () =>
        {
            string lastCss = "default";
            while (!cts.IsCancellationRequested)
            {
                try
                {
                    var ci = new CURSORINFO { cbSize = Marshal.SizeOf<CURSORINFO>() };
                    if (GetCursorInfo(ref ci) && ci.hCursor != IntPtr.Zero)
                    {
                        string css = cursorMap.TryGetValue(ci.hCursor, out string? mapped) ? mapped : "default";
                        if (css != lastCss && activeWs != null && activeWs.State == WebSocketState.Open)
                        {
                            lastCss = css;
                            byte[] msg = Encoding.UTF8.GetBytes("CURSOR:" + css);
                            if (await wsSendLock.WaitAsync(50))
                            {
                                try
                                {
                                    await activeWs.SendAsync(msg, WebSocketMessageType.Text, true, cts.Token);
                                }
                                finally { wsSendLock.Release(); }
                            }
                        }
                    }
                }
                catch { }
                await Task.Delay(40, cts.Token).ConfigureAwait(false);
            }
        });

        while (!cts.IsCancellationRequested)
        {
            HttpListenerContext ctx;
            try
            {
                var getCtxTask = listener.GetContextAsync();
                var completed = await Task.WhenAny(getCtxTask, Task.Delay(-1, cts.Token));
                if (completed != getCtxTask) break;
                ctx = await getCtxTask;
            }
            catch { break; }

            if (!ctx.Request.IsWebSocketRequest)
            {
                ctx.Response.StatusCode = 400;
                ctx.Response.Close();
                continue;
            }

            var wsCtx = await ctx.AcceptWebSocketAsync(null);
            activeWs = wsCtx.WebSocket;

            using var framePool = Direct3D11CaptureFramePool.CreateFreeThreaded(
                d3dDevice, DirectXPixelFormat.B8G8R8A8UIntNormalized, 2, captureItem.Size);
            using var session = framePool.CreateCaptureSession(captureItem);
            try { session.IsCursorCaptureEnabled = false; } catch { }

            IntPtr stagingTex = IntPtr.Zero;
            uint stagingW = 0, stagingH = 0;
            byte[] sendBuf = Array.Empty<byte>();
            long lastSendTicks = 0;
            long minIntervalTicks = TimeSpan.FromMilliseconds(1000.0 / maxFps).Ticks;
            long ackTimeoutTicks = TimeSpan.FromMilliseconds(250).Ticks;
            int awaitingAck = 0;
            long awaitingAckSince = 0;
            int busy = 0;

            var createTex = GetVTableDelegate<CreateTexture2DDelegate>(d3dDevicePtr, 5);
            var copyRes = GetVTableDelegate<CopyResourceDelegate>(d3dContextPtr, 47);
            var mapFn = GetVTableDelegate<MapDelegate>(d3dContextPtr, 14);
            var unmapFn = GetVTableDelegate<UnmapDelegate>(d3dContextPtr, 15);

            framePool.FrameArrived += (sender, _) =>
            {
                if (cts.IsCancellationRequested || activeWs.State != WebSocketState.Open) return;
                long now = DateTime.UtcNow.Ticks;
                if (now - lastSendTicks < minIntervalTicks) return;
                if (Volatile.Read(ref awaitingAck) != 0 && (now - Interlocked.Read(ref awaitingAckSince)) < ackTimeoutTicks) return;
                if (Interlocked.CompareExchange(ref busy, 1, 0) != 0) return;

                try
                {
                    using var frame = sender.TryGetNextFrame();
                    if (frame == null) return;
                    lastSendTicks = now;

                    var winrtObj = (WinRT.IWinRTObject)frame.Surface;
                    Guid dxgiAccessGuid = new("A9B3D012-3DF2-4EE3-B8D1-8695F457D3C1");
                    IntPtr surfPtr = winrtObj.NativeObject.ThisPtr;
                    if (Marshal.QueryInterface(surfPtr, ref dxgiAccessGuid, out IntPtr accessPtr) != 0) return;
                    IntPtr srcTex = IntPtr.Zero;
                    try
                    {
                        var getIface = GetVTableDelegate<GetInterfaceDelegate>(accessPtr, 3);
                        Guid texGuid = new("6f15aaf2-d208-4e89-9ab4-489535d34f9c");
                        getIface(accessPtr, ref texGuid, out srcTex);
                    }
                    finally
                    {
                        Marshal.Release(accessPtr);
                    }
                    if (srcTex == IntPtr.Zero) return;

                    var getDesc = GetVTableDelegate<GetDescDelegate>(srcTex, 10);
                    getDesc(srcTex, out D3D11_TEXTURE2D_DESC desc);

                    if (stagingTex == IntPtr.Zero || stagingW != desc.Width || stagingH != desc.Height)
                    {
                        if (stagingTex != IntPtr.Zero) Marshal.Release(stagingTex);
                        var stDesc = new D3D11_TEXTURE2D_DESC
                        {
                            Width = desc.Width,
                            Height = desc.Height,
                            MipLevels = 1,
                            ArraySize = 1,
                            Format = desc.Format,
                            SampleCount = 1,
                            SampleQuality = 0,
                            Usage = 3, // D3D11_USAGE_STAGING
                            BindFlags = 0,
                            CPUAccessFlags = 0x20000, // D3D11_CPU_ACCESS_READ
                            MiscFlags = 0,
                        };
                        createTex(d3dDevicePtr, ref stDesc, IntPtr.Zero, out stagingTex);
                        stagingW = desc.Width;
                        stagingH = desc.Height;
                        sendBuf = new byte[8 + (int)(stagingW * stagingH * 4)];
                    }

                    copyRes(d3dContextPtr, stagingTex, srcTex);
                    Marshal.Release(srcTex);

                    if (mapFn(d3dContextPtr, stagingTex, 0, 1 /* D3D11_MAP_READ */, 0, out D3D11_MAPPED_SUBRESOURCE mapped) == 0)
                    {
                        try
                        {
                            BitConverter.TryWriteBytes(sendBuf.AsSpan(0, 4), stagingW);
                            BitConverter.TryWriteBytes(sendBuf.AsSpan(4, 4), stagingH);
                            int rowBytes = (int)(stagingW * 4);
                            unsafe
                            {
                                fixed (byte* dstBase = &sendBuf[8])
                                {
                                    byte* srcBase = (byte*)mapped.pData;
                                    if (mapped.RowPitch == (uint)rowBytes)
                                    {
                                        Buffer.MemoryCopy(srcBase, dstBase, sendBuf.Length - 8, (long)rowBytes * stagingH);
                                    }
                                    else
                                    {
                                        for (int y = 0; y < stagingH; y++)
                                        {
                                            Buffer.MemoryCopy(srcBase + y * (long)mapped.RowPitch, dstBase + y * (long)rowBytes, rowBytes, rowBytes);
                                        }
                                    }
                                }
                            }
                        }
                        finally
                        {
                            unmapFn(d3dContextPtr, stagingTex, 0);
                        }

                        if (wsSendLock.Wait(0))
                        {
                            try
                            {
                                Interlocked.Exchange(ref awaitingAckSince, DateTime.UtcNow.Ticks);
                                Interlocked.Exchange(ref awaitingAck, 1);
                                activeWs.SendAsync(sendBuf, WebSocketMessageType.Binary, true, cts.Token).GetAwaiter().GetResult();
                            }
                            catch
                            {
                                Interlocked.Exchange(ref awaitingAck, 0);
                            }
                            finally { wsSendLock.Release(); }
                        }
                    }
                }
                catch { }
                finally
                {
                    Interlocked.Exchange(ref busy, 0);
                }
            };

            session.StartCapture();

            // Wait until WebSocket disconnects (and handle 1-byte ACKs from Electron)
            var recvBuf = new byte[256];
            while (activeWs.State == WebSocketState.Open && !cts.IsCancellationRequested)
            {
                try
                {
                    var r = await activeWs.ReceiveAsync(recvBuf, cts.Token);
                    if (r.MessageType == WebSocketMessageType.Close) break;
                    Interlocked.Exchange(ref awaitingAck, 0);
                }
                catch { break; }
            }

            if (stagingTex != IntPtr.Zero) Marshal.Release(stagingTex);
            activeWs = null;
        }

        listener.Stop();
        return 0;
    }
}
