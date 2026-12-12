# Read the log

The log looks like this:

```bash {.testIgnore}
2026-01-04 10:00:01 start
2026-01-04 10:00:02 ready
```

Each line starts with a date.

```bash {.testIgnore}
app-server log --tail 20
```
