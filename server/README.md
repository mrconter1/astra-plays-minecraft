# The server

One vanilla Minecraft Java server, on localhost, that only this harness and you
talk to.

```powershell
npm run server:install -- -AcceptEula   # downloads a JRE + the Mojang jar, writes server.properties
npm run server:start                    # leave this window open
```

The scripts run under `powershell.exe` (Windows PowerShell 5.1), not `pwsh`,
because PowerShell 7 is not installed everywhere and `pwsh` is simply missing
when it is not.

`install.ps1` resolves the jar through Mojang's official version manifest and
checks its SHA1, so the version in `.env` (`MC_VERSION`) is the only thing you
change to move versions. It installs a Temurin 21 JRE into `server/jre` only if
no Java 21+ is already on PATH.

## Why these settings

| Setting | Reason |
|---|---|
| `online-mode=false` | mineflayer joins as `Astra` with no Mojang account. Keep the server on localhost only. |
| `enable-rcon=true` | The harness freezes and steps world time over RCON. Without it there is no pause. |
| `spawn-protection=0` | Otherwise the bot cannot break the first block it sees. |
| `view-distance=8` | The renderer draws what the bot has actually been sent, so this is also how far Astra can see. |
| `max-players=4` | So you can join with your own client and watch it play. |

## Pausing: `/tick freeze` and `/tick step`

`/tick` arrived in 1.20.3, which is why the default version is 1.21.4 and not
something older.

- `/tick freeze` stops mob AI, block ticks, growth, weather, hunger drain, item
  despawn, and falling entities. **Players are deliberately exempt**, so the bot
  can still look, walk and mine inside a frozen world. That exemption is the
  whole trick: Astra can take 40 seconds to think and the world does not move.
- `/tick step 20` runs exactly 20 ticks (1 second) of that frozen world, so
  consequences resolve in a controlled dose.
- `/tick unfreeze` returns to normal time.

The harness's default `TICK_MODE=think` freezes only across observation and the
model call, then unfreezes for the duration of the action, then re-freezes. It is
the robust mode: digging and pathfinding involve server-side timers that get
strange under a hard freeze. `TICK_MODE=strict` keeps the freeze on throughout
and advances only via `/tick step`, which is more faithful to a turn-based agent
but expect long actions to time out.

## Watching it play

Join `localhost` with your own Minecraft client (same version) and spectate.
Because `online-mode=false`, use any username other than `Astra`.
