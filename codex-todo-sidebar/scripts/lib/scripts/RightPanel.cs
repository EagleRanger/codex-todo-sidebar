using System;
using System.IO;
using System.Threading;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Collections.Generic;
public static class RightPanel {
  [StructLayout(LayoutKind.Sequential)] struct Rect {
    public int l,t,r,b;
    public int W {get{return r-l;}} public int H {get{return b-t;}}
    public override string ToString(){return l+","+t+","+r+","+b;}
  }
  [StructLayout(LayoutKind.Sequential)] struct Monitor { public int size; public Rect screen, work; public uint flags; }
  delegate bool Visit(IntPtr hwnd,IntPtr param);
  [DllImport("user32.dll")] static extern bool EnumWindows(Visit cb,IntPtr param);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect r);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out int process);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h,int flag);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr h,ref Monitor info);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int w,int height,uint flags);
  [DllImport("user32.dll",EntryPoint="SetWindowLongPtrW")] static extern IntPtr SetOwner(IntPtr h,int index,IntPtr value);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr mode);
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h,int flag);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h,uint msg,IntPtr a,IntPtr b);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint permission,bool inherit,int pid);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h,int flags,StringBuilder path,ref int n);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  static string Image(int id){
    IntPtr process=OpenProcess(0x1000,false,id);
    if(process==IntPtr.Zero)return "";
    try {int n=4096;var text=new StringBuilder(n);return QueryFullProcessImageName(process,0,text,ref n)?text.ToString():"";}
    finally{CloseHandle(process);}
  }
  static int Pid(IntPtr h){int p;GetWindowThreadProcessId(h,out p);return p;}
  static bool IsCodex(int id){
    var p=Image(id);
    return p.IndexOf(@"\WindowsApps\OpenAI.Codex_",StringComparison.OrdinalIgnoreCase)>=0 &&
      (p.EndsWith(@"\app\ChatGPT.exe",StringComparison.OrdinalIgnoreCase)||p.EndsWith(@"\app\Codex.exe",StringComparison.OrdinalIgnoreCase));
  }
  static IntPtr Find(int panelPid){
    var found=new List<IntPtr>();
    EnumWindows(delegate(IntPtr h,IntPtr arg){
      Rect r;
      if(!IsWindowVisible(h)||IsIconic(h)||!GetWindowRect(h,out r)||r.W<200||r.H<180)return true;
      int pid=Pid(h);
      if(panelPid>0 ? pid==panelPid : IsCodex(pid))found.Add(h);
      return true;
    },IntPtr.Zero);
    return found.Count==1?found[0]:IntPtr.Zero;
  }
  static bool Running(int pid){
    try{using(var p=Process.GetProcessById(pid)){return !p.HasExited;}}catch{return false;}
  }
  public static int Run(){
    if(IntPtr.Size!=8)return 11;
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    IntPtr host=IntPtr.Zero,window=IntPtr.Zero;
    int parent=int.Parse(Environment.GetEnvironmentVariable("TODO_CONTROLLER"));
    string stop=Environment.GetEnvironmentVariable("TODO_STOP");
    string link=Environment.GetEnvironmentVariable("TODO_LINK");
    string edge=Environment.GetEnvironmentVariable("TODO_EDGE");
    string data=Environment.GetEnvironmentVariable("TODO_EDGE_PROFILE");
    string state=Environment.GetEnvironmentVariable("TODO_DOCK_STATUS");
    for(int i=0;i<80&&!File.Exists(stop);i++){
      host=Find(0);if(host!=IntPtr.Zero)break;Thread.Sleep(250);
    }
    if(host==IntPtr.Zero)return 12;
    int original=Pid(host);
    var start=new ProcessStartInfo(edge,"--app=\""+link+"\" --user-data-dir=\""+data+"\" --no-first-run --no-default-browser-check --disable-background-mode --window-size=340,700");
    start.UseShellExecute=false;
    var process=Process.Start(start);
    int panelPid=process.Id;
    for(int i=0;i<100&&!File.Exists(stop);i++){
      window=Find(panelPid);if(window!=IntPtr.Zero)break;Thread.Sleep(200);
    }
    if(window==IntPtr.Zero)return 13;
    try{
      SetOwner(window,-8,host);
      string last="";bool hidden=false;
      while(Running(parent)&&!File.Exists(stop)&&IsWindow(window)&&Pid(window)==panelPid&&IsWindow(host)&&Pid(host)==original){
        if(IsIconic(host)||!IsWindowVisible(host)){
          if(!hidden){ShowWindow(window,0);hidden=true;}
          Thread.Sleep(320);continue;
        }
        if(hidden){ShowWindow(window,4);hidden=false;last="";}
        Rect r,actual;
        if(!GetWindowRect(host,out r))break;
        var mon=new Monitor();mon.size=Marshal.SizeOf(mon);
        if(!GetMonitorInfo(MonitorFromWindow(host,2),ref mon))break;
        int w=(int)Math.Round(330*Math.Max(96,GetDpiForWindow(host))/96.0);
        int free=mon.work.r-r.r;
        if(free>=w*4/5&&free<w)w=free;
        int right=Math.Min(mon.work.r,r.r+w),x=right-w;
        int top=Math.Max(mon.work.t,r.t),height=Math.Min(mon.work.b,r.b)-top;
        if(height>150 && last!=r.ToString()+"/"+w){
          if(!SetWindowPos(window,IntPtr.Zero,x,top,w,height,0x0010|0x0040))return 14;
          Thread.Sleep(100);
          if(GetWindowRect(window,out actual)){
            last=r.ToString()+"/"+w;
            File.WriteAllText(state,"{\"hostPid\":"+original+",\"panelPid\":"+panelPid+",\"host\":["+r+"],\"panel\":["+actual+"],\"visible\":"+(IsWindowVisible(window)?"true":"false")+"}");
          }
        }
        Thread.Sleep(260);
      }
      return 0;
    }finally{
      if(IsWindow(window)&&Pid(window)==panelPid)PostMessage(window,16,IntPtr.Zero,IntPtr.Zero);
    }
  }
}