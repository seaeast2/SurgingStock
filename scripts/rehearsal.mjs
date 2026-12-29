// Isolated OBS 31 portable rehearsal. Captures only the local demo browser source.
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
  statfsSync,
  readdirSync,
} from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';

if (process.platform !== 'win32') throw Error('Windows OBS Studio is required.');
const seconds = Number(process.argv[2] ?? 7200);
if (!Number.isInteger(seconds) || seconds < 10 || seconds > 7200)
  throw Error('Specify 10–7200 seconds.');
const base = resolve(import.meta.dirname, '..');
const installed = process.env.OBS_DIR || join(process.env.ProgramFiles, 'obs-studio');
const root = join(base, 'tmp', 'obs-portable');
const bin = join(root, 'bin', '64bit');
const profile = join(root, 'config', 'obs-studio');
const run = join(base, 'tmp', 'recordings', new Date().toISOString().replace(/[:.]/g, '-'));
const file = (path, text) => writeFileSync(path, text.trim() + '\n');
const slash = (path) => path.replaceAll('\\', '/');
const duration = seconds * 1000;
const { bsize, bavail } = statfsSync(base);
if (bsize * bavail < 900e6 + seconds * 1.5e6) throw Error('Insufficient free space for recording.');
if (!existsSync(join(installed, 'bin', '64bit', 'obs64.exe')))
  throw Error('Set OBS_DIR to your OBS installation directory.');
if (
  execFileSync('tasklist.exe', ['/FI', 'IMAGENAME eq obs64.exe', '/NH'], { windowsHide: true })
    .toString()
    .includes('obs64.exe')
)
  throw Error('Exit OBS before starting the isolated rehearsal.');
const envPath = join(base, 'apps/api/.env');
const port = Number(
  process.env.PORT || (existsSync(envPath) && parseEnv(readFileSync(envPath, 'utf8')).PORT) || 3000,
);
const url =
  'http://127.0.0.1:' +
  port +
  '/broadcast?source=replay&show=1&fps=30&quality=high&motion=full' +
  (process.env.OBS_MONITOR === '1' ? '&monitor=1' : '');
const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
if (!res.ok || !(await res.text()).includes('/assets/'))
  throw Error('Run npm run build and npm start first.');
