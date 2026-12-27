const { getSessionId, handleApiError } = require('./security');

function parseProcStatCpu(line) {
  const nums = String(line || '')
    .trim()
    .split(/\s+/)
    .slice(1)
    .map(Number)
    .filter((n) => Number.isFinite(n));
  if (nums.length < 4) return null;
  const total = nums.reduce((acc, n) => acc + n, 0);
  const idle = nums[3] + (nums[4] || 0);
  return { total, idle };
}

function registerTelemetryRoutes(app, { ssh }) {
  app.get('/api/telemetry', async (req, res) => {
    const sessionId = getSessionId(req);
    try {
      const session = ssh.getSession(sessionId);
      const gen = session.generation;
      const needStatic = !session.staticInfo;
      const needInitialCpuSample = !session.prevCpuStat;

      const scriptParts = [];
      if (needStatic) {
        scriptParts.push(
          'echo "HOSTNAME=$(hostname)"',
          'echo "OS=$(. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME" || uname -s)"',
          'echo "KERNEL=$(uname -r)"',
          'echo "CORES=$(nproc 2>/dev/null || echo 1)"',
          'echo "DOCKER_VER=$(docker --version 2>/dev/null || echo none)"'
        );
      }

      scriptParts.push(
        'echo "UPTIME=$(uptime -p 2>/dev/null || uptime)"',
        'echo "LOAD=$(cat /proc/loadavg 2>/dev/null | awk \'{print $1" "$2" "$3}\')"',
        'echo "CPU_STAT=$(head -n1 /proc/stat 2>/dev/null)"'
      );
      if (needInitialCpuSample) {
        scriptParts.push('sleep 0.1; echo "CPU_STAT2=$(head -n1 /proc/stat 2>/dev/null)"');
      }
      scriptParts.push(
        'echo "MEM=$(free -m 2>/dev/null | awk \'/Mem:/ {print $3" "$2}\')"',
        'echo "DISK=$(df -BG / 2>/dev/null | awk \'NR==2 {gsub("G",""); print $3" "$2" "$5}\')"',
        'echo "NET=$(awk \'/:/ && $1 !~ /lo:/ {rx+=$2; tx+=$10} END {print rx" "tx}\' /proc/net/dev 2>/dev/null)"',
        'if command -v nvidia-smi >/dev/null 2>&1; then echo "GPU_NVIDIA=$(nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv,noheader,nounits 2>/dev/null | head -n1)"; fi',
        'if [ -r /sys/class/drm/card0/device/gpu_busy_percent ]; then echo "GPU_AMD_UTIL=$(cat /sys/class/drm/card0/device/gpu_busy_percent 2>/dev/null)"; fi',
        'if [ -r /sys/class/drm/card0/device/mem_info_vram_used ]; then echo "GPU_AMD_VRAM=$(cat /sys/class/drm/card0/device/mem_info_vram_used 2>/dev/null) $(cat /sys/class/drm/card0/device/mem_info_vram_total 2>/dev/null)"; fi',
        'echo "GPU_AMD_TEMP=$(cat /sys/class/drm/card0/device/hwmon/hwmon*/temp1_input 2>/dev/null | head -n1)"',
        'echo "CPU_TEMP=$(for h in /sys/class/hwmon/hwmon*; do n=$(cat "$h/name" 2>/dev/null); case "$n" in coretemp|k10temp|zenpower|cpu_thermal|acpitz) cat "$h"/temp1_input 2>/dev/null; break;; esac; done; cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null | head -n1)"'
      );

      const { stdout } = await ssh.exec(scriptParts.join('; '), 15000, sessionId);
      if (session.generation !== gen) {
        return res.status(409).json({ ok: false, code: 'CONNECTION_SUPERSEDED', error: 'SSH-сессия изменена' });
      }

      const data = {};
      for (const line of stdout.split('\n')) {
        const idx = line.indexOf('=');
        if (idx > 0) {
          data[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
        }
      }

      if (needStatic) {
        session.staticInfo = {
          hostname: data.HOSTNAME || session.config.host,
          os: data.OS || 'Linux',
          kernel: data.KERNEL || '',
          cores: Number(data.CORES) || 1,
          dockerAvailable: Boolean(data.DOCKER_VER && data.DOCKER_VER !== 'none'),
          dockerVersion: data.DOCKER_VER || '',
        };
      }

      let cpuPercent = 0;
      const stat1 = parseProcStatCpu(data.CPU_STAT);
      const stat2 = parseProcStatCpu(data.CPU_STAT2);
      if (stat1 && stat2) {
        const dt = stat2.total - stat1.total;
        const di = stat2.idle - stat1.idle;
        cpuPercent = dt > 0 ? Math.round(((dt - di) * 100) / dt) : 0;
        session.prevCpuStat = stat2;
      } else if (stat1 && session.prevCpuStat) {
        const dt = stat1.total - session.prevCpuStat.total;
        const di = stat1.idle - session.prevCpuStat.idle;
        cpuPercent = dt > 0 ? Math.round(((dt - di) * 100) / dt) : 0;
        session.prevCpuStat = stat1;
      } else if (stat1) {
        session.prevCpuStat = stat1;
      }

      const [memUsed, memTotal] = (data.MEM || '0 0').split(/\s+/).map(Number);
      const [diskUsed, diskTotal, diskPct] = (data.DISK || '0 0 0%').split(/\s+/);
      const [netRx, netTx] = (data.NET || '0 0').split(/\s+/).map(Number);

      let gpu = { available: false, name: '', utilPercent: 0, memUsedMb: 0, memTotalMb: 0, tempC: null };
      if (data.GPU_NVIDIA) {
        const parts = data.GPU_NVIDIA.split(',').map((s) => s.trim());
        gpu = {
          available: true,
          name: parts[0] || 'NVIDIA GPU',
          utilPercent: Math.max(0, Math.min(100, Math.round(Number(parts[1]) || 0))),
          memUsedMb: Math.round(Number(parts[2]) || 0),
          memTotalMb: Math.round(Number(parts[3]) || 0),
          tempC: parts[4] !== undefined && parts[4] !== '' ? Math.round(Number(parts[4])) : null,
        };
      } else if (data.GPU_AMD_UTIL !== undefined) {
        const [vUsed, vTotal] = (data.GPU_AMD_VRAM || '0 0').split(/\s+/).map(Number);
        const rawGpuT = Number(data.GPU_AMD_TEMP);
        gpu = {
          available: true,
          name: 'AMD GPU',
          utilPercent: Math.max(0, Math.min(100, Math.round(Number(data.GPU_AMD_UTIL) || 0))),
          memUsedMb: Math.round((vUsed || 0) / (1024 * 1024)),
          memTotalMb: Math.round((vTotal || 0) / (1024 * 1024)),
          tempC: rawGpuT > 0 ? Math.round(rawGpuT > 1000 ? rawGpuT / 1000 : rawGpuT) : null,
        };
      }

      const rawCpuT = Number((data.CPU_TEMP || '').trim().split(/\s+/)[0]);
      const cpuTempC = rawCpuT > 0 ? Math.round(rawCpuT > 1000 ? rawCpuT / 1000 : rawCpuT) : null;
      const staticInfo = session.staticInfo || {};

      res.json({
        ok: true,
        telemetry: {
          hostname: staticInfo.hostname || session.config.host,
          os: staticInfo.os || 'Linux',
          kernel: staticInfo.kernel || '',
          uptime: (data.UPTIME || '').replace(/^up\s+/i, ''),
          load: data.LOAD || '0.00 0.00 0.00',
          cores: staticInfo.cores || 1,
          cpuPercent: Math.max(0, Math.min(100, cpuPercent)),
          cpuTempC,
          memUsedMb: memUsed || 0,
          memTotalMb: memTotal || 0,
          diskUsedGb: Number(diskUsed) || 0,
          diskTotalGb: Number(diskTotal) || 0,
          diskPercent: parseInt(diskPct, 10) || 0,
          netRxBytes: netRx || 0,
          netTxBytes: netTx || 0,
          gpu,
          dockerAvailable: Boolean(staticInfo.dockerAvailable),
          dockerVersion: staticInfo.dockerVersion || '',
        },
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });
}

module.exports = {
  parseProcStatCpu,
  registerTelemetryRoutes,
};
