// Violifuse-Hub-Launcher.exe: opens Violifuse Hub from this source folder (the dev build).
// It finds Node.js, runs launcher\launcher.mjs (installs what is missing, builds on first run, starts the window), and says plainly why if that failed.
// The first run shows its console so the install and build can be seen; later runs are silent. It takes no arguments, so a shortcut cannot hand it anything to run.
using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

static class Launcher
{
    const string Title = "Violifuse Hub";

    static string FindOnPath(string exe)
    {
        string path = Environment.GetEnvironmentVariable("PATH");
        if (path == null) return null;
        foreach (string d in path.Split(';'))
        {
            try { string p = Path.Combine(d.Trim().Trim('"'), exe); if (File.Exists(p)) return p; } catch (Exception) { }
        }
        return null;
    }

    // the source folder is the first parent that holds launcher\launcher.mjs (the exe sits in dist\ or launcher\)
    static string FindRoot(string dir)
    {
        for (string d = dir; d != null; d = Path.GetDirectoryName(d))
            if (File.Exists(Path.Combine(Path.Combine(d, "launcher"), "launcher.mjs"))) return d;
        return null;
    }

    [STAThread]
    static int Main()
    {
        string root = FindRoot(Path.GetDirectoryName(Application.ExecutablePath));
        if (root == null)
        {
            MessageBox.Show("This launcher has to stay inside the Violifuse Hub folder (in dist or launcher). Its files were not found.", Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 2;
        }
        string node = FindOnPath("node.exe");
        if (node == null)
        {
            if (MessageBox.Show("Violifuse Hub needs Node.js, and it is not installed.\r\n\r\nOpen the Node.js download page?", Title, MessageBoxButtons.YesNo, MessageBoxIcon.Warning) == DialogResult.Yes)
                Process.Start(new ProcessStartInfo("https://nodejs.org/en/download") { UseShellExecute = true });
            return 2;
        }
        bool firstRun = !File.Exists(Path.Combine(root, "node_modules\\electron\\dist\\electron.exe"));
        string script = "\"" + Path.Combine(Path.Combine(root, "launcher"), "launcher.mjs") + "\"";
        string cmdExe = Path.Combine(Environment.SystemDirectory, "cmd.exe");

        if (firstRun)
        {
            // visible: installing and building take minutes, and the user should see it working; the window stays open only on failure
            ProcessStartInfo v = new ProcessStartInfo(cmdExe, "/S /C \"\"" + node + "\" " + script + " || pause\"");
            v.UseShellExecute = false; v.WorkingDirectory = root;
            using (Process p = Process.Start(v)) { p.WaitForExit(); return p.ExitCode; }
        }

        string data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "violifuse-hub");
        Directory.CreateDirectory(data);
        string log = Path.Combine(data, "launcher.log");
        ProcessStartInfo psi = new ProcessStartInfo(cmdExe, "/S /C \"\"" + node + "\" " + script + " > \"" + log + "\" 2>&1\"");
        psi.UseShellExecute = false; psi.CreateNoWindow = true; psi.WorkingDirectory = root;
        using (Process p = Process.Start(psi))
        {
            p.WaitForExit();
            if (p.ExitCode != 0)
            {
                string tail = "";
                try { tail = File.ReadAllText(log); } catch (Exception) { }
                if (tail.Length > 700) tail = tail.Substring(tail.Length - 700);
                MessageBox.Show("Violifuse Hub did not start.\r\n\r\n" + tail + "\r\n\r\nFull log: " + log, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
        }
        return 0;
    }
}
