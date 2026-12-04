// Records the audio of one process tree (Discord) with WASAPI process loopback and writes
// 48 kHz stereo s16le PCM to stdout. Silence is padded in so the stream always matches wall-clock time.
// Usage: audioCapture.exe <pid> [exclude]   Stops when stdin closes.
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

static class AudioCapture
{
    const int Rate = 48000, Channels = 2, BlockAlign = 4;

    [StructLayout(LayoutKind.Sequential)]
    struct ActivationParams { public int ActivationType; public uint TargetProcessId; public int LoopbackMode; }

    [StructLayout(LayoutKind.Sequential)]
    struct BlobVariant { public ushort vt; public ushort r1, r2, r3; public uint cbSize; public IntPtr pBlobData; }

    [StructLayout(LayoutKind.Sequential)]
    struct WaveFormat { public ushort tag, channels; public uint rate, bytesPerSec; public ushort blockAlign, bits, cbSize; }

    [ComImport, Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ICompletionHandler { void ActivateCompleted(IAsyncOperation op); }

    [ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAsyncOperation { void GetActivateResult(out int hr, [MarshalAs(UnmanagedType.IUnknown)] out object iface); }

    [ComImport, Guid("94ea2b94-e9cc-49e0-c0ff-ee64ca8f5b90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAgileObject { }

    [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioClient
    {
        [PreserveSig] int Initialize(int shareMode, uint flags, long bufferDuration, long periodicity, IntPtr format, IntPtr session);
        [PreserveSig] int GetBufferSize(out uint frames);
        [PreserveSig] int GetStreamLatency(out long latency);
        [PreserveSig] int GetCurrentPadding(out uint padding);
        [PreserveSig] int IsFormatSupported(int mode, IntPtr format, out IntPtr closest);
        [PreserveSig] int GetMixFormat(out IntPtr format);
        [PreserveSig] int GetDevicePeriod(out long def, out long min);
        [PreserveSig] int Start();
        [PreserveSig] int Stop();
        [PreserveSig] int Reset();
        [PreserveSig] int SetEventHandle(IntPtr handle);
        [PreserveSig] int GetService([MarshalAs(UnmanagedType.LPStruct)] Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
    }

    [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioCaptureClient
    {
        [PreserveSig] int GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong devicePos, out ulong qpcPos);
        [PreserveSig] int ReleaseBuffer(uint frames);
        [PreserveSig] int GetNextPacketSize(out uint frames);
    }

    [DllImport("Mmdevapi.dll", ExactSpelling = true, PreserveSig = false)]
    static extern void ActivateAudioInterfaceAsync([MarshalAs(UnmanagedType.LPWStr)] string path,
        [MarshalAs(UnmanagedType.LPStruct)] Guid iid, IntPtr activationParams, ICompletionHandler handler, out IAsyncOperation op);

    class Handler : ICompletionHandler, IAgileObject
    {
        public readonly ManualResetEvent Done = new ManualResetEvent(false);
        public object Client;
        public int Result;
        public void ActivateCompleted(IAsyncOperation op)
        {
            op.GetActivateResult(out Result, out Client);
            Done.Set();
        }
    }

    static volatile bool stopping;

    [MTAThread]
    static int Main(string[] args)
    {
        try { return Run(args); }
        catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; }
    }

    static int Run(string[] args)
    {
        uint pid = uint.Parse(args[0]);
        bool exclude = args.Length > 1 && args[1] == "exclude";

        var activation = new ActivationParams { ActivationType = 1, TargetProcessId = pid, LoopbackMode = exclude ? 1 : 0 };
        IntPtr activationPtr = Marshal.AllocHGlobal(Marshal.SizeOf(activation));
        Marshal.StructureToPtr(activation, activationPtr, false);
        var blob = new BlobVariant { vt = 65, cbSize = (uint)Marshal.SizeOf(activation), pBlobData = activationPtr };
        IntPtr blobPtr = Marshal.AllocHGlobal(Marshal.SizeOf(blob));
        Marshal.StructureToPtr(blob, blobPtr, false);

        var handler = new Handler();
        IAsyncOperation op;
        ActivateAudioInterfaceAsync("VAD\\Process_Loopback", typeof(IAudioClient).GUID, blobPtr, handler, out op);
        if (!handler.Done.WaitOne(5000)) throw new Exception("Audio activation timed out");
        if (handler.Result != 0) throw new Exception("Audio activation failed: 0x" + handler.Result.ToString("X8"));
        var client = (IAudioClient)handler.Client;

        var format = new WaveFormat { tag = 1, channels = Channels, rate = Rate, bytesPerSec = Rate * BlockAlign, blockAlign = BlockAlign, bits = 16 };
        IntPtr formatPtr = Marshal.AllocHGlobal(Marshal.SizeOf(format));
        Marshal.StructureToPtr(format, formatPtr, false);

        // LOOPBACK | EVENTCALLBACK | AUTOCONVERTPCM | SRC_DEFAULT_QUALITY
        int hr = client.Initialize(0, 0x00020000 | 0x00040000 | 0x80000000 | 0x08000000, 2000000, 0, formatPtr, IntPtr.Zero);
        if (hr != 0) throw new Exception("Audio initialize failed: 0x" + hr.ToString("X8"));

        var ready = new AutoResetEvent(false);
        client.SetEventHandle(ready.SafeWaitHandle.DangerousGetHandle());
        object service;
        hr = client.GetService(typeof(IAudioCaptureClient).GUID, out service);
        if (hr != 0) throw new Exception("Audio capture service failed: 0x" + hr.ToString("X8"));
        var capture = (IAudioCaptureClient)service;

        var stdin = new Thread(() => { try { while (Console.In.ReadLine() != null) { } } catch { } stopping = true; });
        stdin.IsBackground = true;
        stdin.Start();

        Stream output = Console.OpenStandardOutput();
        byte[] buffer = new byte[Rate * BlockAlign];
        byte[] zeros = new byte[Rate * BlockAlign / 5];
        long written = 0;
        var clock = Stopwatch.StartNew();
        hr = client.Start();
        if (hr != 0) throw new Exception("Audio start failed: 0x" + hr.ToString("X8"));
        Console.Error.WriteLine("ready");

        while (!stopping)
        {
            ready.WaitOne(50);
            uint packet;
            while (capture.GetNextPacketSize(out packet) == 0 && packet > 0)
            {
                IntPtr data; uint frames, flags; ulong a, b;
                if (capture.GetBuffer(out data, out frames, out flags, out a, out b) != 0) break;
                int bytes = (int)frames * BlockAlign;
                if (bytes > buffer.Length) buffer = new byte[bytes];
                if ((flags & 0x2) != 0) Array.Clear(buffer, 0, bytes);
                else Marshal.Copy(data, buffer, 0, bytes);
                capture.ReleaseBuffer(frames);
                output.Write(buffer, 0, bytes);
                written += frames;
            }

            // Windows sends nothing while Discord is silent; fill the gap so the timeline stays in sync.
            long expected = clock.ElapsedMilliseconds * Rate / 1000;
            while (expected - written > Rate / 10)
            {
                long frames = Math.Min(expected - written - Rate / 50, zeros.Length / BlockAlign);
                if (frames <= 0) break;
                output.Write(zeros, 0, (int)frames * BlockAlign);
                written += frames;
            }
            output.Flush();
        }

        client.Stop();
        output.Flush();
        return 0;
    }
}
