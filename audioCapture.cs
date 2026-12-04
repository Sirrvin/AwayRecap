// Records the audio of one process tree (Discord) with WASAPI process loopback, optionally mixed with a
// microphone, and writes 48 kHz stereo s16le PCM to stdout. Silence is padded in so the stream always
// matches wall-clock time.
// Usage: audioCapture.exe <pid> [--mic <name|default>] [--muted]
// stdin: "mic on" / "mic off" toggles the microphone; closing stdin stops recording.
using System;
using System.Collections.Generic;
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
    struct StringVariant { public ushort vt; public ushort r1, r2, r3; public IntPtr value; public IntPtr pad; }

    [StructLayout(LayoutKind.Sequential)]
    struct PropertyKey { public Guid fmtid; public int pid; }

    [StructLayout(LayoutKind.Sequential)]
    struct WaveFormat { public ushort tag, channels; public uint rate, bytesPerSec; public ushort blockAlign, bits, cbSize; }

    [ComImport, Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ICompletionHandler { void ActivateCompleted(IAsyncOperation op); }

    [ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAsyncOperation { void GetActivateResult(out int hr, [MarshalAs(UnmanagedType.IUnknown)] out object iface); }

    [ComImport, Guid("94ea2b94-e9cc-49e0-c0ff-ee64ca8f5b90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAgileObject { }

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    class MMDeviceEnumerator { }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator
    {
        [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IMMDeviceCollection devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
    }

    [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceCollection
    {
        [PreserveSig] int GetCount(out int count);
        [PreserveSig] int Item(int index, out IMMDevice device);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice
    {
        [PreserveSig] int Activate([MarshalAs(UnmanagedType.LPStruct)] Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
        [PreserveSig] int OpenPropertyStore(int access, out IPropertyStore store);
    }

    [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPropertyStore
    {
        [PreserveSig] int GetCount(out int count);
        [PreserveSig] int GetAt(int index, out PropertyKey key);
        [PreserveSig] int GetValue(ref PropertyKey key, out StringVariant value);
    }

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

    // One audio source feeding the mixer. Total counts every frame queued, including padded silence.
    class Source
    {
        public IAudioCaptureClient Capture;
        public readonly List<short> Samples = new List<short>();
        public long Total;
        public bool Enabled = true;
    }

    static volatile bool stopping;
    static volatile bool micOn = true;

    [MTAThread]
    static int Main(string[] args)
    {
        try { return Run(args); }
        catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; }
    }

    static IntPtr FormatPointer()
    {
        var format = new WaveFormat { tag = 1, channels = Channels, rate = Rate, bytesPerSec = Rate * BlockAlign, blockAlign = BlockAlign, bits = 16 };
        IntPtr ptr = Marshal.AllocHGlobal(Marshal.SizeOf(format));
        Marshal.StructureToPtr(format, ptr, false);
        return ptr;
    }

    static IAudioCaptureClient Open(IAudioClient client, uint flags, IntPtr readyEvent)
    {
        // AUTOCONVERTPCM | SRC_DEFAULT_QUALITY, so every source arrives as 48 kHz stereo s16.
        int hr = client.Initialize(0, flags | 0x80000000 | 0x08000000, 2000000, 0, FormatPointer(), IntPtr.Zero);
        if (hr != 0) throw new Exception("Audio initialize failed: 0x" + hr.ToString("X8"));
        if (readyEvent != IntPtr.Zero) client.SetEventHandle(readyEvent);
        object service;
        hr = client.GetService(typeof(IAudioCaptureClient).GUID, out service);
        if (hr != 0) throw new Exception("Audio capture service failed: 0x" + hr.ToString("X8"));
        hr = client.Start();
        if (hr != 0) throw new Exception("Audio start failed: 0x" + hr.ToString("X8"));
        return (IAudioCaptureClient)service;
    }

    static IAudioClient ProcessLoopback(uint pid)
    {
        var activation = new ActivationParams { ActivationType = 1, TargetProcessId = pid, LoopbackMode = 0 };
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
        return (IAudioClient)handler.Client;
    }

    static string FriendlyName(IMMDevice device)
    {
        IPropertyStore store;
        if (device.OpenPropertyStore(0, out store) != 0) return "";
        var key = new PropertyKey { fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), pid = 14 };
        StringVariant value;
        if (store.GetValue(ref key, out value) != 0 || value.vt != 31) return "";
        return Marshal.PtrToStringUni(value.value) ?? "";
    }

    static IMMDevice FindMic(string name)
    {
        var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumerator();
        IMMDevice device;
        if (name != "default")
        {
            IMMDeviceCollection devices;
            int count;
            if (enumerator.EnumAudioEndpoints(1, 1, out devices) == 0 && devices.GetCount(out count) == 0)
            {
                for (int i = 0; i < count; i++)
                {
                    if (devices.Item(i, out device) != 0) continue;
                    string friendly = FriendlyName(device);
                    if (friendly.Equals(name, StringComparison.OrdinalIgnoreCase)) return device;
                }
                for (int i = 0; i < count; i++)
                {
                    if (devices.Item(i, out device) != 0) continue;
                    string friendly = FriendlyName(device);
                    if (friendly.Length > 0 && (friendly.IndexOf(name, StringComparison.OrdinalIgnoreCase) >= 0 || name.IndexOf(friendly, StringComparison.OrdinalIgnoreCase) >= 0)) return device;
                }
            }
        }
        // Discord's "Default" device is Windows' default microphone; fall back to the communications one.
        if (enumerator.GetDefaultAudioEndpoint(1, 0, out device) == 0) return device;
        return enumerator.GetDefaultAudioEndpoint(1, 2, out device) == 0 ? device : null;
    }

    static void Drain(Source source, ref byte[] buffer, bool silence)
    {
        uint packet;
        while (source.Capture.GetNextPacketSize(out packet) == 0 && packet > 0)
        {
            IntPtr data; uint frames, flags; ulong a, b;
            if (source.Capture.GetBuffer(out data, out frames, out flags, out a, out b) != 0) break;
            int bytes = (int)frames * BlockAlign;
            if (bytes > buffer.Length) buffer = new byte[bytes];
            bool mute = silence || (flags & 0x2) != 0;
            if (!mute) Marshal.Copy(data, buffer, 0, bytes);
            source.Capture.ReleaseBuffer(frames);
            for (int i = 0; i < bytes; i += 2) source.Samples.Add(mute ? (short)0 : BitConverter.ToInt16(buffer, i));
            source.Total += frames;
        }
    }

    // Windows sends nothing while a source is silent; fill the gap so everything stays in sync.
    static void Pad(Source source, long expected)
    {
        if (expected - source.Total <= Rate / 10) return;
        long frames = expected - source.Total - Rate / 50;
        for (long i = 0; i < frames * Channels; i++) source.Samples.Add(0);
        source.Total += frames;
    }

    static int Run(string[] args)
    {
        uint pid = uint.Parse(args[0]);
        string micName = null;
        for (int i = 1; i < args.Length; i++)
        {
            if (args[i] == "--mic" && i + 1 < args.Length) micName = args[++i];
            else if (args[i] == "--muted") micOn = false;
        }

        var ready = new AutoResetEvent(false);
        var loop = new Source { Capture = Open(ProcessLoopback(pid), 0x00020000 | 0x00040000, ready.SafeWaitHandle.DangerousGetHandle()) };

        Source mic = null;
        if (micName != null)
        {
            try
            {
                IMMDevice device = FindMic(micName);
                if (device == null) throw new Exception("no microphone found");
                object client;
                int hr = device.Activate(typeof(IAudioClient).GUID, 23, IntPtr.Zero, out client);
                if (hr != 0) throw new Exception("0x" + hr.ToString("X8"));
                mic = new Source { Capture = Open((IAudioClient)client, 0, IntPtr.Zero) };
                Console.Error.WriteLine("mic: " + FriendlyName(device));
            }
            catch (Exception e)
            {
                Console.Error.WriteLine("mic unavailable: " + e.Message);
            }
        }

        var stdin = new Thread(() =>
        {
            try
            {
                string line;
                while ((line = Console.In.ReadLine()) != null)
                {
                    if (line == "mic on") micOn = true;
                    else if (line == "mic off") micOn = false;
                }
            }
            catch { }
            stopping = true;
        });
        stdin.IsBackground = true;
        stdin.Start();

        Stream output = Console.OpenStandardOutput();
        byte[] buffer = new byte[Rate * BlockAlign];
        byte[] mixed = new byte[Rate * BlockAlign];
        var clock = Stopwatch.StartNew();
        Console.Error.WriteLine("ready");

        while (!stopping)
        {
            ready.WaitOne(20);
            Drain(loop, ref buffer, false);
            if (mic != null) Drain(mic, ref buffer, !micOn);

            long expected = clock.ElapsedMilliseconds * Rate / 1000;
            Pad(loop, expected);
            if (mic != null)
            {
                Pad(mic, expected);
                // The microphone's clock can run slightly fast; never let it drift more than 200 ms ahead.
                int extra = mic.Samples.Count - loop.Samples.Count - Rate / 5 * Channels;
                if (extra > 0) mic.Samples.RemoveRange(0, extra);
            }

            int count = mic == null ? loop.Samples.Count : Math.Min(loop.Samples.Count, mic.Samples.Count);
            if (count == 0) continue;
            if (count * 2 > mixed.Length) mixed = new byte[count * 2];
            for (int i = 0; i < count; i++)
            {
                int value = loop.Samples[i] + (mic == null ? 0 : mic.Samples[i]);
                if (value > short.MaxValue) value = short.MaxValue;
                else if (value < short.MinValue) value = short.MinValue;
                mixed[i * 2] = (byte)value;
                mixed[i * 2 + 1] = (byte)(value >> 8);
            }
            loop.Samples.RemoveRange(0, count);
            if (mic != null) mic.Samples.RemoveRange(0, count);
            output.Write(mixed, 0, count * 2);
            output.Flush();
        }

        output.Flush();
        return 0;
    }
}
