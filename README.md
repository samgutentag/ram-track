# ram-track

Live macOS RAM telemetry — bash collectors feeding a Vite/React dashboard.

Two `cron`-friendly shell scripts sample memory pressure and top processes on the host, append rows to CSVs, and a small dashboard reads those CSVs through a Vite middleware plugin (no separate API server).

![ram-track dashboard](docs/dashboard.png)

## Layout

```
ram-track/
├── ram-log.sh        # appends a memory snapshot row to ram-log.csv
├── ram-procs.sh      # appends top-15 RSS processes to ram-procs.csv
└── dashboard/        # Vite + React UI that reads the CSVs
```

## Collectors

`ram-log.sh` writes `timestamp, app_gb, wired_gb, compressed_gb, swap_used_gb, free_pct` using `vm_stat`, `sysctl`, and `memory_pressure`.

`ram-procs.sh` writes `timestamp, rank, rss_gb, pct_mem, command` for the top 15 processes by RSS.

Wire them into `cron` or a `launchd` agent at whatever cadence you want (the dashboard polls every 10s).

```cron
* * * * * /Users/you/Developer/ram-track/ram-log.sh
* * * * * /Users/you/Developer/ram-track/ram-procs.sh
```

## Dashboard

```sh
cd dashboard
npm install
npm run dev
```

The Vite config resolves CSV paths relative to itself (`../ram-log.csv`, `../ram-procs.csv`) and exposes them as `/api/ram` and `/api/procs` via a small middleware plugin in `vite.config.ts`. Move the project anywhere — as long as the CSVs sit next to `dashboard/`, it works.

## Notes

- macOS only — the collectors lean on `vm_stat`, `sysctl vm.swapusage`, and `memory_pressure`.
- CSVs are gitignored. They're host-local data.
- Dashboard ceiling is hardcoded to 48 GB in `dashboard/src/App.tsx`. Edit `CEILING_GB` to match your machine.