for (const dir of ['bin', 'data', 'obs-plugins']) {
  cpSync(join(installed, dir), join(root, dir), {
    recursive: true,
    filter: (path) => !path.endsWith('.pdb'),
  });
}
const name = 'SurgingStock';
// Preserve prior logs and give each run its own portable configuration.
if (existsSync(profile)) renameSync(profile, join(root, 'config', 'previous-' + Date.now()));
const profiles = join(profile, 'basic', 'profiles', name);
const scenes = join(profile, 'basic', 'scenes');
for (const dir of [profiles, scenes, run]) mkdirSync(dir, { recursive: true });
const script = join(run, 'record.lua');
const log = join(run, 'stats.csv');
const marker = join(run, 'finished.txt');
file(
  join(profile, 'global.ini'),
  `
[General]
LastVersion=520094466
EnableAutoUpdates=false
BrowserHWAccel=true
[Basic]
Profile=SurgingStock
ProfileDir=SurgingStock
SceneCollection=SurgingStock
SceneCollectionFile=SurgingStock
`,
);
file(
  join(profile, 'user.ini'),
  `
[General]
LastVersion=520094466
[Basic]
Profile=SurgingStock
ProfileDir=SurgingStock
SceneCollection=SurgingStock
SceneCollectionFile=SurgingStock
[BasicWindow]
PreviewEnabled=true
WarnBeforeStoppingRecord=false
`,
);
file(
  join(profiles, 'basic.ini'),
  `
[General]
Name=SurgingStock
[Video]
BaseCX=1920
BaseCY=1080
OutputCX=1920
OutputCY=1080
FPSType=0
FPSCommon=30
[Output]
Mode=Simple
[SimpleOutput]
FilePath=${slash(run)}
RecFormat2=mkv
RecQuality=Stream
StreamEncoder=x264
Preset=veryfast
VBitrate=5500
ABitrate=128
`,
);
const source = randomUUID();
const scene = {
  name,
  current_scene: name,
  current_program_scene: name,
  scene_order: [{ name }],
  sources: [
    {
      name: 'Board',
      id: 'browser_source',
      uuid: source,
      versioned_id: 'browser_source',
      settings: {
        url,
        width: 1920,
        height: 1080,
        fps: 30,
        fps_custom: true,
        shutdown: false,
        reroute_audio: true,
      },
      muted: true,
    },
    {
      name,
      id: 'scene',
      versioned_id: 'scene',
      uuid: randomUUID(),
      settings: {
        id_counter: 1,
        items: [
          {
            name: 'Board',
            source_uuid: source,
            id: 1,
            visible: true,
            align: 5,
            pos: { x: 0, y: 0 },
            scale: { x: 1, y: 1 },
            rot: 0,
          },
        ],
      },
    },
  ],
  modules: { 'scripts-tool': [{ path: slash(script), settings: {} }] },
};
file(join(scenes, name + '.json'), JSON.stringify(scene));
file(
  script,
  `
obs=obslua
local elapsed=0
local recording=false
local stopping=false
local function write(path,data)
  local f=assert(io.open(path,"a"))
  f:write(data.."\\n")
  f:close()
end
local function tick()
  elapsed=elapsed+1
  if elapsed==6 then
    obs.obs_frontend_recording_start()
    return
  end
  if elapsed<7 then return end
  if obs.obs_frontend_recording_active() then
    if not recording then recording=elapsed end
    local t=elapsed-recording
    if t%5==0 then
      write([[${slash(log)}]],string.format("%d,%.2f,%d,%d",t,obs.obs_get_active_fps(),obs.obs_get_total_frames(),obs.obs_get_lagged_frames()))
    end
    if t==3 then obs.obs_frontend_take_screenshot() end
    if t>=${seconds} and not stopping then
      stopping=true
      obs.obs_frontend_recording_stop()
    end
  elseif stopping then
    write([[${slash(marker)}]],"done")
    obs.timer_remove(tick)
  elseif elapsed>25 then
    write([[${slash(marker)}]],"error")
    obs.timer_remove(tick)
  end
end
function script_load(settings)
  obs.timer_add(tick,1000)
end
`,
);
file(log, 'seconds,fps,rendered,missed');
const child = spawn(
  join(bin, 'obs64.exe'),
  [
    '--portable',
    '--disable-updater',
    '--only-bundled-plugins',
    '--profile',
    name,
    '--collection',
    name,
    '--scene',
    name,
    '--minimize-to-tray',
  ],
  { cwd: bin, stdio: 'ignore', windowsHide: true },
);
child.unref();
console.log('Recording directory:', run, 'PID:', child.pid);
const started = Date.now();
const memory = join(run, 'memory.csv');
file(memory, 'elapsed_seconds,obs_working_set_kib');
let lastSample = -30000;
while (!existsSync(marker)) {
  await delay(1000);
  const ms = Date.now() - started;
  if (ms - lastSample >= 30000) {
    const list = execFileSync('tasklist.exe', ['/FI', 'IMAGENAME eq obs*', '/FO', 'CSV', '/NH'], {
      windowsHide: true,
    }).toString();
    const kib = list
      .split(/\r?\n/)
      .filter((line) => /^"obs(64|-browser-page)\.exe"/i.test(line))
      .reduce((sum, line) => sum + Number(line.split('","').at(-1).replace(/\D/g, '')), 0);
    appendFileSync(memory, Math.round(ms / 1000) + ',' + kib + '\n');
    lastSample = ms;
  }
  if (
    child.exitCode !== null ||
    ms > duration * 1.1 + 90000 ||
    (ms > 60000 && !readdirSync(run).some((f) => f.endsWith('.mkv')))
  )
    throw Error(
      'Recording incomplete. Check the portable OBS log in tmp/obs-portable/config/obs-studio/logs.',
    );
}
if (readFileSync(marker, 'utf8').trim() !== 'done') throw Error('OBS recording failed.');
console.log('Recording saved. Exit the portable OBS instance before your next run.');
