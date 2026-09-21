import * as fs from 'fs';
import { execSync } from 'child_process';

// CLI commands that open the serial port (scan, read, list --read, …) must not
// run while the daemon holds the same port: both would drive the M-Bus at once
// and every telegram collides ("address mask … matches more than one device").
// This finds a running daemon, stops the service for the duration of the
// command and starts it again afterwards — also on Ctrl+C.

// PIDs of other `… index.js run …` processes (service or a foreground `m2q run`).
// Linux only (/proc); elsewhere nothing is found and the guard is a no-op.
function findDaemonPids(): number[] {
  let entries: string[];
  try {
    entries = fs.readdirSync('/proc');
  } catch {
    return [];
  }
  const pids: number[] = [];
  for (const e of entries) {
    const pid = Number(e);
    if (!Number.isInteger(pid) || pid === process.pid) continue;
    let args: string[];
    try {
      args = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
    } catch {
      continue; // process gone or not readable
    }
    if (args.some(a => a.endsWith('dist/index.js')) && args.includes('run')) {
      pids.push(pid);
    }
  }
  return pids;
}

function serviceCmd(action: 'stop' | 'start'): string {
  return fs.existsSync('/run/systemd/system')
    ? `systemctl ${action} mbus2mqtt`
    : `rc-service mbus2mqtt ${action}`;
}

function waitUntilGone(timeoutMs: number): boolean {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (findDaemonPids().length === 0) return true;
    execSync('sleep 0.5');
  }
  return findDaemonPids().length === 0;
}

export async function withDaemonPaused<T>(fn: () => Promise<T>): Promise<T> {
  if (findDaemonPids().length === 0) return fn();

  console.log('\n  ⏸  Der mbus2mqtt-Dienst läuft und belegt den M-Bus.');
  console.log('     Er wird für die Dauer dieses Befehls angehalten und danach wieder gestartet.');
  try {
    execSync(serviceCmd('stop'), { stdio: 'ignore' });
  } catch {
    // fall through to the check below
  }
  if (!waitUntilGone(15000)) {
    console.error('\n  ❌ Dienst konnte nicht angehalten werden (root/sudo nötig, oder läuft `m2q run` im Vordergrund?).');
    console.error('     Parallel zum Dienst würden alle Lesungen kollidieren — Abbruch.');
    console.error('     Alternativ den Scan über die Weboberfläche starten (pausiert den Dienst selbst).\n');
    process.exit(1);
  }

  let restarted = false;
  const restart = () => {
    if (restarted) return;
    restarted = true;
    try {
      execSync(serviceCmd('start'), { stdio: 'ignore' });
      console.log('\n  ▶  mbus2mqtt-Dienst wieder gestartet.');
    } catch {
      console.error(`\n  ❌ Dienst konnte nicht wieder gestartet werden — bitte manuell: ${serviceCmd('start')}`);
    }
  };
  const onSignal = (sig: NodeJS.Signals) => {
    restart();
    process.exit(sig === 'SIGINT' ? 130 : 143);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  process.once('exit', restart); // commands that call process.exit() themselves

  try {
    return await fn();
  } finally {
    restart();
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    process.removeListener('exit', restart);
  }
}
