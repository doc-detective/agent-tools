# Back up the database

Run a backup before each upgrade.

A backup doesn't stop the server.

1. Run `app-db dump --file backup.sql`.
2. Run `app-db verify backup.sql`.
3. Copy `backup.sql` to the archive server.
4. Run `app-db prune --keep 7`.
