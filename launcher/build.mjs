// Builds dist\Violifuse-Hub-Launcher.exe from launcher\Launcher.cs with the .NET Framework compiler that ships with Windows (nothing to install).
// Run: npm run build:launcher
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, '..', 'dist', 'Violifuse-Hub-Launcher.exe');
const csc = ['C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe', 'C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe'].find(fs.existsSync);
if (!csc) { console.error('The .NET Framework compiler (csc.exe) was not found.'); process.exit(1); }
fs.mkdirSync(path.dirname(out), { recursive: true });
execFileSync(csc, ['/nologo', '/optimize+', '/target:winexe', '/win32icon:' + path.join(here, '..', 'build', 'icon.ico'), `/out:${out}`, '/codepage:65001', '/reference:System.Windows.Forms.dll', path.join(here, 'Launcher.cs')], { stdio: 'inherit' });
console.log(`built ${out}`);
